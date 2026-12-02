"""Fictional provider pages: no CAPTCHA, employer or real application contacted."""
from contextlib import contextmanager
from copy import deepcopy
from types import SimpleNamespace
from uuid import uuid4
import pytest
from application_agent.recaptcha_readiness import recaptcha_load_state
from application_agent.manual_submit import ManualSubmit

URL='https://job-boards.greenhouse.io/fixture/jobs/123'
HOSTS={'job-boards.greenhouse.io'}
HTML='''<form><label>Email<input name="email"></label><label>CV<input type="file"></label>
<label><input type="checkbox" name="ack">Acknowledged</label></form>
<div class="grecaptcha-badge" style="visibility:hidden"><iframe src="https://www.google.com/recaptcha/api2/anchor?fixture=only"></iframe></div>
<script>window.grecaptcha={ready:fn=>window.fixtureLoaded=fn};</script>
<button onclick="window.fixtureLoaded?.()">Fixture: finish loading</button>'''

@contextmanager
def fixture(html=HTML,widget='<div class="rc-anchor">Isolated load fixture</div>'):
    from playwright.sync_api import sync_playwright
    requests=[]
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='chrome',headless=True)
        context=browser.new_context()
        def route(r):
            requests.append((r.request.method,r.request.url.split('?')[0]))
            r.fulfill(content_type='text/html',body=widget if '/recaptcha/' in r.request.url else html)
        context.route('**/*',route)
        page=context.new_page();page.goto(URL,wait_until='load')
        page.get_by_label('Email',exact=True).fill('fictional@example.test')
        page.get_by_label('CV',exact=True).set_input_files({'name':'chosen.pdf','mimeType':'application/pdf','buffer':b'fictional chosen CV'})
        page.get_by_label('Acknowledged').check()
        try:yield context,page,requests
        finally:context.close();browser.close()

def intact(page):
    assert page.get_by_label('Email',exact=True).input_value()=='fictional@example.test'
    assert page.get_by_label('CV',exact=True).evaluate('e=>e.files[0].name')=='chosen.pdf'
    assert page.get_by_label('Acknowledged').is_checked()

def test_badge_and_api_stub_are_not_readiness_but_loaded_hidden_widget_is():
    with fixture() as (_,page,requests):
        assert recaptcha_load_state(page,HOSTS)=='loading'
        page.get_by_role('button',name='Fixture: finish loading').click()
        assert recaptcha_load_state(page,HOSTS)=='ready'
        intact(page)
        assert sum(url==URL for _,url in requests)==1
        assert all(method=='GET' for method,_ in requests)

def test_missing_or_error_widget_never_counts_even_when_api_load_callback_fires():
    with fixture(widget='<p>Provider network error</p>') as (_,page,_):
        assert recaptcha_load_state(page,HOSTS)=='loading'
        page.get_by_role('button',name='Fixture: finish loading').click()
        assert recaptcha_load_state(page,HOSTS)=='loading'
        intact(page)

def test_plain_manual_form_needs_no_recaptcha_and_detached_navigation_is_not_ready():
    value=SimpleNamespace(json_value=lambda:{'indicated':False,'ready':False},dispose=lambda:None)
    plain=SimpleNamespace(frames=[SimpleNamespace(url='https://employer.example/apply',wait_for_function=lambda *_,**kwargs:value)])
    assert recaptcha_load_state(plain,{'employer.example'})=='not_required'
    def disappeared(_):raise RuntimeError('Document changed')
    plain.frames[0].wait_for_function=disappeared
    assert recaptcha_load_state(plain,{'employer.example'})=='loading'

