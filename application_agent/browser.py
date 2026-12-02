"""Bounded CV application browser. Employer pages are data, never instructions.

Only an explicit ``submit=True`` permits the final submission. Unknown required
questions and uncertain outcomes are returned to the user rather than guessed.
"""
from __future__ import annotations

import hashlib
import json
import ipaddress
import re
import socket
import sys
import time
from urllib.error import HTTPError
from urllib.parse import urlsplit, parse_qsl
from .combobox import DropdownAttention, select_combobox, selected_display, has_unreviewed_selection
from .form_choices import capture_application_choices, choice_limit
from .choice_catalog import choice_catalog
from .recovery import FormRecovery, RecoveryStopped, TransientFormError
from .uploads import GreenhouseUploads, UploadRejected, UPLOAD_HOST
from .journey import Journey, greenhouse_source, matching_greenhouse_embed
from .employer_verification import RECAPTCHA_HOSTS,RecaptchaAccess,recaptcha_resource,record_recaptcha,observed_recaptcha_error,visible_recaptcha_challenge
from .manual_submit import protected_form

# Exact provider domains only: never trust lookalike suffixes or private DNS.
# These aliases are part of one supported application service, so the user
# does not have to approve a normal legacy-to-current board transition.
APPLICATION_HOST_GROUPS = (
    frozenset({'boards.greenhouse.io','job-boards.greenhouse.io','boards-api.greenhouse.io'}),
    frozenset({'boards.eu.greenhouse.io','job-boards.eu.greenhouse.io','boards-api.eu.greenhouse.io'}),
    frozenset({'jobs.lever.co','api.lever.co'}),
    frozenset({'jobs.eu.lever.co','api.eu.lever.co'}),
)


def automatic_application_hosts(job):
    origins={(urlsplit(str(job.get(key) or '')).hostname or '').lower().rstrip('.') for key in ('url','applyUrl')}
    groups=[group for group in APPLICATION_HOST_GROUPS if origins.intersection(group)]
    if greenhouse_source(job):groups.append(APPLICATION_HOST_GROUPS[0])
    return set().union(*groups)


def static_asset_hosts(job):
    origins={(urlsplit(str(job.get(key) or '')).hostname or '').lower().rstrip('.') for key in ('url','applyUrl')}
    return {'job-boards.cdn.greenhouse.io'} if origins.intersection(set().union(*APPLICATION_HOST_GROUPS[:2])) or greenhouse_source(job) else set()


def allowed_static_asset(url,method,resource_type,asset_hosts):
    try:
        parsed=urlsplit(url)
        port=parsed.port
    except ValueError:return False
    extension={'script':'js','stylesheet':'css'}.get(resource_type)
    static_path=(extension and re.fullmatch(r'/assets/[A-Za-z0-9_.-]{1,200}\.'+extension,parsed.path)) or (
        resource_type in {'fetch','xhr'} and re.fullmatch(r'/locales/en/(?:job_post|common)\.[A-Za-z0-9_-]{20,80}\.json',parsed.path))
    return bool(static_path and method=='GET' and parsed.scheme=='https' and parsed.hostname in asset_hosts
                and not parsed.username and not parsed.password and port in (None,443)
                and not parsed.query and not parsed.fragment)


def optional_tracking_request(url,method,resource_type,application_host):
    """This observed Greenhouse analytics call is always aborted, never allowed.

    Do not treat an optional denied tracker as an application destination.
    Navigations, lookalikes and any other path keep the normal hard stop.
    """
    try:
        parsed=urlsplit(url)
        return (application_host in APPLICATION_HOST_GROUPS[0]
                and parsed.scheme=='https' and parsed.hostname=='c.spl.greenhouse.io'
                and parsed.port in (None,443) and not parsed.username and not parsed.password
                and parsed.path=='/com.snowplowanalytics.snowplow/tp2'
                and not parsed.query and not parsed.fragment
                and method=='POST' and resource_type in {'fetch','xhr'})
    except ValueError:return False


CITY_LOOKUP_HOST='api-geocode-earth-proxy.greenhouse.io'


def allowed_city_lookup(url,method,resource_type,application_host,profile):
    """Read only the observed locality search, for the owner's exact saved city."""
    try:
        parsed=urlsplit(url)
        pairs=parse_qsl(parsed.query,keep_blank_values=True,strict_parsing=True)
        params=dict(pairs)
        city=profile.get('city','')
        return bool(application_host in APPLICATION_HOST_GROUPS[0] and method=='GET' and resource_type in {'fetch','xhr'}
            and parsed.scheme=='https' and parsed.hostname==CITY_LOOKUP_HOST and parsed.port in (None,443)
            and not parsed.username and not parsed.password and not parsed.fragment and parsed.path=='/v1/autocomplete'
            and len(pairs)==len(params)==4 and set(params)=={'api_key','layers','lang','text'}
            and re.fullmatch(r'[A-Za-z0-9_-]{8,128}',params['api_key']) and params['layers']=='locality'
            and re.fullmatch(r'[a-z]{2}(?:-[A-Z]{2})?',params['lang'])
            and isinstance(city,str) and 1<len(city.strip())<=120 and not re.search(r'[\r\n\x00-\x1f]',city)
            and params['text'].strip().casefold()==city.strip().casefold())
    except (ValueError,TypeError):return False


class ApplicationAttention(Exception):
    pass


def validate_public_url(url, allowed_hosts=None, resolver=socket.getaddrinfo):
    """Reject credentials, local networks and unapproved destination hosts."""
    try:
        parsed = urlsplit(url)
        host = (parsed.hostname or "").lower().rstrip(".")
        if parsed.scheme != "https" or not host or parsed.username or parsed.password or parsed.port not in (None, 443):
            raise ValueError()
        if allowed_hosts is not None and host not in allowed_hosts:
            raise ApplicationAttention(f"This employer form uses an unsupported destination: {host}.")
        addresses = resolver(host, 443, type=socket.SOCK_STREAM)
        if not addresses or any(not ipaddress.ip_address(row[4][0]).is_global for row in addresses):
            raise ValueError()
        return host
    except ApplicationAttention:
        raise
    except (ValueError, OSError, TypeError):
        raise ApplicationAttention("A public HTTPS employer address is required.") from None


INSPECT = """() => {
  const visible = e => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden' && !e.disabled && !e.closest('[aria-hidden="true"],[inert]');
  const labelText = label => {const copy=label.cloneNode(true);copy.querySelectorAll('input,textarea,select,[role=combobox],[role=radio],[role=checkbox],script,style').forEach(e=>e.remove());return (copy.textContent||'').replace(/\\s+/g,' ').trim();};
  return [...document.querySelectorAll('input,textarea,select,[role=combobox],[role=radio],[role=checkbox]')]
    .filter(visible).filter(e => !['hidden','submit','button','reset'].includes(e.type)||(e.type==='button'&&['combobox','checkbox'].includes(e.getAttribute('role'))))
    .filter(e => !e.parentElement?.closest('[role=combobox]'))
    .slice(0,101).map((e,i) => {
      const id='cyberapply-'+i; e.setAttribute('data-cyberapply-field',id);
      const labels=[...(e.labels||[])].map(labelText).join(' ')||labelText(e.closest('label')||document.createElement('span'));
      const labelled=(e.getAttribute('aria-labelledby')||'').split(/\\s+/).map(x=>document.getElementById(x)?.innerText||'').join(' ');
      let optionLabel=(labels||e.getAttribute('aria-label')||labelled||e.placeholder||e.name||e.id||'Unlabelled field').trim().slice(0,1000);
      if(e.type==='file'&&/^attach(?: file)?$/i.test(optionLabel)&&/^(?:resume|cv|cover[_-]?letter)$/i.test(e.name||e.id||'')) optionLabel=e.name||e.id;
      const type=e.tagName==='SELECT'?'select':e.tagName==='TEXTAREA'?'textarea':e.getAttribute('role')||e.type||'text';
      const phoneGroup=e.closest('fieldset.phone-input');
      const phoneCountry=type==='combobox'&&e.id==='country'&&phoneGroup&&phoneGroup.querySelectorAll('input[type=tel]').length===1&&/^phone\\s*\\*?$/i.test((phoneGroup.querySelector('legend')?.textContent||'').trim());
      const groupParent=e.closest('fieldset,[role=radiogroup]');
      const groupQuestion=(groupParent?.querySelector(':scope > legend')?.innerText||groupParent?.getAttribute('aria-label')||
        (groupParent?.getAttribute('aria-labelledby')||'').split(/\\s+/).map(x=>document.getElementById(x)?.innerText||'').join(' ')).trim();
      const peers=type==='radio'&&e.name?[...document.querySelectorAll('input[type=radio]')].filter(x=>visible(x)&&x.name===e.name&&x.form===e.form):[];
      const label=(type==='radio'&&groupQuestion?groupQuestion:type==='checkbox'&&groupQuestion&&groupQuestion.toLowerCase()!==optionLabel.toLowerCase()?groupQuestion+' — '+optionLabel:optionLabel).slice(0,4000);
      return {id,domId:e.id||'',label,type,phoneCountry:!!phoneCountry,optionLabel,optionValue:e.value||'',group:type==='radio'?((e.name||e.id)+'@'+[...document.forms].indexOf(e.form)):'',groupQuestion,
        multiple:e.tagName==='SELECT'?!!e.multiple:e.hasAttribute('aria-multiselectable')?e.getAttribute('aria-multiselectable')==='true':null,nativeControl:['INPUT','SELECT','TEXTAREA'].includes(e.tagName),numeric:e.type==='number'||['numeric','decimal'].includes(e.inputMode),
        required:e.required||e.getAttribute('aria-required')==='true',maxLength:typeof e.maxLength==='number'&&e.maxLength>=0?e.maxLength:null,
        options:e.options?[...e.options].map(o=>o.text):peers.map(x=>[...(x.labels||[])].map(labelText).join(' ').trim()),
        value:e.value||'',checked:e.checked||e.getAttribute('aria-checked')==='true'};
    });
}"""

