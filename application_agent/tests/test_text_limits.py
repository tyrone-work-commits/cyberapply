"""Employer text constraints must not turn saved answers into repair loops."""
import pytest
from application_agent.reasoning import build_plan
from application_agent.tests.test_browser import FORM, PAYLOAD, run
from application_agent.text_fields import prepare_text,units

QUESTION='Tell us about a time you improved a system. How did you measure it?'
EVIDENCE='Built security monitoring tools and tested alert quality using documented test cases.'

def test_generated_prose_fits_the_employer_255_character_input_and_can_continue():
    html=FORM.replace('{extra}',f'<label>{QUESTION}<input name="story" maxlength="255"></label>')
    payload={**PAYLOAD,'job':{**PAYLOAD['job'],'title':'Security engineer'},'cv':{**PAYLOAD['cv'],'text':PAYLOAD['cv']['text']+'\n'+EVIDENCE+'\nDeveloped service tests to compare behavior before and after a release.'}}
    result,posts=run(html,payload=payload,planner=build_plan)
    assert result['status']=='applied',result
    assert len(posts)==1
    answer=next(row for row in result['report']['answers'] if row['question']==QUESTION)
    assert 0<len(answer['value'])<=255 and answer['value'].endswith('.')
    assert 'repair' not in result['message'].lower()

@pytest.mark.parametrize('tag',['input','textarea'])
def test_an_overlong_confirmed_answer_is_preserved_and_the_question_is_shown(tag):
    control=f'<input name="story" maxlength="10">' if tag=='input' else '<textarea name="story" maxlength="10"></textarea>'
    html=FORM.replace('{extra}',f'<label>{QUESTION}{control}</label>')
    original='This exact answer must not be silently shortened.'
    result,posts=run(html,payload={**PAYLOAD,'confirmedAnswers':[{'question':QUESTION,'value':original}]},planner=build_plan)
    assert result['status']=='needs_attention' and not posts,result
    question=next(row for row in result['report']['unresolved'] if row['question']==QUESTION)
    assert '10' in question['reason'] and question['suggested_value']==original
    assert not result['report']['recovery']['events']

def test_limit_uses_browser_utf16_units_and_never_clips_confirmed_unicode():
    answer={'value':'a😀b','source':'user_confirmed'}
    assert units(answer['value'])==4
    assert prepare_text({'type':'text','maxLength':3},answer)[0] is None
    assert prepare_text({'type':'text','maxLength':4},answer)==('a😀b','')
    assert prepare_text({'type':'text','maxLength':0},answer)[0] is None

def test_newlines_match_the_actual_control_without_changing_words():
    answer={'value':'First line.\r\nSecond line.','source':'user_confirmed'}
    assert prepare_text({'type':'text','maxLength':255},answer)==('First line. Second line.','')
    assert prepare_text({'type':'textarea','maxLength':255},answer)==('First line.\nSecond line.','')

def test_a_generated_sentence_that_cannot_fit_requires_an_edit_instead_of_a_fragment():
    answer={'value':'This sentence cannot fit.','source':'cv_and_job','automatic':True}
    assert prepare_text({'type':'text','maxLength':5},answer)[0] is None

def test_permanent_text_widget_failure_identifies_the_question_and_preserves_the_answer():
    html=FORM.replace('{extra}',f'<label>{QUESTION}<input name="story" oninput="this.value=\'\'"></label>')
    original='A confirmed answer.'
    result,posts=run(html,payload={**PAYLOAD,'confirmedAnswers':[{'question':QUESTION,'value':original}]},planner=build_plan)
    assert result['status']=='needs_attention' and not posts
    issue=next(row for row in result['report']['unresolved'] if row['question']==QUESTION)
    assert issue['source']=='agent_recovery' and issue['suggested_value']==original
    assert 'technical' in issue['reason']