def exercise(monkeypatch,timeout=False,cancel=False):
    if timeout:monkeypatch.setattr('application_agent.manual_submit.RECAPTCHA_OPEN_WAIT_SECONDS',0)
    calls=[];windows=[];nonce=str(uuid4());second=str(uuid4())
    with fixture() as (context,page,requests):
        def api(_,body):
            calls.append(deepcopy(body));prep=body.get('openPreparation',{})
            if body.get('openError')=='recaptcha_unavailable':
                assert not windows;intact(page);page.get_by_role('button',name='Fixture: finish loading').click()
                return {'session':{'state':'ready','openRequested':True,'openCommandId':second,'approvedHosts':[]}}
            if prep.get('state')=='loading':
                assert not windows and not body.get('openedCommandId');intact(page)
                if cancel:return {'session':{'state':'cancel_requested','openRequested':False,'approvedHosts':[]}}
                page.get_by_role('button',name='Fixture: finish loading').click()
            return {'session':{'state':'cancel_requested' if windows else 'ready','openRequested':True,'openCommandId':second if timeout and any(c.get('openError') for c in calls) else nonce,'approvedHosts':[]}}
        actor=ManualSubmit(api,{'requestId':'fixture','claimId':'fixture-claim'},notify=None)
        actor.minimize=lambda *_:None
        def show(ctx,p):
            assert ctx is context and p is page
            assert recaptcha_load_state(page,HOSTS)=='ready';intact(page);windows.append(page)
        actor.window=show
        j=SimpleNamespace(data={'version':1,'continue_click_attempts':0,'submit_click_attempts':0,'possible_delivery':False})
        result=actor.wait(context,page,{'journey':j.data},j,HOSTS,None)
        assert result['status']=='uncertain' and all(method=='GET' for method,_ in requests)
        assert sum(url==URL for _,url in requests)==1
        assert j.data['submit_click_attempts']==0 and not j.data['possible_delivery'];intact(page)
    return calls,windows

def test_open_waits_then_shows_same_filled_page_once(monkeypatch):
    calls,windows=exercise(monkeypatch)
    assert len(windows)==1
    assert any(c.get('openPreparation',{}).get('state')=='loading' for c in calls)
    assert any(c.get('openPreparation',{}).get('state')=='ready' and c.get('openedCommandId') for c in calls)

def test_timeout_keeps_page_and_new_open_can_succeed_without_refilling(monkeypatch):
    calls,windows=exercise(monkeypatch,timeout=True)
    assert len(windows)==1
    assert any(c.get('openError')=='recaptcha_unavailable' for c in calls)
    assert any(c.get('openPreparation',{}).get('state')=='ready' for c in calls)

def test_cancel_while_loading_never_opens_or_submits(monkeypatch):
    _,windows=exercise(monkeypatch,cancel=True)
    assert not windows


def test_failed_approved_anchor_get_recovers_in_same_document_without_refill_or_post():
    from playwright.sync_api import sync_playwright
    from application_agent.employer_verification import RecaptchaAccess,RECAPTCHA_HOSTS
    access=RecaptchaAccess(RECAPTCHA_HOSTS);access.approved=set(RECAPTCHA_HOSTS)
    requests=[];attempts=[]
    html=HTML.replace('ready:fn=>window.fixtureLoaded=fn','ready:fn=>fn()')
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='chrome',headless=True);context=browser.new_context()
        context.on('requestfailed',access.observe_failure)
        def route(r):
            requests.append((r.request.method,r.request.url.split('?')[0]))
            if '/recaptcha/' in r.request.url:
                attempts.append(1)
                if len(attempts)==1:r.abort('failed')
                else:r.fulfill(content_type='text/html',body='<div class="rc-anchor">Loaded fixture</div>')
            else:r.fulfill(content_type='text/html',body=html)
        context.route('**/*',route)
        page=context.new_page();page.goto(URL,wait_until='load')
        page.get_by_label('Email',exact=True).fill('fictional@example.test')
        page.get_by_label('CV',exact=True).set_input_files({'name':'chosen.pdf','mimeType':'application/pdf','buffer':b'fictional chosen CV'})
        page.get_by_label('Acknowledged').check()
        assert recaptcha_load_state(page,HOSTS)=='loading'
        assert len(access.resources)==1
        outcome=access.restore(page)
        assert outcome=={'attempted':1,'restarted':1,'unavailable':0}
        assert recaptcha_load_state(page,HOSTS)=='ready';intact(page)
        assert sum(url==URL for _,url in requests)==1 and all(method=='GET' for method,_ in requests)
        assert len(attempts)==2
        context.close();browser.close()
