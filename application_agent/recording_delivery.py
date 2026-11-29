"""Durable owner-bound media outbox. Never queues or submits applications."""
import hashlib,json,os,shutil,threading,time
from pathlib import Path
from urllib.error import HTTPError
from uuid import uuid4

LOCK=threading.Lock()
UPLOAD_LOCK=threading.Lock()
ACTIVE=set()

def outbox(site,token):
    owner=token.split('.')[1]
    namespace=hashlib.sha256((site+'|'+owner).encode()).hexdigest()
    folder=Path(os.environ.get('LOCALAPPDATA') or os.environ.get('XDG_DATA_HOME') or Path.home()/'.local/share')/'CyberApply'/'application-agent'/'recordings'/namespace
    folder.mkdir(parents=True,exist_ok=True)
    return folder

def write(path,value):
    pending=path.with_suffix('.new');pending.write_text(json.dumps(value),encoding='utf-8')
    for attempt in range(8):
        try:pending.replace(path);break
        except PermissionError:
            if attempt==7:raise
            time.sleep(min(.02*2**attempt,.25))

def session_path(folder,task):
    return folder/(hashlib.sha256((task['requestId']+'|'+task['claimId']).encode()).hexdigest()+'.session.json')

def media_path(folder,name):
    if not isinstance(name,str) or len(name)!=36 or not name.endswith('.mp4') or any(c not in '0123456789abcdef' for c in name[:-4]):raise ValueError('Invalid private media path.')
    path=folder/name
    if path.is_symlink() or path.resolve().parent!=folder.resolve():raise ValueError('Invalid private media path.')
    return path

def _read_rows(folder,suffix):
    rows=[]
    for path in folder.glob('*'+suffix):
        try:
            value=json.loads(path.read_text(encoding='utf-8'))
            if not isinstance(value,dict) or not isinstance(value.get('task'),dict) or not all(isinstance(value['task'].get(k),str) for k in ('requestId','claimId')):continue
            rows.append((path,value))
        except (OSError,ValueError):continue  # One damaged journal cannot block other videos.
    return rows


def flush_pending(site,token,service=None,limit=12,claims=None):
    """Bounded parallel media delivery; never claims, fills or submits a form."""
    from .runner import upload_recording,call_site
    from concurrent.futures import ThreadPoolExecutor
    if not UPLOAD_LOCK.acquire(blocking=False):return
    lease=None
    try:
        folder=outbox(site,token)
        lease=(folder/'.delivery.lock').open('a+b')
        if lease.tell()==0:lease.write(b'0');lease.flush()
        lease.seek(0)
        try:
            if os.name=='nt':
                import msvcrt
                msvcrt.locking(lease.fileno(),msvcrt.LK_NBLCK,1)
            else:
                import fcntl
                fcntl.flock(lease.fileno(),fcntl.LOCK_EX|fcntl.LOCK_NB)
        except OSError:return
        sessions=[row for row in _read_rows(folder,'.session.json') if claims is None or row[1]['task']['claimId'] in claims]
        paused={tuple(sorted(v['task'].items())) for _,v in sessions if v.get('paused')}
        rows=[row for row in _read_rows(folder,'.media.json') if claims is None or row[1]['task']['claimId'] in claims];groups={}
        for entry,value in rows:
            try:
                key=tuple(sorted(value['task'].items()));path=media_path(folder,value['file'])
                if not isinstance(value.get('info'),dict):continue
                if key in paused or value.get('nextTry',0)>time.time():continue
                if not path.is_file():continue  # Preserve evidence of missing local footage.
                groups.setdefault(key,[]).append((entry,value,path))
            except (KeyError,TypeError,ValueError,OSError):continue
        # Prefer recent runs; interleave attempts so a long old video cannot
        # monopolize the queue. Each bounded batch uses up to four connections.
        ordered=sorted(groups.values(),key=lambda group:max(str(v['info'].get('startedAt','')) for _,v,_ in group),reverse=True)
        for group in ordered:group.sort(key=lambda row:row[1]['info'].get('part',-1))
        chosen=[]
        while len(chosen)<limit and any(ordered):
            for group in ordered:
                if group and len(chosen)<limit:chosen.append(group.pop(0))
        blocked=set()
        def deliver(row):
            entry,value,path=row;key=tuple(sorted(value['task'].items()))
            if key in blocked:return
            try:upload_recording(site,token,value['task'],{**value['info'],'path':path},service)
            except Exception as error:
                with LOCK:
                    if not entry.exists():return
                    if isinstance(error,HTTPError) and error.code==410:
                        path.unlink(missing_ok=True);entry.unlink(missing_ok=True);return
                    value['attempts']=value.get('attempts',0)+1
                    value['nextTry']=time.time()+min(300,5*2**min(value['attempts'],6))
                    value['error']='http_'+str(error.code) if isinstance(error,HTTPError) else 'connection_or_upload_failed'
                    if isinstance(error,HTTPError) and error.code in (404,409):blocked.add(key)
                    write(entry,value)
            else:
                with LOCK:path.unlink(missing_ok=True);entry.unlink(missing_ok=True)
        with ThreadPoolExecutor(max_workers=min(4,max(1,len(chosen)))) as pool:list(pool.map(deliver,chosen))
        pending={}
        for _,value in _read_rows(folder,'.media.json'):
            try:pending.setdefault(tuple(sorted(value['task'].items())),[]).append(value)
            except (KeyError,TypeError):continue
        dirty=[]
        for entry,value in sessions:
            key=tuple(sorted(value['task'].items()))
            if key in blocked:
                with LOCK:
                    latest=json.loads(entry.read_text(encoding='utf-8'));latest['paused']='claim_or_checksum_conflict';write(entry,latest)
                continue  # Keep local footage; never repeatedly replay a rejected claim.
            if value.get('paused'):continue
            active=str(entry) in ACTIVE;remaining=pending.get(key,[])
            if not active and not remaining and value.get('published')==value.get('version') and value.get('publishedState') in {'saved','failed','interrupted'}:continue
            if time.time()-value.get('lastPublish',0)<10:continue
            dirty.append((entry,value,active,remaining))
        # Newest progress first, with bounded metadata I/O per media batch.
        dirty.sort(key=lambda row:row[0].stat().st_mtime,reverse=True)
        for entry,value,active,remaining in dirty[:4]:
            state='upload_pending' if remaining else 'capturing' if active and not value.get('finished') else 'saved' if value.get('parts') else 'failed'
            code=value.get('code','')
            if not active and not value.get('finished'):state='interrupted';code='runner_interrupted'
            if remaining and any(v.get('error') for v in remaining):code='upload_retrying'
            body={**value['task'],'state':state,'code':code,'parts':value.get('parts',0),'partial':bool(value.get('code')) or state=='interrupted'}
            try:call_site(site,token,'/api/application-agent/recording-status',body,site_access_token=service,timeout=8)
            except HTTPError as error:
                if error.code in (404,409,410):
                    with LOCK:
                        latest=json.loads(entry.read_text(encoding='utf-8'));latest['paused']='status_destination_unavailable';write(entry,latest)
                continue
            except Exception:continue
            with LOCK:
                latest=json.loads(entry.read_text(encoding='utf-8'));latest['published']=value['version'];latest['publishedState']=state;latest['lastPublish']=time.time();write(entry,latest)
    finally:
        if lease:lease.close()
        UPLOAD_LOCK.release()