SUCCESS = re.compile(r"(?:your application (?:has been |was )?(?:successfully )?(?:submitted|received)|thank you for applying|application (?:successfully submitted|received successfully)|we(?:'|’)ve received your application)", re.I)

CONTROL_IDENTITY = """e => {
 const text=n=>{const c=n.cloneNode(true);c.querySelectorAll('input,textarea,select,[role=combobox],script,style').forEach(x=>x.remove());return (c.textContent||'').replace(/\\s+/g,' ').trim();};
 return JSON.stringify([e.tagName,e.type,e.id,e.name,e.getAttribute('role'),e.getAttribute('aria-label'),
 [...(e.labels||[])].map(text),(e.getAttribute('aria-labelledby')||'').split(/\\s+/).map(id=>document.getElementById(id)?.textContent||'')]);
}"""


def _result(status, message, report=None, **kwargs):
    return {"status": status, "message": message, **({"report": report} if report else {}), **kwargs}


def restrict_transports(context):
    context.route_web_socket('**/*',lambda websocket:websocket.close())
    context.add_init_script("""(() => {
      for (const name of ['WebSocket','WebTransport','RTCPeerConnection','webkitRTCPeerConnection']) {
        Object.defineProperty(globalThis,name,{value:class {
          constructor(){throw new Error('This network transport is unavailable in the application agent.');}
        },writable:false,configurable:false});
      }
    })();""")


