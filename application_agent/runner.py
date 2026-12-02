"""Run the new application browser against owner-authorized Site claims."""
from __future__ import annotations

import argparse
import getpass
import json
import re
import time
from contextlib import nullcontext
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import HTTPRedirectHandler, Request

from .browser import execute_application, validate_public_url

def upload_recording(site,token,task,info,site_access_token=None):
    """Idempotent media-only upload. Never calls an employer or queues a job."""
    import hashlib
    from urllib.request import build_opener
    path=info['path'];size=path.stat().st_size
    with path.open('rb') as file:checksum=hashlib.file_digest(file,'sha256').hexdigest()
    query=urlencode({'requestId':task['requestId'],'claimId':task['claimId'],**({'part':info['part']} if 'part' in info else {})})
    headers={'Authorization':'Bearer '+token,'Content-Type':'video/mp4','Content-Length':str(size),
             'X-Recording-SHA256':checksum,'X-Recording-Duration':str(info['duration']),
             'X-Recording-Started-At':info['startedAt'],'X-Recording-Partial':'true' if info['partial'] else 'false',
             'X-Recording-Reason':info.get('reason',''),**({'OAI-Sites-Authorization':'Bearer '+site_access_token} if site_access_token else {})}
    with path.open('rb') as file:
        request=Request(site+'/api/application-agent/recording?'+query,data=file,headers=headers,method='POST')
        with build_opener(NoRedirect()).open(request,timeout=30) as response:return json.loads(response.read(10000))


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise ValueError("The Site endpoint redirected. Check the Site address; credentials were not forwarded.")


def parse_connection(raw, site):
    """Accept one-time Site-bound connection JSON without storing credentials."""
    if len(raw) > 10000:
        raise ValueError('The connection string is too large.')
    token, service_token = raw, None
    if raw.startswith('{'):
        try:
            connection=json.loads(raw)
            if not isinstance(connection,dict) or connection.get('site','').rstrip('/') != site.rstrip('/'):
                raise ValueError()
            token, service_token=connection.get('token'), connection.get('serviceToken')
            if service_token is not None and (not isinstance(service_token,str) or not service_token.strip()):
                raise ValueError()
        except (ValueError,TypeError,AttributeError):
            raise ValueError('This connection string is invalid or belongs to a different Site.') from None
    if not isinstance(token,str) or not re.fullmatch(r'ca2\.([A-Za-z0-9_-]+)\.([a-f0-9]{64})',token):
        raise ValueError('Use a new application-agent connection from Settings. Old pairing tokens are not supported.')
    return token, service_token


from .site_write_gate import SiteWriteGate
_workspace_write_lock=SiteWriteGate()
_workspace_posts={'claim','result','questions','manual-submit','handoff','recording-status','location-choices/claim','location-choices/result','restart-recovery'}

def call_site(site, token, path, data=None, binary=False, site_access_token=None, timeout=40):
    from urllib.request import build_opener
    req = Request(site + path, data=json.dumps(data,ensure_ascii=False).encode() if data is not None else None,
                  headers={"Authorization":"Bearer " + token, "Content-Type":"application/json", "Accept":"application/octet-stream" if binary else "application/json",
                           **({'OAI-Sites-Authorization':'Bearer '+site_access_token} if site_access_token else {})},
                  method="POST" if data is not None else "GET")
    serial=data is not None and path.removeprefix('/api/application-agent/').split('?')[0] in _workspace_posts
    with _workspace_write_lock.hold(control=path.removeprefix('/api/application-agent/').split('?')[0] in {'manual-submit','handoff','result'}) if serial else nullcontext():
        with build_opener(NoRedirect()).open(req, timeout=timeout) as response:
            limit = 15_000_001 if binary else 2_000_000
            raw = response.read(limit)
            if len(raw) >= limit:
                raise ValueError("The Site response exceeded the permitted size.")
            return raw if binary else json.loads(raw)


