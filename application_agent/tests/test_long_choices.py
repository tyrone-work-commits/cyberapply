"""Long labels remain exact; every employer interaction is an isolated fixture."""
from unittest.mock import Mock,patch
import pytest
from application_agent.choice_catalog import choice_catalog
from application_agent.form_choices import capture_application_choices
from application_agent.runner import deliver_questions
from application_agent.reasoning import build_plan
from application_agent.tests.test_browser import PAYLOAD,run
from application_agent.tests.test_combobox import dropdowns

PREFIX='A documented employer option with shared details. '*50
OPTIONS=[PREFIX+'First destination',PREFIX+'Second destination']

def test_capture_does_not_merge_options_with_the_same_first_200_characters():
    result,truncated=capture_application_choices(Mock(),Mock(),{'label':'Preferred team?','options':OPTIONS},{})
    assert result==OPTIONS and result[0]!=result[1] and not truncated

def test_catalog_omits_oversized_labels_whole_and_flags_every_bound():
    options,truncated=choice_catalog(['a'*4001,'Complete offered label'])
    assert options==['Complete offered label'] and truncated
    options,truncated=choice_catalog(['🙂'*2001,'Still whole'])
    assert options==['Still whole'] and truncated
    values=[str(i)+'x'*3900 for i in range(10)]
    options,truncated=choice_catalog(values)
    assert truncated and options and all(v in values for v in options)

def test_delivery_retains_long_options_and_selected_answer_instead_of_prefixes():
    report={'questions':[{'question':'Preferred team?','field_type':'combobox','options':OPTIONS}],
            'answers':[{'question':'Preferred team?','value':OPTIONS[1],'source':'cv','evidence':'Fictional saved fixture'}]}
    captured=[]
    def send(_site,_token,path,data,**kwargs):
        captured.extend(data['questions']);assert path=='/api/application-agent/questions'
        return {'saved':1}
    with patch('application_agent.runner.call_site',side_effect=send):
        deliver_questions('https://site.example','test',{'requestId':'fixture','claimId':'fixture'},report)
    assert captured[0]['options']==OPTIONS and captured[0]['value']==OPTIONS[1]

def test_linked_dropdown_selects_the_exact_long_confirmed_option():
    q='Preferred team?'
    result,posts=run(dropdowns([{'label':q,'options':OPTIONS}]),payload={**PAYLOAD,'confirmedAnswers':[{'question':q,'value':OPTIONS[1]}]},planner=build_plan)
    assert result['status']=='applied' and len(posts)==1,result
    question=next(row for row in result['report']['questions'] if row['question']==q)
    assert question['options']==OPTIONS and not question['optionsTruncated']
    assert next(row['selected_option'] for row in result['report']['answers'] if row['question']==q)==OPTIONS[1]

@pytest.mark.parametrize('oversized',['x'*4001,'🙂'*2001],ids=['ascii','unicode'])
def test_oversized_linked_dropdown_pauses_instead_of_selecting_a_shortened_label(oversized):
    q='Preferred team?'
    result,posts=run(dropdowns([{'label':q,'options':[oversized]}]),payload={**PAYLOAD,'confirmedAnswers':[{'question':q,'value':oversized}]},planner=build_plan)
    assert result['status']=='needs_attention' and not posts,result
    question=next(row for row in result['report']['questions'] if row['question']==q)
    assert question['options']==[] and question['optionsTruncated']