class RecordingDelivery:
    def __init__(self,site,token,task,service=None):
        self.site=site;self.token=token;self.task={k:task[k] for k in ('requestId','claimId')};self.service=service
        self.folder=outbox(site,token);self.path=session_path(self.folder,self.task);self.stop=threading.Event();self.capture=None;self.marked=False
        with LOCK:
            write(self.path,{'task':self.task,'version':1,'parts':0,'finished':False,'code':''});ACTIVE.add(str(self.path))
        self.thread=threading.Thread(target=self._pump,name='CyberApply recording recovery',daemon=True);self.thread.start()
    def _pump(self):
        while not self.stop.is_set():
            try:
                if self.capture and not self.capture.thread.is_alive() and not self.marked:self.mark_finished(self.capture)
                flush_pending(self.site,self.token,self.service)
                if self.marked:
                    value=json.loads(self.path.read_text(encoding='utf-8'))
                    if value.get('published')==value.get('version') and value.get('publishedState') in {'saved','failed','interrupted'} and not any(json.loads(p.read_text(encoding='utf-8'))['task']==self.task for p in self.folder.glob('*.media.json')):return
            except Exception:pass
            self.stop.wait(2)
    def part(self,info):
        with LOCK:
            # Spool bounded checkpoints until delivered; no per-run duration or
            # accumulated-size cutoff. Leave room for the operating system.
            if shutil.disk_usage(self.folder).free<info['path'].stat().st_size+64_000_000:raise OSError('Not enough disk space to save the recording checkpoint.')
            name=uuid4().hex+'.mp4';destination=media_path(self.folder,name)
            write(self.folder/(name[:-4]+'.media.json'),{'task':self.task,'file':name,'info':{k:v for k,v in info.items() if k!='path'}})
            shutil.move(str(info['path']),destination)
            value=json.loads(self.path.read_text(encoding='utf-8'));value['parts']+=1;value['version']+=1;write(self.path,value)
    def observe(self,recording):
        self.capture=recording
    def mark_finished(self,recording=None):
        with LOCK:
            value=json.loads(self.path.read_text(encoding='utf-8'));value['finished']=True;value['version']+=1
            value['code']=('recording_limit' if recording and recording.reason=='recording_limit' else 'capture_interrupted' if recording and recording.error else 'no_frames' if not value['parts'] else '')
            value['lastPublish']=0;write(self.path,value);ACTIVE.discard(str(self.path));self.marked=True
    def finish(self,recording=None):
        if not self.marked:self.mark_finished(recording)
        self.stop.set();self.thread.join(timeout=.2)
        # The next normal background check flushes anything still offline.
        try:flush_pending(self.site,self.token,self.service)
        except Exception:pass
