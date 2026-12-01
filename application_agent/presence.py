"""Small authenticated background check-ins; never logs the connection bundle."""
import json
import os
import threading
from .runner import call_site, parse_connection
from .secure_storage import protect

ALLOWED={'checking','running','working','reconnect_required','waiting_for_connection','needs_review','stopped'}

def publish(folder,site,state,connection=None):
    if state not in ALLOWED:raise ValueError('Unknown runner state.')
    raw=connection if connection is not None else protect((folder/'connection.dat').read_bytes(),decrypt=True).decode('utf-8')
    token,service=parse_connection(raw,site)
    from .preparation_recovery import WORKER_ID,handle_checks
    reply=call_site(site,token,'/api/application-agent/heartbeat',{'state':state,'recoveryVersion':1,'workerId':WORKER_ID},site_access_token=service,timeout=8)
    # Recover saved metadata even while another browser waits for manual input.
    from .result_delivery import flush_pending
    flush_pending(site,token,lambda path,body:call_site(site,token,path,body,site_access_token=service,timeout=8))
    if state!='stopped':handle_checks(reply.get('recoveryChecks',[]),site,token,lambda path,body:call_site(site,token,path,body,site_access_token=service,timeout=8))
    return reply

def start(folder,site,interval=20,get_connection=None,on_notices=None):
    stopped=threading.Event()
    def loop():
        while not stopped.is_set():
            try:
                local=json.loads((folder/'status.json').read_text(encoding='utf-8'))
                connection=get_connection() if get_connection else None
                if local.get('pid')==os.getpid() and (not get_connection or connection is not None):
                    reply=publish(folder,site,local['state'],connection=connection)
                    if on_notices and isinstance(reply,dict) and not stopped.is_set():on_notices(reply.get('notices',[]),connection)
            except Exception:pass  # Offline check-ins must never replay or interrupt a form.
            stopped.wait(interval)
    thread=threading.Thread(target=loop,name='CyberApply presence',daemon=True)
    stopped.thread=thread
    thread.start()
    return stopped

def stop(monitor):
    monitor.set()
    monitor.thread.join(timeout=10)
