"""Passive widget readiness before an explicit Open; never execute a challenge."""
from urllib.parse import urlsplit
from .employer_verification import recaptcha_resource

GREENHOUSE_HOSTS={'boards.greenhouse.io','job-boards.greenhouse.io','boards.eu.greenhouse.io','job-boards.eu.greenhouse.io'}

# Only the provider's load callback is registered. No execute/getResponse,
# response field, token, challenge answer, form action or navigation is read.
READINESS="""()=>{
 const indicated=!!document.querySelector('script[src*="/recaptcha/"],iframe[src*="/recaptcha/"],.g-recaptcha,.grecaptcha-badge,[data-recaptcha],[name="g-recaptcha-response"]')||/protected by recaptcha/i.test(document.body?.innerText||'');
 const api=window.grecaptcha?.enterprise||window.grecaptcha;
 if(!api||typeof api.ready!=='function')return {indicated,ready:false};
 let state=window.__cyberapplyRecaptchaLoad;
 if(!state||state.api!==api){state={api,ready:false};window.__cyberapplyRecaptchaLoad=state;try{api.ready(()=>{state.ready=true;});}catch{}}
 return {indicated:true,ready:state.ready===true};
}"""

def recaptcha_load_state(page,hosts):
    """Readiness is loading only, not proof of successful human verification."""
    frames=[frame for frame in page.frames if (urlsplit(frame.url).hostname or '').lower() in hosts]
    required=any((urlsplit(frame.url).hostname or '').lower() in GREENHOUSE_HOSTS for frame in frames)
    api_ready=False
    for frame in frames:
        try:
            handle=frame.wait_for_function(READINESS,timeout=750)
            try:state=handle.json_value()
            finally:handle.dispose()
            required=required or bool(state.get('indicated'))
            api_ready=api_ready or state.get('ready') is True
        except Exception:
            # A navigating document is not evidence that the widget loaded.
            required=True
    widget_loaded=False
    for frame in page.frames:
        try:
            if recaptcha_resource(frame.url) and urlsplit(frame.url).path.rstrip('/').endswith('/anchor'):
                required=True
                handle=frame.wait_for_function("()=>document.readyState==='complete'&&!!document.querySelector('.rc-anchor')",timeout=750)
                handle.dispose();widget_loaded=True
        except Exception:pass
    if not required:return 'not_required'
    return 'ready' if api_ready and widget_loaded else 'loading'