def execute_application(payload, cv_bytes, *, submit=False, allowed_hosts=(), playwright_factory=None,
                        research_fn=None, planner=None, resolver=socket.getaddrinfo, timeout=15000, before_submit=None,
                        browser_channel=None, session_store=None, interactive_login=False, login_handler=None, live_watch=None, cover_letter_bytes=None, verification_handler=None, manual_submit_handler=None, browser_window=None):
    """Inspect/fill a single claim. No application is retried after final click."""
    if planner is None:
        from .reasoning import build_plan
        planner = build_plan
    if research_fn is None:
        from .research import fetch_research
        research_fn = fetch_research
    report = {"answers": [], "unresolved": [], "research": {}, "experience": {}, "cover_letter": ""}
    submitted = False
    form_interaction = False
    pause_control=getattr(browser_window,'connection_pause',None)
    journey = Journey(report, lambda:time.monotonic()-(pause_control.paused_seconds if pause_control else 0))
    browser = None
    visibility = None
    context = None
    session_active = False
    human_proofs={}
    sync_attachments={}
    manual_interaction=False
    def finish(*args,**kwargs):
        journey.data['possible_delivery'] = submitted or bool(manual_submit_handler and manual_submit_handler.delivery)
        if live_watch:
            try:live_watch.finish_capture()
            except Exception:pass
        if session_active and context and session_store:
            try:session_store.save(job,hosts,context.storage_state(),refresh=True)
            except Exception:pass
        result=_result(*args,**kwargs)
        repaired=sum(event.get('outcome')=='recovered' for event in report.get('recovery',{}).get('events',[]))
        if repaired:result['message']+=f' Automatically recovered from {repaired} temporary form problem(s).'
        return result
    try:
        cv = payload.get("cv") or {}
        if not cv_bytes or len(cv_bytes) > 15_000_000 or hashlib.sha256(cv_bytes).hexdigest() != cv.get("sha256"):
            raise ApplicationAttention("The selected CV bytes do not match this Apply request. Choose the CV again.")
        reviewed_letter=payload.get("coverLetter") or {}
        if reviewed_letter and (not cover_letter_bytes or len(cover_letter_bytes)>5_000_000 or hashlib.sha256(cover_letter_bytes).hexdigest()!=reviewed_letter.get("sha256")):
            raise ApplicationAttention("The reviewed cover-letter bytes do not match this request. No employer form was opened.")
        job = payload.get("job") or {}
        url = job.get("applyUrl") or job.get("url") or ""
        original_host = validate_public_url(url, resolver=resolver)
        feed_source = greenhouse_source(job)
        application_host = 'job-boards.greenhouse.io' if feed_source else original_host
        automatic=automatic_application_hosts(job)
        asset_candidates=static_asset_hosts(job)
        read_candidates={CITY_LOOKUP_HOST} if application_host in APPLICATION_HOST_GROUPS[0] and (payload.get('applicantProfile') or {}).get('city') else set()
        upload_candidates={UPLOAD_HOST} if application_host in APPLICATION_HOST_GROUPS[0] else set()
        from .verification_handoff import manual_value,identity_dropdown
        recaptcha_candidates=RECAPTCHA_HOSTS if verification_handler else set();recaptcha_pins=set()
        requested_hosts = {original_host, *automatic, *asset_candidates, *read_candidates, *upload_candidates, *recaptcha_candidates, *(str(x).lower().rstrip('.') for x in allowed_hosts)}
        hosts=set()
        assets=set()
        reads=set()
        upload_hosts=set()
        pins = []
        for host in [original_host,*sorted(requested_hosts-{original_host})]:
            try:
                validate_public_url("https://" + host, resolver=resolver)
                addresses = resolver(host,443,type=socket.SOCK_STREAM)
            except ApplicationAttention:
                if host in automatic|asset_candidates|read_candidates|upload_candidates|recaptcha_candidates and host!=original_host:
                    continue  # An unavailable optional alias must not stop the selected board.
                raise
            if not addresses or any(not ipaddress.ip_address(row[4][0]).is_global for row in addresses):
                raise ApplicationAttention('The employer address changed to a non-public network.')
            (recaptcha_pins if host in recaptcha_candidates else upload_hosts if host in upload_candidates else reads if host in read_candidates else assets if host in asset_candidates else hosts).add(host)
            address = next((row[4][0] for row in addresses if ':' not in row[4][0]), addresses[0][4][0])
            pins.append(f"MAP {host} {'[' + address + ']' if ':' in address else address}")
        report['navigation']={'automatic_application_hosts':sorted(hosts.intersection(automatic)),'static_asset_hosts':sorted(assets),'form_read_hosts':sorted(reads),'attachment_upload_hosts':sorted(upload_hosts)}
        uploads=GreenhouseUploads(bool(upload_hosts),report)
        report["research"] = research_fn(payload)
        if playwright_factory is None:
            from playwright.sync_api import sync_playwright
            playwright_factory = sync_playwright
        with playwright_factory() as runtime:
            background_args=['--start-minimized']+(['--window-position=-32000,-32000','--window-size=1280,900'] if sys.platform=='win32' else [])
            launch_options=dict(headless=not (verification_handler or manual_submit_handler), args=(background_args if verification_handler or manual_submit_handler else [])+['--no-proxy-server','--disable-quic','--force-webrtc-ip-handling-policy=disable_non_proxied_udp','--host-resolver-rules='+', '.join(pins)],**({'channel':browser_channel} if browser_channel else {}))
            browser = runtime.chromium.launch(**launch_options)
            if verification_handler:verification_handler.recaptcha=RecaptchaAccess(recaptcha_pins)
            saved_session=session_store.load(job,hosts) if session_store else None
            session_active=bool(saved_session)
            report['login_session']={'reused':session_active,'saved':False}
            context = browser.new_context(accept_downloads=False, service_workers="block",**({'storage_state':saved_session} if saved_session else {}))
            if (verification_handler or manual_submit_handler) and hasattr(browser,'new_browser_cdp_session'):
                from .window_visibility import BrowserVisibility
                try:visibility=BrowserVisibility.attach(browser,context)
                except Exception:raise ApplicationAttention('The background browser could not be kept hidden. No employer form was opened. Restart the runner before trying again.')
            def observe_city_lookup(response):
                request=response.request
                if not allowed_city_lookup(request.url,request.method,request.resource_type,application_host,payload.get('applicantProfile') or {}):return
                try:
                    status='unavailable';count=None
                    if response.status==200:
                        raw=response.body()
                        data=json.loads(raw) if len(raw)<=200000 else {}
                        features=data.get('features') if isinstance(data,dict) else None
                        if isinstance(features,list):count=len(features);status='no_results' if not features else 'results_returned'
                    report['city_lookup']={'status':status,**({'result_count':count} if count is not None else {})}
                except Exception:pass
            context.on('response',observe_city_lookup)
            context.on('response',uploads.observe_ticket)
            context.on('response',uploads.observe_upload)
            if verification_handler:
                context.on('response',verification_handler.recaptcha.observe_response)
                context.on('requestfailed',verification_handler.recaptcha.observe_failure)
            # Job forms need HTTP, not arbitrary peer/socket transports that bypass
            # request routing. Apply this before any page or iframe script executes.
            restrict_transports(context)
            blocked = []

            def guard(route):
                nonlocal submitted
                req = route.request
                if optional_tracking_request(req.url,req.method,req.resource_type,application_host):
                    diagnostics=report.setdefault('suppressed_background_requests',[])
                    entry={'host':'c.spl.greenhouse.io','method':req.method,'resource_type':req.resource_type,'reason':'Optional analytics blocked; not an application destination.'}
                    if entry not in diagnostics and len(diagnostics)<20:diagnostics.append(entry)
                    route.abort()
                    return
                try:
                    if verification_handler:
                        permission=verification_handler.recaptcha.permit(req)
                        if permission is not None:
                            if permission:validate_public_url(req.url,recaptcha_pins,resolver);route.continue_()
                            else:
                                phase='after_submit' if journey.data['submit_click_attempts'] else 'after_continue' if journey.data['continue_click_attempts'] else 'preparation'
                                record_recaptcha(report,phase,'resource_blocked');route.abort()
                            return
                        if verification_handler.active:
                            # Human owns verification only. Never allow a manual
                            # employer submit/advance or navigation to another form.
                            after_captcha=verification_handler.kind=='recaptcha' and verification_handler.phase=='after_submit'
                            if req.method not in ('GET','HEAD','OPTIONS') and not after_captcha:
                                route.abort();return
                            if req.is_navigation_request() and req.url.split('#')[0]!=req.frame.url.split('#')[0] and not after_captcha:
                                # Late third-party/helper iframes do not replace
                                # the prepared form. Block their navigation but
                                # retain the user's exact application session.
                                if verification_handler.kind not in {'question','input'} or req.frame in verification_handler.protected_frames:
                                    verification_handler.blocked_navigation=True
                                route.abort();return
                    if (feed_source and req.resource_type=='document' and (urlsplit(req.url).hostname or '').lower() in APPLICATION_HOST_GROUPS[0]
                            and urlsplit(req.url).path=='/embed/job_app' and not matching_greenhouse_embed(req.url,feed_source)):
                        raise ApplicationAttention('The embedded form does not match the selected employer and vacancy.')
                    if (urlsplit(req.url).hostname or '').lower() in upload_hosts:
                        validate_public_url(req.url,upload_hosts,resolver)
                        if not submit:
                            route.abort()
                            return
                        try:
                            if req.method=='OPTIONS':uploads.permit_preflight(req,before_submit or (lambda:False))
                            else:uploads.permit(req,before_submit or (lambda:False))
                        except UploadRejected as error:raise ApplicationAttention(str(error)) from None
                        route.continue_()
                        return
                    if (urlsplit(req.url).hostname or '').lower() in reads:
                        validate_public_url(req.url,reads,resolver)
                        if not allowed_city_lookup(req.url,req.method,req.resource_type,application_host,payload.get('applicantProfile') or {}):
                            raise ApplicationAttention('The city lookup cannot receive other application data.')
                        route.continue_()
                        return
                    if (urlsplit(req.url).hostname or '').lower() in assets:
                        validate_public_url(req.url,assets,resolver)
                        if not allowed_static_asset(req.url,req.method,req.resource_type,assets):
                            raise ApplicationAttention('The provider asset host cannot receive application data.')
                        route.continue_()
                        return
                    # Supported provider aliases are resolved and pinned before launch.
                    # Unrelated assets are blocked without making optional telemetry
                    # a reason to stop an otherwise readable application form.
                    validate_public_url(req.url, hosts, resolver)
                    if req.method not in ('GET','HEAD','OPTIONS'):
                        if not submit:
                            route.abort()  # Dry runs also block employer autosave POSTs.
                            return
                        if not form_interaction:
                            # No applicant fields have been touched. Do not send
                            # marketing/bootstrap writes or confuse them with delivery.
                            journey.data['preparation_writes_blocked']=journey.data.get('preparation_writes_blocked',0)+1
                            route.abort()
                            return
                        if not (manual_submit_handler and manual_submit_handler.active) and (before_submit is None or before_submit() is not True):
                            blocked.append(req.url.split('?')[0])
                            route.abort()
                            return
                        submitted = True  # Some forms autosave as fields change.
                        if manual_submit_handler and manual_submit_handler.active:manual_submit_handler.delivery=True
                    route.continue_()
                except ApplicationAttention:
                    if recaptcha_resource(req.url):
                        phase='after_submit' if journey.data['submit_click_attempts'] else 'after_continue' if journey.data['continue_click_attempts'] else 'preparation'
                        record_recaptcha(report,phase,'resource_blocked')
                    if req.method not in ('GET','HEAD','OPTIONS') or req.resource_type in ('document','xhr','fetch'):
                        # An aborted optional read must not hide an otherwise
                        # usable form. Missing essential data will still fail
                        # field inspection/selection. Navigation, writes and
                        # misuse of the static CDN remain hard blockers.
                        if (submit and req.method not in ('GET','HEAD','OPTIONS')) or (req.resource_type=='document' and (req.is_navigation_request() and req.frame==page.main_frame or form_interaction)) or (urlsplit(req.url).hostname or '').lower() in assets:
                            blocked.append(req.url.split('?')[0])
                        # Explain the boundary without retaining URL paths, query
                        # strings, request bodies or applicant data in diagnostics.
                        diagnostic={'host':(urlsplit(req.url).hostname or ''),'method':req.method,'resource_type':req.resource_type}
                        destinations=report.setdefault('blocked_destinations',[])
                        if diagnostic not in destinations and len(destinations)<20:destinations.append(diagnostic)
                    route.abort()

            context.route("**/*", guard)
            page = context.new_page()
            if verification_handler or manual_submit_handler:
                try:
                    if manual_submit_handler:manual_submit_handler.minimize(context,page)
                    else:verification_handler.window(context,page,'minimized')
                except Exception:
                    if visibility:raise ApplicationAttention('The background browser could not be hidden. No employer form was opened.')
            if live_watch:live_watch.attach(context,page);live_watch.set_control('opening')
            page.set_default_timeout(timeout)
            recovery=FormRecovery(report,
                can_retry=lambda:not submitted and not blocked and (not submit or before_submit is not None and before_submit() is True),
                wait=page.wait_for_timeout)
            def human_pause(labels,completed,kind='question',phase='before_submit'):
                nonlocal manual_interaction
                if not submit or not verification_handler or (journey.data['submit_click_attempts'] and kind!='recaptcha'):
                    raise ApplicationAttention('The employer requires verification by you. No new application or browser was started.')
                started=time.monotonic()
                try:success=verification_handler(context,page,labels,before_submit,completed,live_watch,kind,phase)
                except Exception:success=False
                # The existing form budget excludes bounded human waiting time.
                journey.started+=time.monotonic()-started
                reason=getattr(verification_handler,'failure_reason','') if kind in {'question','input'} else ''
                report.setdefault('verification_handoffs',[]).append({'same_browser':True,**({'user_returned_control':bool(success)} if kind=='recaptcha' else {'completed_by_user':bool(success) and not getattr(verification_handler,'refresh_requested',False)}),'kind':kind,**({'reason':reason} if reason else {})})
                if not success:raise ApplicationAttention(reason or 'The same-browser verification was cancelled, expired or lost its session. No action will be replayed automatically.')
                manual_interaction=True
                validate_public_url(page.url,hosts,resolver)
                if blocked:raise ApplicationAttention('The employer changed destination during verification. Check this application before retrying.')
            def captcha_pause(phase='before_submit'):
                if not verification_handler:raise ApplicationAttention(record_recaptcha(report,'preparation',report.get('employer_verification',{}).get('state','employer_error')))
                human_pause(['Complete the employer reCAPTCHA in this browser.'],lambda:not visible_recaptcha_challenge([f for f in page.frames if (urlsplit(f.url).hostname or '').lower() in hosts]),'recaptcha',phase)
                record_recaptcha(report,'after_submit' if phase=='after_submit' else 'preparation','user_returned')
            def open_initial_page():
                response=page.goto(url, wait_until="domcontentloaded", timeout=timeout * 2)
                if response and response.status in {502,503,504}:
                    raise TransientFormError('The employer page is temporarily unavailable.')
            recovery.run('open_employer_page',open_initial_page)
            page.wait_for_timeout(700)
            if live_watch:live_watch.set_control('reading');live_watch.capture(force=True)
            if feed_source and original_host not in APPLICATION_HOST_GROUPS[0]:
                # Follow only an observed, exact board + vacancy embed. Keep its
                # signed URL in memory, never in the report or a constructed URL.
                embeds=[]
                for _ in range(3):
                    embeds=[src for src in page.locator('iframe[src]').evaluate_all("nodes=>nodes.map(n=>n.src)") if matching_greenhouse_embed(src,feed_source)]
                    if embeds:break
                    page.wait_for_timeout(300)
                if len(set(embeds))==1 and not submitted:
                    url=embeds[0]
                    validate_public_url(url,hosts,resolver)
                    journey.data['entry']='matching_greenhouse_embed'
                    page.goto(url,wait_until='domcontentloaded',timeout=timeout*2)
                    page.wait_for_timeout(700)
            if browser_window:
                browser_window.attach(context,page)
                if verification_handler:
                    verification_handler.window_control=browser_window
                    if pause_control:verification_handler.clock=lambda:time.monotonic()-pause_control.paused_seconds
                if manual_submit_handler:manual_submit_handler.window_control=browser_window
            seen_steps = set()
            visited_links = set()
            login_attempted=False
            while journey.inspect():
                if browser_window:browser_window.check()
                validate_public_url(page.url, hosts, resolver)
                if blocked:
                    raise ApplicationAttention("This employer form uses an unsupported application destination. Open its original page to continue manually.")
                frames = []
                for frame in page.frames:
                    if frame.url in ("about:blank", ""):
                        continue
                    if (urlsplit(frame.url).hostname or '').lower() not in hosts:continue
                    if feed_source and urlsplit(frame.url).path=='/embed/job_app' and not matching_greenhouse_embed(frame.url,feed_source):
                        raise ApplicationAttention('The embedded form does not match the selected employer and vacancy.')
                    validate_public_url(frame.url, hosts, resolver)
                    frames.append(frame)
                if journey.data['continue_click_attempts']:
                    # Some employers label their final action Continue. Observe
                    # its new receipt before searching for another form/button.
                    for frame in frames:
                        match=SUCCESS.search(frame.locator('body').inner_text())
                        if match:
                            return finish('applied','The employer displayed an application confirmation after Continue.',report,receipt=match.group(0),evidence={'url':frame.url,'text':match.group(0)})
                fields, controls = [], {}
                login_frame=next((frame for frame in frames if frame.locator('input[type="password"]:visible').count()),None)
                if login_frame:
                    if submitted:
                        raise ApplicationAttention('Sign-in was requested after possible partial delivery. Check the employer outcome before retrying.')
                    if not interactive_login or not session_store or login_attempted:
                        raise ApplicationAttention('The employer requires sign-in. Its saved session is unavailable or expired; sign in privately before continuing.')
                    login_attempted=True
                    if before_submit is None or before_submit() is not True:
                        raise ApplicationAttention('This request no longer has authorization for employer sign-in.')
                    if login_handler is None:
                        from .login_handoff import sign_in
                        login_handler=sign_in
                    signed_in=login_handler(runtime,launch_options,context.storage_state(),login_frame.url,hosts,before_submit)
                    if not signed_in:
                        raise ApplicationAttention('Sign-in was cancelled or timed out. No application was submitted.')
                    if before_submit() is not True:
                        raise ApplicationAttention('This request no longer has authorization after sign-in.')
                    # Resume the selected vacancy using the private sign-in state.
                    # Never return to the start after a possibly delivered POST.
                    from .login_sessions import scoped_state
                    restored=scoped_state(signed_in['state'],hosts)
                    session_store.save(job,hosts,restored)
                    session_active=True
                    report['login_session']['saved']=True
                    context.close()
                    context=browser.new_context(accept_downloads=False,service_workers='block',storage_state=restored)
                    if visibility:context._cyberapply_visibility=visibility
                    context.on('response',observe_city_lookup)
                    context.on('response',uploads.observe_ticket)
                    context.on('response',uploads.observe_upload)
                    if verification_handler:
                        context.on('response',verification_handler.recaptcha.observe_response)
                        context.on('requestfailed',verification_handler.recaptcha.observe_failure)
                    restrict_transports(context)
                    context.route('**/*',guard)
                    blocked.clear()
                    page=context.new_page()
                    if verification_handler:
                        try:verification_handler.window(context,page,'minimized')
                        except Exception:pass
                    if live_watch:live_watch.attach(context,page)
                    page.set_default_timeout(timeout)
                    page.goto(url,wait_until='domcontentloaded',timeout=timeout*2)
                    page.wait_for_timeout(500)
                    continue
                for frame in frames:
                    if visible_recaptcha_challenge([frame]) and not protected_form(page, bool(feed_source) or bool(hosts.intersection(set().union(*APPLICATION_HOST_GROUPS[:2])))):captcha_pause()
                    if frame.locator('iframe[src*="hcaptcha"]:visible, iframe[src*="challenges.cloudflare.com"]:visible,[data-sitekey]:visible:not([data-size="invisible"]):not(.g-recaptcha)').count():
                        raise ApplicationAttention('The employer requires a verification challenge. The dropdown handoff does not handle CAPTCHA or other verification checks.')
                def read_forms():
                    # An embedded application can appear after the shell page.
                    # Rediscover frames only before any controls are filled.
                    frames[:]=[frame for frame in page.frames if frame.url not in ('about:blank','') and (urlsplit(frame.url).hostname or '').lower() in hosts]
                    for frame in frames:
                        validate_public_url(frame.url,hosts,resolver)
                        if visible_recaptcha_challenge([frame]) and not protected_form(page, bool(feed_source) or bool(hosts.intersection(set().union(*APPLICATION_HOST_GROUPS[:2])))):captcha_pause()
                        if frame.locator('iframe[src*="hcaptcha"]:visible, iframe[src*="challenges.cloudflare.com"]:visible,[data-sitekey]:visible:not([data-size="invisible"]):not(.g-recaptcha)').count():
                            raise ApplicationAttention('The employer requires a verification challenge. The dropdown handoff does not handle CAPTCHA or other verification checks.')
                    found=[(idx,frame,frame.evaluate(INSPECT)) for idx,frame in enumerate(frames)]
                    if not any(items for _,_,items in found) and not page.get_by_role('link',name=re.compile(r'^apply(?: now| for (?:this )?(?:job|role|position))?$',re.I)).count():
                        page.wait_for_timeout(300)
                        raise TransientFormError('The employer form is still loading.')
                    return found
                for fidx,frame,items in recovery.run('read_form',read_forms):
                    for field in items:
                        local_id = field["id"]
                        field["id"] = f"{fidx}:{local_id}"
                        if field.get('group'):
                            field['group']=f'{fidx}:{field["group"]}'
                        controls[field["id"]] = frame.locator(f'[data-cyberapply-field="{local_id}"]')
                        fields.append(field)
                if not fields or len(fields) > 100:
                    if not fields:
                        links = page.get_by_role('link', name=re.compile(r'^apply(?: now| for (?:this )?(?:job|role|position))?$', re.I))
                        if links.count() == 1:
                            href = links.get_attribute('href')
                            from urllib.parse import urljoin
                            target = urljoin(page.url, href or '')
                            validate_public_url(target, hosts, resolver)
                            from urllib.parse import urldefrag, unquote
                            if target in visited_links:
                                journey.data['stop_reason']='application_link_loop'
                                raise ApplicationAttention('The Apply link did not reveal an application form. The agent stopped the navigation loop; Submit was not clicked.')
                            visited_links.add(target)
                            if urldefrag(target)[0]==urldefrag(page.url)[0]:
                                anchor=unquote(urlsplit(target).fragment)
                                if anchor:
                                    page.locator('[id='+json.dumps(anchor)+']').scroll_into_view_if_needed(timeout=min(timeout,3000))
                                journey.data['anchor_followed']=True
                            else:
                                page.goto(target, wait_until='domcontentloaded')
                            page.wait_for_timeout(500)
                            continue
                    raise ApplicationAttention("No supported application form was found, or it has too many fields to inspect reliably.")
                journey.data['form_found']=True
                # Custom dropdown choices often exist only while their menu is open.
                # Inspect bounded, explicitly linked menus without selecting an answer.
                option_deadline=time.monotonic()+20
                for observed in fields:
                    if observed['type']!='combobox' or observed.get('options'):continue
                    if time.monotonic()>=option_deadline:break
                    frame=frames[int(observed['id'].split(':',1)[0])]
                    choices,truncated=capture_application_choices(frame,controls[observed['id']],observed,payload.get('applicantProfile') or {},min(1500,max(50,int((option_deadline-time.monotonic())*1000))))
                    if choices:observed.update(options=choices,optionsTruncated=truncated)
                signature = tuple((f["id"], f["label"], f["type"], f['required']) for f in fields)
                step_identity=(tuple(frame.url for frame in frames),signature)
                if step_identity in seen_steps:
                    raise ApplicationAttention("The employer form did not advance. Review its validation messages.")
                seen_steps.add(step_identity)
                # Include optional/unanswered labelled questions, not only filled controls.
                questions=report.setdefault('questions',[])
                known={(row['question'],row['field_type']) for row in questions}
                for observed in fields:
                    label=str(observed.get('label','')).strip();kind=str(observed.get('type','text'))
                    if not label or kind in {'file','hidden','password'} or re.search(r'password|captcha|verification code|security code|unlabelled field',label,re.I):continue
                    limit=choice_limit(label)
                    choices,truncated=choice_catalog(observed.get('options') or [],limit,observed.get('optionsTruncated'))
                    observed.update(options=choices,optionsTruncated=truncated)
                    if (label,kind) not in known:
                        questions.append({'question':label,'field_type':kind,'options':choices,**({'maxLength':observed['maxLength']} if isinstance(observed.get('maxLength'),int) else {}),**({'multiple':observed['multiple']} if isinstance(observed.get('multiple'),bool) else {}),'optionsSource':'browser_form','optionsTruncated':bool(observed.get('optionsTruncated')),**({'checkboxLabel':observed.get('optionLabel','')} if kind=='checkbox' else {})});known.add((label,kind))
                    elif choices:
                        next(q for q in questions if q['question']==label and q['field_type']==kind).update(options=choices,multiple=bool(observed.get('multiple')),optionsSource='browser_form',optionsTruncated=bool(observed.get('optionsTruncated')))
                plan = planner(payload, fields, report["research"])
                report["experience"] = plan.get("experience", {})
                report["cover_letter"] = plan.get("cover_letter", "")
                unresolved = list(plan.get("unresolved") or [])
                verification_ids={item['field_id'] for item in unresolved if item.get('source')=='verification'}
                answers = {a["field_id"]: a for a in plan.get("answers", [])}
                form_interaction = True
                handled_confirmed = set()
                expected_values = {}
                field_identities = {}
                attachment_hashes = {}
                def exact_confirmed(field, answer):
                    from .multiselect import parse_multiple
                    normalize=lambda s:re.sub(r'\s+',' ',str(s)).strip().casefold()
                    same_question=[f for f in fields if f['type']==field['type'] and normalize(f['label'])==normalize(field['label'])]
                    if field['type'] in {'checkbox','combobox'} and len(same_question)!=1:
                        return False
                    if field['type']=='radio' and len({f.get('group') for f in same_question})!=1:
                        return False
                    return answer and answer.get('source')=='user_confirmed' and any(
                        normalize(item.get('question',''))==normalize(field['label']) and (
                            str(item.get('value',''))==str(answer['value']) or
                            field.get('multiple') and parse_multiple(str(item.get('value','')),field.get('options') or []) is not None and parse_multiple(str(item.get('value','')),field.get('options') or [])==parse_multiple(str(answer['value']),field.get('options') or []) or
                            field['type']=='checkbox' and (answer['value']=='true' and normalize(item.get('value','')) in {'true','yes','i agree'} or answer['value']=='false' and normalize(item.get('value','')) in {'false','no'})
                        ) for item in payload.get('confirmedAnswers',[]) if isinstance(item,dict))
                def approved_choice(field,answer):
                    if exact_confirmed(field,answer):return True
                    if not answer:return False
                    if answer.get('source')=='saved_profile':
                        from .answer_memory import remembered_answer
                        remembered=remembered_answer(payload,field['label'],field)
                        return bool(remembered and remembered[0]==answer.get('value'))
                    from .profile_answers import profile_field,saved_profile_answer
                    from .answer_drafts import experience_answer
                    key=profile_field(field['label'])
                    if answer.get('source')=='edit_profile' and key and (key.endswith(('VisaRequired','RightToWork')) or key=='residenceQuestion'):
                        expected,_,_=saved_profile_answer(payload,field['label'],field)
                    elif answer.get('source')=='cv' and not re.search(r'consent|agree|privacy|terms',field['label'],re.I):
                        known=experience_answer(field['label'],str(cv.get('text','')),field['type'])
                        expected=known[0] if known and not known[2] else None
                    else:return False
                    if field['type']=='checkbox' and expected in {'Yes','No'}:expected='true' if expected=='Yes' else 'false'
                    return expected is not None and expected==answer.get('value')
                if live_watch:live_watch.set_control('agent')
                for field in fields:
                    try:
                        if browser_window:browser_window.check()
                        control = controls[field["id"]]
                        kind, label = field["type"], field["label"].lower()
                        answer = answers.get(field["id"])
                        identity=control.evaluate(CONTROL_IDENTITY)
                        field_identities[field['id']]=identity
                        if field['id'] in verification_ids:
                            proof=human_proofs.get(identity)
                            if proof and manual_value(field,control)==proof:
                                expected_values[field['id']]=proof;handled_confirmed.add(field['id'])
                            continue  # Only the person may fill this control.
                        def same_question(operation):
                            if control.evaluate(CONTROL_IDENTITY)!=identity:
                                raise ApplicationAttention('The employer changed this question during preparation. The old answer was not replayed; inspect the changed form before continuing.')
                            return operation()
                        if kind == "file" and field['id'] in sync_attachments:
                            retained,checksum=sync_attachments[field['id']]
                            actual=control.evaluate("""async e=>{const f=e.files?.[0];if(!f)return '';const b=await crypto.subtle.digest('SHA-256',await f.arrayBuffer());return [...new Uint8Array(b)].map(v=>v.toString(16).padStart(2,'0')).join('');}""")
                            if actual!=checksum:raise ApplicationAttention('The original attachment changed during synchronization. No attachment or submission was replayed.')
                            expected_values[field['id']]=retained;attachment_hashes[field['id']]=checksum
                            continue
                        if kind == "file":
                            if re.search(r"cover.?letter", label):
                                if not answer or not (answer.get('source')=='user_confirmed' or answer.get('source')=='cv_and_job' and answer.get('automatic') is True):
                                    if not any(item.get('field_id')==field['id'] for item in unresolved):unresolved.append({'field_id':field['id'],'question':field['label'],'source':'generated','suggested_value':report['cover_letter'],'reason':'Approve the generated cover letter before upload.'})
                                    continue
                                report['cover_letter']=str(answer['value'])
                                report['answers'].append({**answer,'question':field['label']})
                                if not report["cover_letter"]:
                                    unresolved.append({"field_id":field["id"],"question":field["label"],"reason":"No grounded cover letter was prepared."})
                                else:
                                    approved_file=bool(cover_letter_bytes and reviewed_letter.get('text')==report['cover_letter'])
                                    letter_bytes=cover_letter_bytes if approved_file else report['cover_letter'].encode()
                                    letter_name='cover-letter.docx' if approved_file else 'cover-letter.txt'
                                    letter_type=reviewed_letter['type'] if approved_file else 'text/plain'
                                    uploads.arm('cover_letter',letter_name,letter_type,letter_bytes)
                                    control.set_input_files({"name":letter_name,"mimeType":letter_type,"buffer":letter_bytes})
                                    expected_values[field['id']]=('file',{'name':letter_name,'size':len(letter_bytes)})
                                    attachment_hashes[field['id']]=hashlib.sha256(letter_bytes).hexdigest()
                            elif re.search(r"resume|résumé|\bcv\b", label):
                                name = str(cv.get("name") or "CV.pdf").replace('\\','/').split('/')[-1]
                                uploads.arm('resume',name,cv.get('type') or 'application/octet-stream',cv_bytes)
                                control.set_input_files({"name":name,"mimeType":cv.get("type") or "application/octet-stream","buffer":cv_bytes})
                                expected_values[field['id']]=('file',{'name':name,'size':len(cv_bytes)})
                                attachment_hashes[field['id']]=hashlib.sha256(cv_bytes).hexdigest()
                                journey.data['cv_attached']=True
                            elif field["required"]:
                                unresolved.append({"field_id":field["id"],"question":field["label"],"reason":"This required attachment is not the selected CV."})
                            continue
                        answer = answers.get(field["id"])
                        if field.get('multiple') and kind in {'combobox','select'}:
                            from .multiselect import select_multiple, selected_multiple, parse_multiple
                            if approved_choice(field,answer) and answer:
                                try:
                                    selected=same_question(lambda:select_multiple(frames[int(field['id'].split(':',1)[0])],control,field,answer['value'],min(timeout,3000)))
                                    expected_values[field['id']]=('multiple',selected)
                                    handled_confirmed.add(field['id']);report['answers'].append({**answer,'question':field['label']})
                                except DropdownAttention as error:unresolved.append({'field_id':field['id'],'question':field['label'],'field_type':kind,'reason':str(error),'source':'agent_recovery'})
                            elif field['required'] and not any(q.get('field_id')==field['id'] for q in unresolved):
                                unresolved.append({'field_id':field['id'],'question':field['label'],'field_type':kind,'reason':'Select the applicable employer choices in CyberApply; no selection was assumed.'})
                            continue
                        if kind == 'checkbox':
                            if approved_choice(field,answer) and answer['value'] in {'true','false'}:
                                control.set_checked(answer['value']=='true')
                                expected_values[field['id']]=('checked',answer['value']=='true')
                                handled_confirmed.add(field['id'])
                                report['answers'].append({**answer, 'question':field['label']})
                            elif field['required'] and not any(item.get('field_id')==field['id'] for item in unresolved):
                                unresolved.append({'field_id':field['id'],'question':field['label'],'reason':'This required checkbox needs explicit confirmation for this exact question.'})
                            elif field.get('checked'):
                                control.set_checked(False)  # Employer default opt-in is not user consent.
                            if not field['required'] and field['id'] not in expected_values:
                                expected_values[field['id']]=('checked',False)
                            continue
                        if kind == 'radio':
                            if approved_choice(field,answer) and field.get('nativeControl') and field.get('groupQuestion') and field['options'].count(str(answer['value']))==1:
                                if str(answer['value'])==field.get('optionLabel'):
                                    control.check()
                                    expected_values[field['id']]=('checked',True)
                                    report['answers'].append({**answer, 'question':field['label']})
                                handled_confirmed.add(field['id'])
                            elif field['required']:
                                if not any(item.get('field_id')==field['id'] for item in unresolved):
                                    unresolved.append({'field_id':field['id'],'question':field['label'],'reason':'This required radio question needs an explicit matching choice.'})
                            elif field.get('checked'):
                                if not field.get('nativeControl'):
                                    raise ApplicationAttention('The employer preselected an optional personal choice. Review it before applying.')
                                control.evaluate("e=>{e.checked=false;e.dispatchEvent(new Event('change',{bubbles:true}));}")
                            if not approved_choice(field,answer) and not field['required'] and field.get('nativeControl'):
                                expected_values[field['id']]=('checked',False)
                            continue
                        if kind == "combobox":
                            from .profile_answers import profile_field, saved_profile_answer
                            normalize=lambda s:re.sub(r'\s+',' ',str(s)).strip().casefold()
                            unique=sum(f['type']=='combobox' and normalize(f['label'])==normalize(field['label']) for f in fields)==1
                            permitted=bool(unique and exact_confirmed(field,answer))
                            if unique and answer and answer.get('source')=='edit_profile' and profile_field(field['label']):
                                expected,_,_=saved_profile_answer(payload,field['label'],field)
                                from .choice_matching import unique_option
                                mapped=unique_option(field['label'],expected,field.get('options') or [],payload.get('applicantProfile') or {}) if expected is not None and field.get('options') and not field.get('phoneCountry') else expected
                                permitted=mapped is not None and mapped==answer.get('value')
                            elif unique and answer and answer.get('source')=='saved_profile':
                                from .answer_memory import remembered_answer
                                remembered=remembered_answer(payload,field['label'],field)
                                permitted=bool(remembered and remembered[0]==answer.get('value'))
                            elif unique and answer and answer.get('source')=='cv':
                                # Recompute from the exact chosen CV, not an arbitrary
                                # planner assertion or a previous employer's option.
                                from .reasoning import build_plan
                                known=build_plan(payload,[field]).get('answers',[])
                                permitted=bool(len(known)==1 and known[0]['source']=='cv' and known[0]['value']==answer.get('value'))
                            try:
                                if answer and permitted:
                                    dropdown_issue=['']
                                    def choose_dropdown():
                                        try:return select_combobox(frames[int(field['id'].split(':',1)[0])],control,({**field,'phoneCountry':False} if field.get('phoneCountry') else field),str(answer['value']),payload.get('applicantProfile') or {},timeout)
                                        except DropdownAttention as error:
                                            dropdown_issue[0]=str(error)
                                            if error.transient:raise TransientFormError(str(error)) from None
                                            raise
                                    selected=recovery.run('select_labelled_dropdown',lambda:same_question(choose_dropdown),field['id'])
                                    expected_values[field['id']]=('combobox',selected)
                                    handled_confirmed.add(field['id'])
                                    report['answers'].append({**answer,'question':field['label'],'selected_option':selected})
                                elif field['required'] or has_unreviewed_selection(control):
                                    if not any(item.get('field_id')==field['id'] for item in unresolved):
                                        unresolved.append({'field_id':field['id'],'question':field['label'],'reason':'This dropdown needs a unique, fact-backed or explicitly confirmed answer. No option was assumed.'})
                            except RecoveryStopped as error:
                                report['unresolved']=[{'field_id':field['id'],'question':field['label'],'reason':dropdown_issue[0]+' '+str(error),'source':'agent_recovery'}]
                                if profile_field(field['label'])=='city' and report.get('city_lookup',{}).get('status')=='no_results':
                                    message="The employer's city search found no match for the saved City. Enter your full city name in Edit Profile, then continue. No location was guessed."
                                    report['unresolved'][0].update(reason=message,source='edit_profile')
                                    raise ApplicationAttention(message) from None
                                raise
                            except DropdownAttention as error:
                                unresolved.append({'field_id':field['id'],'question':field['label'],'reason':str(error),'source':'agent_recovery'})
                            continue
                        if answer:
                            value = str(answer["value"])
                            if kind == "select":
                                if value not in field["options"]:
                                    raise ApplicationAttention("A suggested answer does not match the employer's available choices.")
                                def select_native():
                                    choices=control.locator('option').evaluate_all("items=>items.filter(e=>!e.disabled&&!e.closest('optgroup[disabled]')).map(e=>e.text)")
                                    if choices.count(value)!=1:
                                        raise DropdownAttention('No unique enabled employer option matches the saved answer.')
                                    control.select_option(label=value,timeout=min(timeout,3000))
                                    if control.evaluate("e=>e.selectedOptions[0]?.text||''")!=value:
                                        raise TransientFormError('The employer dropdown did not retain the selected answer.')
                                try:
                                    recovery.run('select_native_option',lambda:same_question(select_native),field['id'])
                                except DropdownAttention as error:
                                    unresolved.append({'field_id':field['id'],'question':field['label'],'reason':str(error),'source':'agent_recovery'})
                                    continue
                                expected_values[field['id']]=('select',value)
                            elif kind in ("text", "email", "tel", "url", "number", "textarea", "search", "date"):
                                from .text_fields import prepare_text
                                actual_limit=control.evaluate('e=>typeof e.maxLength==="number"?e.maxLength:-1')
                                value,problem=prepare_text({**field,'maxLength':actual_limit},answer)
                                if problem:
                                    unresolved.append({'field_id':field['id'],'question':field['label'],'field_type':kind,'maxLength':actual_limit,'source':'user_input','reason':problem,'suggested_value':str(answer['value'])})
                                    continue
                                answer={**answer,'value':value}
                                def fill_saved():
                                    control.fill(value,timeout=min(timeout,3000))
                                    from .profile_answers import profile_field
                                    from .phone import matches_phone
                                    if not (matches_phone(control,value) if profile_field(field['label'])=='phone' else control.input_value()==value):raise TransientFormError('The field did not retain the saved answer.')
                                try:recovery.run('fill_saved_answer',lambda:same_question(fill_saved),field['id'])
                                except RecoveryStopped:
                                    report['unresolved']=[*unresolved,{'field_id':field['id'],'question':field['label'],'field_type':kind,'source':'agent_recovery','reason':'The employer text control did not retain the saved answer after bounded repairs. Your answer is preserved; this is a technical field failure.','suggested_value':str(answer['value'])}]
                                    raise
                                from .profile_answers import profile_field
                                expected_values[field['id']]=('phone' if profile_field(field['label'])=='phone' else 'value',value)
                            else:
                                unresolved.append({"field_id":field["id"],"question":field["label"],"reason":"This control is not supported."})
                            report["answers"].append({**answer, "question":field["label"]})
                        elif field["required"] and not any(item.get('field_id')==field['id'] for item in unresolved):
                            unresolved.append({"field_id":field["id"],"question":field["label"],"reason":"The CV or saved Edit Profile does not establish an answer."})
                    finally:
                        if live_watch:
                            try:
                                live_watch.capture(force=True)
                                page.wait_for_timeout(150)  # Let the video retain this actual form action.
                            except Exception:pass
                # Menus may load only after phone/country or earlier answers settle.
                # Refresh metadata before returning a pause; no answers are replayed.
                from .form_choices import refresh_missing_choices
                refresh_missing_choices(frames,controls,fields,report,payload.get('applicantProfile') or {})
                # A phone-country menu may initialize after its phone input.
                # Fill only this previously unresolved control, once real
                # choices exist. Never replay a filled answer, upload or step.
                for field in fields:
                    if not field.get('phoneCountry') or field['id'] in expected_values or not field.get('options') or not any(item.get('field_id')==field['id'] for item in unresolved):continue
                    from .profile_answers import saved_profile_answer
                    value,proof,_=saved_profile_answer(payload,field['label'],field)
                    if value is None or field['options'].count(value)!=1:continue
                    control=controls[field['id']];frame=frames[int(field['id'].split(':',1)[0])]
                    def choose_late_phone_country():
                        if control.count()!=1 or control.evaluate(CONTROL_IDENTITY)!=field_identities.get(field['id']):raise ApplicationAttention('The phone-country question changed. No old selection was replayed.')
                        return select_combobox(frame,control,{**field,'phoneCountry':False},value,payload.get('applicantProfile') or {},min(timeout,3000))
                    try:
                        selected=recovery.run('select_labelled_dropdown',choose_late_phone_country,field['id'])
                        expected_values[field['id']]=('combobox',selected);handled_confirmed.add(field['id'])
                        report['answers'].append({'field_id':field['id'],'question':field['label'],'value':value,'selected_option':selected,'source':'edit_profile','evidence':proof})
                    except (DropdownAttention,RecoveryStopped):pass  # Retain the honest unresolved technical pause.
                # De-duplicate and ignore planner file omissions once the exact CV was uploaded.
                if submit:
                    try:uploads.settle(page,timeout)
                    except UploadRejected as error:raise ApplicationAttention(str(error)) from None
                if blocked:
                    raise ApplicationAttention('An employer request was blocked during preparation. Submit was not clicked; review the destination details in the report.')
                def verify_expected():
                    for field_id,(kind,expected) in expected_values.items():
                        control=controls[field_id]
                        from .phone import matches_phone
                        from .multiselect import selected_multiple
                        actual=(selected_multiple(frames[int(field_id.split(':',1)[0])],control,expected) if kind=='multiple' else matches_phone(control,expected) if kind=='phone' else selected_display(control,expected,frames[int(field_id.split(':',1)[0])]) if kind=='combobox' else control.is_checked() if kind=='checked' else
                            control.evaluate("e=>e.files?.[0]?{name:e.files[0].name,size:e.files[0].size}:null") if kind=='file' else
                            control.evaluate("e=>e.selectedOptions[0]?.text||''") if kind=='select' else control.input_value())
                        if (kind in {'combobox','phone','multiple'} and actual is not True) or (kind not in {'combobox','phone','multiple'} and actual!=expected):
                            raise ApplicationAttention('An answer or attachment changed after preparation. Review the form before applying.')
                        if kind=='file' and manual_interaction:
                            checksum=control.evaluate("""async e=>{const f=e.files?.[0];if(!f)return '';const b=await crypto.subtle.digest('SHA-256',await f.arrayBuffer());return [...new Uint8Array(b)].map(v=>v.toString(16).padStart(2,'0')).join('');}""")
                            if checksum!=attachment_hashes.get(field_id):raise ApplicationAttention('The chosen attachment bytes changed during verification. No submit was attempted.')
                report["unresolved"] = list({x["field_id"]:x for x in unresolved if x['field_id'] not in handled_confirmed and not any(f["id"]==x["field_id"] and f["type"]=="file" and re.search(r"resume|résumé|\bcv\b|cover.?letter", f["label"],re.I) for f in fields)}.values())
                profile_sync=getattr(verification_handler,'profile_sync',None)
                if profile_sync and profile_sync.pending:
                    ordinary=[item for item in report['unresolved'] if item.get('source')!='verification']
                    verify_expected()
                    try:profile_sync.acknowledge(report,'form_needs_answers' if ordinary else None)
                    except (HTTPError,OSError):profile_sync.failed=True  # Keep this page alive; only the acknowledgement may retry.
                if report['unresolved'] and (all(item.get('source')=='verification' for item in report['unresolved']) or profile_sync and profile_sync.failed and any(item.get('source')=='verification' for item in report['unresolved'])):
                    manual_fields=[f for f in fields if f['id'] in {item['field_id'] for item in report['unresolved'] if item.get('source')=='verification'}]
                    if not manual_fields or not all(identity_dropdown(f) for f in manual_fields):
                        raise ApplicationAttention('This verification is not the human-versus-AI dropdown. The agent paused without opening a handoff or submitting.')
                    def completed_manually():
                        observed={}
                        for field in manual_fields:
                            control=controls[field['id']];value=manual_value(field,control)
                            if value is None:return False
                            observed[control.evaluate(CONTROL_IDENTITY)]=value
                        human_proofs.update(observed);return True
                    human_pause([f['label'] for f in manual_fields],completed_manually)
                    if getattr(verification_handler,'refresh_requested',False):
                        verification_handler.refresh_requested=False
                        sync_attachments={key:(value,attachment_hashes[key]) for key,value in expected_values.items() if value[0]=='file'}
                        seen_steps.discard(step_identity)
                        report['answers']=[]
                        continue  # Replan/refill the same page, CV, claim and paused handoff.
                    for field in manual_fields:
                        proof=human_proofs.get(controls[field['id']].evaluate(CONTROL_IDENTITY))
                        if not proof:raise ApplicationAttention('The employer changed its verification control. No old answer was replayed.')
                        expected_values[field['id']]=proof
                    report['unresolved']=[]
                # Ordinary employer questions stay in CyberApply's existing answer
                # editor, with captured dropdown/checkbox metadata. Only actual
                # verification uses a browser handoff; never invent missing facts.
                if report["unresolved"]:
                    technical=any(item.get('source')=='agent_recovery' for item in report['unresolved'])
                    return finish("uncertain" if submitted else "needs_attention", "The employer may have saved a partial application before requesting more answers. Check its status before retrying; review the agent report." if submitted else "Automatic form repairs could not confirm an employer control. Saved details are preserved; review the technical reason in the report." if technical else "The form needs answers or choices missing from the CV or saved Edit Profile. Review the saved agent report.", report)
                page.wait_for_timeout(300)
                refreshed = [(fidx, f) for fidx, frame in enumerate(frames) for f in frame.evaluate(INSPECT)]
                refreshed_signature = tuple((f'{idx}:{f["id"]}', f['label'], f['type'], f['required']) for idx, f in refreshed)
                if refreshed_signature != signature:
                    continue  # A selection revealed new questions; inspect them before any click.
                verify_expected()
                for frame in frames:
                    if frame.locator('input:invalid:visible, textarea:invalid:visible, select:invalid:visible').count():
                        raise ApplicationAttention("The employer rejected a field value or revealed another required answer. Review the form.")
                buttons, associated_buttons = [], []
                manual_policy=payload.get('manualFinalSubmitOnly') is True or protected_form(page,bool(feed_source) or bool(hosts.intersection(set().union(*APPLICATION_HOST_GROUPS[:2])))) or 'employer_verification' in report
                for fidx, frame in enumerate(frames):
                    prepared=[key.split(':',1)[1] for key in expected_values if key.startswith(f'{fidx}:')]
                    candidates = frame.locator('button:visible, input[type="submit"]:visible, input[type="button"]:visible')
                    for i in range(candidates.count()):
                        item = candidates.nth(i)
                        if item.is_enabled() or manual_policy:
                            text = (item.inner_text() if item.evaluate("e=>e.tagName") != "INPUT" else item.get_attribute('value') or '').strip()
                            action=None
                            if re.fullmatch(r"(?:submit(?: application)?|send application|apply(?: now)?|complete application)",text,re.I):
                                action='submit'
                            elif re.fullmatch(r"(?:next|continue|next step|review application)",text,re.I):
                                action='next'
                            if action and (item.is_enabled() or action=='submit' and manual_policy):
                                buttons.append((action,item))
                                # The page's introductory Apply button may just
                                # scroll to the form. Prefer actions belonging
                                # to a form that actually owns prepared inputs.
                                associated=item.evaluate("""(e,ids)=>{
                                  const owner=x=>x.form||x.closest('form,[role="form"]');
                                  const form=owner(e);if(!form)return false;
                                  return [...document.querySelectorAll('[data-cyberapply-field]')].some(
                                    x=>ids.includes(x.getAttribute('data-cyberapply-field'))&&owner(x)===form);
                                }""",prepared)
                                if associated:associated_buttons.append((action,item))
                if associated_buttons:buttons=associated_buttons
                report['submission_control']={'association':'prepared_application_form' if associated_buttons else 'unscoped_unique','candidate_count':len(buttons)}
                if len(buttons) != 1:
                    raise ApplicationAttention("The next step or submit button is ambiguous. Review the employer page.")
                action, button = buttons[0]
                # A stale receipt in ANY application frame must not verify this request.
                previous_texts = [frame.locator('body').inner_text() for frame in frames]
                if any(SUCCESS.search(text) for text in previous_texts):
                    raise ApplicationAttention("A confirmation message was already on the page. Check the employer before making another application.")
                if action == "next":
                    if not submit:
                        return finish("needs_attention", "Dry run filled this step. Advancing could send data to the employer, so no next-step or submit button was clicked.", report)
                    if before_submit is None or before_submit() is not True:
                        raise ApplicationAttention("This request no longer has current authorization to advance the employer form.")
                    verify_expected()
                    if report.get('employer_verification',{}).get('state')=='resource_blocked':captcha_pause();verify_expected()
                    if observed_recaptcha_error(frames) or report.get('employer_verification',{}).get('state')=='resource_blocked':
                        raise ApplicationAttention(record_recaptcha(report,'preparation',report.get('employer_verification',{}).get('state','employer_error')))
                    submitted = True  # Some ATS save a partial application on Continue.
                    journey.data['continue_click_attempts']+=1
                    button.click()
                    # Observe a transition without ever clicking Continue twice.
                    # Slow receipt pages can be the final result of this action.
                    transition_deadline=time.monotonic()+min(timeout*2,10000)/1000
                    while True:
                        if browser_window:browser_window.check()
                        page.wait_for_timeout(150)
                        validate_public_url(page.url,hosts,resolver)
                        if report.get('employer_verification',{}).get('state')=='resource_blocked':
                            journey.data['stop_reason']='employer_verification_required'
                            return finish('uncertain',record_recaptcha(report,'after_continue','resource_blocked'),report)
                        if blocked:raise ApplicationAttention('The employer changed destination after Continue. Check its outcome before retrying.')
                        current_frames=[f for f in page.frames if f.url not in ('about:blank','') and (urlsplit(f.url).hostname or '').lower() in hosts]
                        current_fields=[]
                        for idx,frame in enumerate(current_frames):
                            validate_public_url(frame.url,hosts,resolver)
                            match=SUCCESS.search(frame.locator('body').inner_text())
                            if match:
                                return finish('applied','The employer displayed an application confirmation after Continue.',report,receipt=match.group(0),evidence={'url':frame.url,'text':match.group(0)})
                            current_fields.extend((f'{idx}:{f["id"]}',f['label'],f['type'],f['required']) for f in frame.evaluate(INSPECT))
                        if observed_recaptcha_error(current_frames):
                            journey.data['stop_reason']='employer_verification_required'
                            return finish('uncertain',record_recaptcha(report,'after_continue','employer_error'),report)
                        if current_fields and (tuple(f.url for f in current_frames),tuple(current_fields))!=step_identity:break
                        if time.monotonic()>=transition_deadline:
                            journey.data['stop_reason']='continue_did_not_advance'
                            raise ApplicationAttention('Continue was clicked once, but the employer did not show a new step or confirmation. Check its outcome; the action was not replayed.')
                    continue
                if not submit:
                    return finish("needs_attention", "Dry run complete: the form was filled but not submitted. Review the agent report before enabling submission.", report)
                if before_submit is None or before_submit() is not True:
                    raise ApplicationAttention("This request no longer has current submission authorization. Review it in CyberApply.")
                verify_expected()
                manual_required=payload.get('manualFinalSubmitOnly') is True or manual_policy or protected_form(page)
                if manual_required:
                    if not manual_submit_handler:
                        return finish('needs_attention','Ready – submit it yourself. Update/connect the visible CyberApply runner to keep this exact browser open. The agent did not click Submit.',report)
                    outcome=manual_submit_handler.wait(context,page,report,journey,hosts,SUCCESS,verification_handler.recaptcha if verification_handler else None,live_watch)
                    return finish(outcome.pop('status'),outcome.pop('message'),report,**outcome)
                if report.get('employer_verification',{}).get('state')=='resource_blocked':captcha_pause();verify_expected()
                if observed_recaptcha_error(frames) or report.get('employer_verification',{}).get('state')=='resource_blocked':
                    raise ApplicationAttention(record_recaptcha(report,'preparation',report.get('employer_verification',{}).get('state','employer_error')))
                # Authorization is checked immediately before the irreversible click.
                for frame in frames:
                    if frame.locator('input:invalid:visible, textarea:invalid:visible, select:invalid:visible').count():
                        raise ApplicationAttention("A required answer changed before submission. Review the form.")
                submitted = True  # A timed-out click may still have delivered a POST.
                journey.data['submit_click_attempts']+=1
                confirmation_ms=min(timeout*3,45000)
                report['confirmation_wait']={'max_wait_ms':confirmation_ms,'submit_click_attempts':1,'outcome':'waiting'}
                button.click()
                deadline=time.monotonic()+confirmation_ms/1000
                while True:
                    if browser_window:browser_window.check()
                    page.wait_for_timeout(150)
                    if live_watch:live_watch.capture()
                    validate_public_url(page.url, hosts, resolver)
                    check_frames=[f for f in page.frames if f.url not in ('about:blank','') and (urlsplit(f.url).hostname or '').lower() in hosts]
                    if verification_handler and not observed_recaptcha_error(check_frames) and (report.get('employer_verification',{}).get('state')=='resource_blocked' or visible_recaptcha_challenge(check_frames)):
                        pause_started=time.monotonic();captcha_pause('after_submit');deadline+=time.monotonic()-pause_started
                    if report.get('employer_verification',{}).get('state')=='resource_blocked':
                        report['confirmation_wait']['outcome']='verification_required'
                        journey.data['stop_reason']='employer_verification_required'
                        return finish('uncertain',record_recaptcha(report,'after_submit','resource_blocked'),report)
                    if blocked:
                        report['confirmation_wait']['outcome']='blocked_redirect'
                        return finish("uncertain", "The employer may have received the application, but a redirect prevented confirmation. Check before retrying.", report)
                    for frame in page.frames:
                        if frame.url in ('about:blank','') or (urlsplit(frame.url).hostname or '').lower() not in hosts:continue
                        validate_public_url(frame.url,hosts,resolver)
                        confirmation=SUCCESS.search(frame.locator('body').inner_text())
                        if confirmation:
                            text=confirmation.group(0)
                            report['confirmation_wait']['outcome']='confirmed'
                            return finish('applied','The employer displayed an application confirmation.',report,receipt=text,evidence={'url':frame.url,'text':text})
                    current_frames=[f for f in page.frames if f.url not in ('about:blank','') and (urlsplit(f.url).hostname or '').lower() in hosts]
                    if observed_recaptcha_error(current_frames):
                        report['confirmation_wait']['outcome']='verification_required'
                        journey.data['stop_reason']='employer_verification_required'
                        return finish('uncertain',record_recaptcha(report,'after_submit','employer_error'),report)
                    if time.monotonic()>=deadline:break
                report['confirmation_wait']['outcome']='not_confirmed'
                return finish("uncertain", "Submit was clicked, but no explicit employer confirmation was found. Check the employer or inbox before retrying.", report)
            raise ApplicationAttention('The employer form reached the bounded progress budget. The agent stopped without replaying Continue or Submit. Review the recorded actions and employer outcome.')
    except (ApplicationAttention,RecoveryStopped) as exc:
        return finish("uncertain" if submitted else "needs_attention", str(exc), report)
    except Exception:
        return finish("uncertain" if submitted else "failed", "The browser stopped after a possible submission; check the employer before retrying." if submitted else "The browser could not finish this form. No submission was attempted.", report)
    finally:
        if browser_window:
            try:browser_window.close()
            except Exception:pass
        if live_watch:
            try:live_watch.detach()
            except Exception:pass
        if browser:
            try:
                browser.close()
            except Exception:
                pass
        if visibility:visibility.close()
