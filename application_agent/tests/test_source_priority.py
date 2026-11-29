"""Designated current sources outrank old cross-application answer memory."""
from copy import deepcopy
from application_agent.reasoning import build_plan

CV='Fictional Candidate\ncurrent@example.test\nGitHub: https://github.com/current-fixture\nLinkedIn: https://linkedin.com/in/current-fixture\nPortfolio: https://current.example.test\nEXPERIENCE\nSOC Analyst\nInvestigated Splunk alerts.'
PROFILE={'fullName':'Current Profile Name','city':'Dallas','state':'Texas','zipCode':'75001','country':'USA','address':'Fictional address','location':'Dallas, USA','phone':'+12025550123','usaRightToWork':False,'expectedSalary':{'amount':2000,'currency':'USD','period':'month'}}

def field(label,kind='text',options=None):
    return {'id':label,'label':label,'type':kind,'required':True,**({'options':options} if options else {})}

def payload(fields,old_values):
    p={'cv':{'text':CV},'job':{'id':'fixture','title':'SOC Analyst','description':'Investigate alerts'},'applicantProfile':deepcopy(PROFILE)}
    p['applicantProfile']['employerQuestions']=[{'question':f['label'],'fieldType':f['type'],'source':'user','answer':old,'updatedAt':'2026-11-01','reusePolicy':'exact_question'} for f,old in zip(fields,old_values)]
    return p

def test_current_profile_and_selected_cv_win_over_library_answers():
    fields=[field('Location (City)'),field('State'),field('Address'),field('ZIP code'),field('Country'),field('Phone'),field('Expected annual salary USD','number'),field('Are you authorized to work in the USA?','select',['Yes','No']),field('LinkedIn profile'),field('Email'),field('GitHub'),field('Portfolio website')]
    p=payload(fields,['Old city','Old state','Old address','Old ZIP','Canada','+442012345678','99999','Yes','https://linkedin.com/in/old-fixture','old@example.test','https://github.com/old-fixture','https://old.example.test'])
    before=deepcopy(p);result=build_plan(p,fields)
    answers={row['field_id']:row for row in result['answers']}
    expected=['Dallas','Texas','Fictional address','75001','USA','+12025550123','24000','No','https://linkedin.com/in/current-fixture','current@example.test','https://github.com/current-fixture','https://current.example.test']
    assert not result['unresolved'],result
    assert [answers[f['id']]['value'] for f in fields]==expected
    assert all(answers[f['id']]['source']=='edit_profile' for f in fields[:8])
    assert all(answers[f['id']]['source']=='cv' for f in fields[8:])
    assert p==before

def test_missing_designated_facts_do_not_fall_back_to_older_library_values():
    fields=[field('City'),field('Expected annual salary USD','number'),field('Are you authorized to work in the USA?','select',['Yes','No']),field('LinkedIn profile')]
    p=payload(fields,['Old city','99999','Yes','https://linkedin.com/in/old-fixture']);p['applicantProfile']={'employerQuestions':p['applicantProfile']['employerQuestions']};p['cv']['text']='Fictional Candidate\nNo professional links provided.'
    result=build_plan(p,fields)
    assert not result['answers'] and len(result['unresolved'])==len(fields)

def test_exact_current_application_approval_and_ordinary_library_reuse_remain():
    fields=[field('City'),field('Preferred shift?','select',['Day','Night'])]
    p=payload(fields,['Old city','Night']);p['confirmedAnswers']=[{'question':'City','value':'Explicit current correction'}]
    result=build_plan(p,fields);answers={a['field_id']:a for a in result['answers']}
    assert answers['City']['value']=='Explicit current correction' and answers['City']['source']=='user_confirmed'
    assert answers['Preferred shift?']['value']=='Night' and answers['Preferred shift?']['source']=='saved_profile'

def test_source_priority_does_not_bypass_human_verification_or_consent():
    fields=[field('Which of the following best describes you?','select',['I am a human.','I am an AI, bot, or automated program.']),field('I agree to processing','checkbox')]
    p=payload(fields,['I am a human.','Yes']);p['confirmedAnswers']=[{'question':fields[0]['label'],'value':'I am a human.'}]
    result=build_plan(p,fields)
    assert not result['answers'] and len(result['unresolved'])==2