def deliver_questions(site,token,task,report,site_access_token=None):
    """Save the full question catalog before an oversized diagnostic is abbreviated.

    Only metadata calls are retried. This never retries an employer or result POST.
    """
    from .form_choices import choice_limit
    from .choice_catalog import choice_catalog
    answers={str(row.get('question','')).strip().casefold():row for row in report.get('answers',[]) if isinstance(row,dict)}
    rows=[]
    for question in report.get('questions',[]):
        if not isinstance(question,dict):continue
        label=str(question.get('question','')).strip();kind=str(question.get('field_type','text'))
        if not label or len(label)>4000 or kind in {'file','password','hidden'} or re.search(r'password|captcha|verification code|security code|unlabelled field',label,re.I):continue
        limit=choice_limit(label)
        options,truncated=choice_catalog(question.get('options') or [],limit,question.get('optionsTruncated'))
        row={'question':label,'field_type':kind[:50],**({'multiple':True} if question.get('multiple') else {}),'options':options,'optionsTruncated':truncated}
        if isinstance(question.get('maxLength'),int) and not isinstance(question['maxLength'],bool) and 0<=question['maxLength']<=1000000:row['maxLength']=question['maxLength']
        answer=answers.get(label.casefold(),{})
        if answer.get('source') in {'cv','cv_and_job','edit_profile'} and isinstance(answer.get('value'),str):
            if len(answer['value'].encode('utf-16-le'))//2<=20000:
                row.update(value=answer['value'],source=answer['source'],evidence=str(answer.get('evidence',''))[:600])
        while row['options'] and len(json.dumps(row,ensure_ascii=False).encode('utf-16-le'))//2>60000:
            row['options'].pop();row['optionsTruncated']=True
        rows.append(row)
    batches=[];batch=[]
    for row in rows:
        if batch and (len(batch)>=100 or len(json.dumps(batch+[row]))>40000):batches.append(batch);batch=[]
        batch.append(row)
    if batch:batches.append(batch)
    saved=omitted=failed=0
    # Question bookkeeping must leave time for the single, non-retried outcome POST.
    allowance=20.0
    if task.get('expiresAt'):
        from datetime import datetime,timezone
        try:allowance=min(allowance,max(0,(datetime.fromisoformat(task['expiresAt'].replace('Z','+00:00'))-datetime.now(timezone.utc)).total_seconds()-15))
        except (TypeError,ValueError):allowance=0
    deadline=time.monotonic()+allowance
    for index,batch in enumerate(batches):
        if time.monotonic()>=deadline:
            failed+=sum(len(pending) for pending in batches[index:]);break
        for attempt in range(2):
            if time.monotonic()>=deadline:failed+=len(batch);break
            try:
                result=call_site(site,token,'/api/application-agent/questions',{'requestId':task['requestId'],'claimId':task['claimId'],'questions':batch},site_access_token=site_access_token,timeout=max(.1,min(4,deadline-time.monotonic())))
                saved+=result.get('saved',0);omitted+=result.get('omitted',0);break
            except Exception:
                if attempt:failed+=len(batch)
    return {'saved':saved,'omitted':omitted,'deliveryFailed':failed}


_source_refresh_attempts={}

def maybe_refresh_sources(site,token,site_access_token=None,now=None):
    """Public listing refresh only, while idle. Never queues or submits a job."""
    import hashlib
    key=(site,hashlib.sha256(token.encode()).hexdigest())
    current=time.monotonic() if now is None else now
    if key in _source_refresh_attempts and current-_source_refresh_attempts[key]<300:return False
    if len(_source_refresh_attempts)>=128:_source_refresh_attempts.clear()
    _source_refresh_attempts[key]=current
    try:
        call_site(site,token,'/api/application-agent/sources/refresh',{},site_access_token=site_access_token,timeout=50)
        return True
    except Exception:
        # Old deployments, a busy source or feed errors never replay an application.
        return False


