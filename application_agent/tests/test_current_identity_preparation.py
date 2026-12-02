"""Current blockers reproduced on intercepted fictional employer forms only."""
from unittest.mock import patch
import pytest
from application_agent.browser import execute_application
from application_agent.reasoning import build_plan
from application_agent.form_choices import capture_application_choices
from application_agent.tests.test_browser import PAYLOAD,CV,dns
from application_agent.tests.test_combobox import dropdowns
from application_agent.tests.test_verification_handoff import CloseReturnHandoff,hidden_factory
from application_agent.tests.test_manual_submit import Actor

SPONSORSHIP='Will you now or in the future require employment sponsorship for the country in which you are applying?'

def fixture(location,change_label=False):
    html=dropdowns([{'label':'Country*','options':['United States +1','Nigeria +234']},{'label':SPONSORSHIP,'options':['Yes','No']}])
    html=html.replace('<div class="field" id="field0">','<fieldset class="phone-input"><legend>Phone*</legend><div class="field" id="field0">',1)
    html=html.replace('for="combo0"','for="country"').replace('id="combo0"','id="country"')
    html=html.replace('<div class="field" id="field1">','<label for="phone">Phone*<input type="tel" id="phone" name="phone" required></label></fieldset><div class="field" id="field1">',1)
    human='<label>Which of the following best describes you?<select name="manual" required><option value="">Choose</option><option value="done">I am a human</option><option value="agent">I am an AI agent</option></select></label>'
    html=html.replace('<script>',human+'<script>',1)
    if change_label:html=html.replace('</script>',"document.getElementById('phone').addEventListener('input',()=>document.querySelector('label[for=country]').textContent='Different country question');</script>")
    payload={**PAYLOAD,'job':{**PAYLOAD['job'],'location':location,'applyUrl':'https://job-boards.greenhouse.io/fixture/jobs/123'},'applicantProfile':{'country':'USA','phone':'+2348012345678','usaVisaRequired':False,'canadaVisaRequired':True}}
    posts=[];h=CloseReturnHandoff();person=Actor([])
    def initial_capture(frame,control,field,profile,timeout):
        return ([],False) if field.get('phoneCountry') else capture_application_choices(frame,control,field,profile,timeout)
    with patch('application_agent.browser.capture_application_choices',side_effect=initial_capture):
        result=execute_application(payload,CV,submit=True,planner=build_plan,research_fn=lambda _:{},resolver=dns,timeout=1000,before_submit=lambda:True,playwright_factory=lambda:hidden_factory(html,posts),verification_handler=h,manual_submit_handler=person)
    return result,posts,h

@pytest.mark.parametrize('location,sponsorship',[('United States - Remote','No'),('Canada - Remote','Yes')])
def test_delayed_phone_choices_and_role_sponsorship_reach_same_browser_identity_handoff(location,sponsorship):
    result,posts,h=fixture(location)
    assert result['status']=='applied' and len(posts)==1 and CV in posts[0],result
    assert result['report']['journey']['submit_click_attempts']==0
    assert h.events==['begin','opened','return_requested','resumed']
    assert not result['report']['unresolved']
    country=[a for a in result['report']['answers'] if a['question']=='Country*']
    assert len(country)==1 and country[0]['value']=='Nigeria +234' and country[0]['source']=='edit_profile'
    assert next(a for a in result['report']['answers'] if a['question']==SPONSORSHIP)['value']==sponsorship

def test_changed_country_label_is_not_answered_from_the_old_identity():
    result,posts,h=fixture('United States - Remote',True)
    assert result['status']=='needs_attention' and not posts,result
    assert 'phone-country question changed' in result['message']
    assert not h.events and result['report']['journey']['submit_click_attempts']==0