def run_once(site, token, submit=False, allowed_hosts=(), browser_channel='chrome', site_access_token=None, on_state=None,background_notifications=False,parallel=False):
    from .location_choices import run_location_capture
    try:
        if not parallel and run_location_capture(site,token,call_site,site_access_token,browser_channel,on_state):return True
    except HTTPError as error:
        if error.code!=404:raise
    from .recording_delivery import RecordingDelivery,flush_pending
    try:flush_pending(site,token,site_access_token)
    except Exception:pass
    task = call_site(site, token, "/api/application-agent/claim", {"profileAnswersVersion":5,"manualSubmitVersion":4,"verificationHandoffVersion":2,"coverLetterVersion":1,"renewalPauseVersion":1,**({'parallelApplicationsVersion':1} if parallel else {})}, site_access_token=site_access_token,**({'timeout':8} if parallel else {}))["task"]
    if not task:
        if not parallel:maybe_refresh_sources(site,token,site_access_token)
        return False
    if on_state:on_state('working')
    query = urlencode({"requestId":task["requestId"], "claimId":task["claimId"]})
    watch=None;delivery=None
    try:
        cv_bytes = call_site(site, token, "/api/application-agent/cv?" + query, binary=True, site_access_token=site_access_token)
        cover_letter_bytes=call_site(site,token,"/api/application-agent/cv?"+query+"&document=cover_letter",binary=True,site_access_token=site_access_token) if task.get("coverLetter") else None
        from .live_watch import LiveWatch
        from .verification_handoff import BrowserHandoff
        from .manual_submit import ManualSubmit
        from .browser_window import BrowserWindow
        handoff=BrowserHandoff(lambda path,body:call_site(site,token,path,body,site_access_token=site_access_token,timeout=8),task) if submit else None
        if handoff:
            from .profile_sync import ProfileSync
            handoff.profile_sync=ProfileSync(handoff.call,task)
        try:
            delivery=RecordingDelivery(site,token,task,site_access_token)
            watch=LiveWatch(lambda body:call_site(site,token,'/api/application-agent/watch',body,site_access_token=site_access_token,timeout=4),task['requestId'],task['claimId'],record=True,on_part=delivery.part)
            delivery.observe(watch.recording)
        except Exception:watch=None
        def authorize():
            return call_site(site,token,"/api/application-agent/authorize",{"requestId":task["requestId"],"claimId":task["claimId"]}, site_access_token=site_access_token).get("authorized") is True
        import sys
        sessions=None
        if sys.platform=='win32':
            from .login_sessions import LoginSessions
            sessions=LoginSessions(site,token.split('.')[1])
        from .claim_heartbeat import ClaimHeartbeat
        from .preparation_recovery import scope_key
        with ClaimHeartbeat(lambda path,body:call_site(site,token,path,body,site_access_token=site_access_token,timeout=8),task):
            result = execute_application(task, cv_bytes, submit=submit, allowed_hosts=allowed_hosts, before_submit=authorize,
                                     browser_channel=None if browser_channel=='chromium' else browser_channel,
                                     session_store=sessions,interactive_login=submit,live_watch=watch,cover_letter_bytes=cover_letter_bytes,verification_handler=handoff,browser_window=BrowserWindow(lambda path,body:call_site(site,token,path,body,site_access_token=site_access_token,timeout=4),task,recovery_scope=scope_key(site,token)) if submit else None,manual_submit_handler=ManualSubmit(lambda path,body:call_site(site,token,path,body,site_access_token=site_access_token,timeout=8),task,**({'notify':None} if background_notifications else {})) if submit else None)
    except Exception:
        result = {"status":"failed", "message":"The selected CV or reviewed cover letter could not be read. No employer submission was attempted."}
    finally:
        if watch:
            try:watch.close()
            except Exception:pass
    # Only identified outcome metadata can be recovered; employer actions are never replayed.
    if len(json.dumps(result.get('report',{}))) > 55000:
        report=result['report']
        memory=deliver_questions(site,token,task,report,site_access_token)
        result['report']={"experience":report.get('experience',{}),"unresolved":report.get('unresolved',[])[:30],
                          "cover_letter":str(report.get('cover_letter',''))[:12000],"answers":report.get('answers',[])[:10],
                          "recovery":report.get('recovery',{}),"journey":report.get("journey",{}),"manual_submission":report.get("manual_submission",{}),
                          "research":{"note":"Report abbreviated to fit the saved record; no additional answers were invented."}}
        if len(json.dumps(result['report'])) > 55000:
            result['report']={"note":"Detailed report exceeded the saved record limit.","experience":report.get('experience',{}),"recovery":report.get('recovery',{}),"journey":report.get("journey",{}),"manual_submission":report.get("manual_submission",{})}
    if 'memory' in locals():result['report']['questionDelivery']=memory
    recording=getattr(watch,'recording',None)
    result.setdefault('report',{})['recording']={'capture':'ready' if recording and recording.parts else 'unavailable',**({'parts':recording.parts,'partial':recording.partial,'durationSeconds':round(recording.frames/8,3)} if recording else {})}
    try:
        from .result_delivery import publish_result
        publish_result(site,token,task,result,lambda path,body:call_site(site,token,path,body,site_access_token=site_access_token))
    finally:
        if delivery:
            try:delivery.finish(getattr(watch,'recording',None))
            except Exception:pass
        if watch:watch.cleanup_recording()
    print("Application agent:", result["status"], "â€”", result["message"])
    return True


def main():
    parser = argparse.ArgumentParser(description="CyberApply CV application agent. Run from the repository root.")
    parser.add_argument("--site", required=True, help="Your HTTPS CyberApply Site address")
    parser.add_argument("--once", action="store_true", help="Check for one request, then stop")
    parser.add_argument("--submit", action="store_true", help="Permit final submission of newly authorized Apply requests")
    parser.add_argument("--allow-host", action="append", default=[], help="Additional employer/ATS hostname approved for this run")
    parser.add_argument("--browser-channel", choices=['chrome','msedge','chromium'], default='chrome', help="Installed Chrome/Edge, or a separately installed Playwright Chromium")
    parser.add_argument("--private-site", action='store_true', help="Prompt for the separate Site service access token; sent only to this Site")
    args = parser.parse_args()
    site = args.site.rstrip('/')
    from urllib.parse import urlsplit
    if urlsplit(site).path not in ('','/') or urlsplit(site).query or urlsplit(site).fragment:
        parser.error("--site must be the Site origin, without a path, query or fragment")
    validate_public_url(site)
    connection = getpass.getpass("New application-agent connection string or token (input hidden): ").strip()
    try:
        token, site_access_token = parse_connection(connection,site)
    except ValueError as exc:
        parser.error(str(exc))
    if args.private_site and not site_access_token:
        site_access_token = getpass.getpass('Site service access token (input hidden): ').strip()
    if args.private_site and not site_access_token:
        parser.error('The private Site requires its service access token')
    print("Submission enabled." if args.submit else "Dry run: forms may be filled, but final submission is disabled.")
    try:
        while True:
            run_once(site, token, args.submit, args.allow_host, args.browser_channel, site_access_token)
            if args.once:
                break
            time.sleep(5)
    except KeyboardInterrupt:
        print("Agent stopped.")
    except HTTPError as exc:
        print(f"The Site rejected the request (HTTP {exc.code}). Reconnect in Settings; no automatic retry was made.")
        raise SystemExit(1) from None
    except Exception:
        print("The agent stopped. Check Applications before restarting; no automatic retry was made.")
        raise SystemExit(1) from None


if __name__ == "__main__":
    main()
