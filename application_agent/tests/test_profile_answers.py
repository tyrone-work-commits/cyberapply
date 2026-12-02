import unittest
from application_agent.reasoning import build_plan
from application_agent.research import fetch_research

PROFILE={'fullName':'Account Complete Name','zipCode':'00100','location':'Abuja, Nigeria','address':'10 Example Street','city':'Abuja','country':'Nigeria','phone':'+2348012345678','expectedSalary':{'amount':2000,'currency':'USD','period':'month'}}
CV='Test Candidate\ntest@example.test\nLocation: Wrong CV City\n+447700900123\nExperience\nSOC Analyst | Jan 2023 - Dec 2024\nInvestigated SIEM alerts.'
def field(label,kind='text',**kw):return {'id':label,'label':label,'type':kind,'required':True,**kw}
def plan(fields,profile=PROFILE,**kw):return build_plan({'cv':{'text':CV},'applicantProfile':profile,**kw},fields,{'salary_evidence':[{'low':90000,'high':100000,'currency':'USD','period':'year'}]})

class ProfileAnswerTests(unittest.TestCase):
 def test_name_parts_use_edit_profile_full_name(self):
  expected={'Full name':'Account Complete Name','Name':'Account Complete Name','First name':'Account','Last name':'Name','Middle name':'Complete','Given name':'Account','Family name':'Name','Surname':'Name','Preferred First Name':'Account','Please enter your first name':'Account','Applicant full name':'Account Complete Name','First_name':'Account','LastName':'Name'}
  result=plan([field(label) for label in expected],PROFILE|{'employerQuestions':[{'question':'First name','answer':'Old full name','fieldType':'text','source':'user'}]})
  self.assertFalse(result['unresolved']);self.assertEqual({a['field_id']:a['value'] for a in result['answers']},expected)
 def test_missing_profile_name_never_uses_cv_name(self):
  result=plan([field('First name'),field('Last name')],{})
  self.assertFalse(result['answers']);self.assertTrue(all(q['profile_field'] in {'firstName','lastName'} for q in result['unresolved']))
 def test_middle_name_only_when_present_and_not_invented(self):
  self.assertEqual(plan([field('Middle name')],PROFILE|{'fullName':'Tyrone Osadebame Ekhator'})['answers'][0]['value'],'Osadebame')
  self.assertFalse(plan([field('Middle name',required=False)],PROFILE|{'fullName':'Tyrone Ekhator'})['answers'])
 def test_phone_country_uses_offered_country_not_phone_number(self):
  for profile,options,value in [(PROFILE,['United States +1','Nigeria +234'],'Nigeria +234'),(PROFILE|{'country':'USA','phone':'+12125550123'},['Canada +1','United States +1'],'United States +1'),(PROFILE|{'country':'','phone':'+2348012345678'},['United States +1','Nigeria +234'],'Nigeria +234')]:
   result=plan([field('Country','combobox',phoneCountry=True,options=options)],profile)
   self.assertEqual(result['answers'][0]['value'],value)
   self.assertNotEqual(result['answers'][0]['value'],profile['phone'])
 def test_city_parenthetical_uses_saved_city(self):
  self.assertEqual(plan([field('Location (City)')])['answers'][0]['value'],'Abuja')
 def test_country_aliases_choose_only_equivalent_offered_country(self):
  result=plan([field('Country','select',options=['United Kingdom','United States of America'])],PROFILE|{'country':'USA'})
  self.assertEqual(result['answers'][0]['value'],'United States of America')
  self.assertEqual(plan([field('Country','select',options=['Nigeria (+234)','United States (+1)'])])['answers'][0]['value'],'Nigeria (+234)')
 def test_residence_questions_answer_from_saved_country_and_city(self):
  labels={'Are you located in the United Kingdom or Ireland?':'No','Are you currently based in Nigeria?':'Yes','Do you live in Abuja?':'Yes','Are you located in Lagos?':'No'}
  for label,value in labels.items():
   with self.subTest(label=label):
    result=plan([field(label,'select',options=['Yes','No'])]);self.assertEqual(result['answers'][0]['value'],value);self.assertEqual(result['answers'][0]['source'],'edit_profile')
  uk=PROFILE|{'country':'UK','city':'London','location':'London, United Kingdom'}
  self.assertEqual(plan([field('Are you located in the United Kingdom or Ireland?','radio',options=['Yes','No'])],uk)['answers'][0]['value'],'Yes')
  self.assertEqual(plan([field('Are you located in UK/Ireland?')],uk)['answers'][0]['value'],'Yes')
 def test_residence_does_not_guess_missing_conflicting_conditional_or_narrower_regions(self):
  for profile,label in [({},'Are you based in the UK?'),(PROFILE|{'country':'UK'},'Are you based in Nigeria?'),(PROFILE,'Are you based within commuting distance of Abuja?'),(PROFILE|{'country':'UK','location':'UK','city':'London'},'Are you located in Scotland?')]:
   with self.subTest(label=label):self.assertFalse(plan([field(label)],profile)['answers'])
  self.assertFalse(plan([field('Are you located in the UK?')],{'city':'London'})['answers'])
  california=PROFILE|{'country':'USA','city':'Los Angeles','location':'Los Angeles, CA'}
  self.assertEqual(plan([field('Are you located in Canada?')],california)['answers'][0]['value'],'No')
  self.assertFalse(plan([field('Are you located in CA?')],california)['answers'])
 def test_either_country_residence_uses_or_for_each_saved_country(self):
  cases=[('UK','London','London, UK','Yes'),('Ireland','Dublin','Dublin, Ireland','Yes'),('USA','Dallas','Dallas, USA','No'),('Ghana','Accra','Accra, Ghana','No'),('England','London','England','Yes'),('','Belfast','Northern Ireland','Yes')]
  for country,city,location,expected in cases:
   for question in ['Are you located in the UK or Ireland?','Are you located in either the UK or Ireland?','Are you currently based in Ireland or the United Kingdom?']:
    with self.subTest(country=country,question=question):
     result=plan([field(question,'select',options=['Yes','No'])],PROFILE|{'country':country,'city':city,'location':location})
     self.assertEqual(result['answers'][0]['value'],expected)
     self.assertEqual(result['answers'][0]['source'],'edit_profile')
     self.assertIn('OR',result['answers'][0]['evidence'])
  for p in [{},{'city':'Dublin'},{'country':'Ireland','location':'Dallas, USA'}]:
   self.assertFalse(plan([field('Are you located in either the UK or Ireland?')],p)['answers'])
 def test_country_specific_work_authorization_uses_its_own_saved_choice(self):
  p=PROFILE|{'ukRightToWork':False,'usaRightToWork':True,'canadaRightToWork':False}
  labels={'Are you authorized to work in the United Kingdom?':'No','Are you authorized to work in the United States?':'Yes','Do you have the right to work in Canada?':'No'}
  for label,value in labels.items():
   result=plan([field(label,'select',options=['Yes','No'])],p);self.assertEqual(result['answers'][0]['value'],value)
  self.assertFalse(plan([field('Are you authorized to work in Ireland?')],p)['answers'])
 def test_linkedin_uses_chosen_cv_before_old_library_answer(self):
  cv=CV+'\nLinkedIn: www.linkedin.com/in/chosen-candidate\n'
  labels=['LinkedIn','LinkedIn URL','Please provide LinkedIn profile','Your LinkedIn profile link']
  for label in labels:
   result=build_plan({'cv':{'text':cv},'applicantProfile':PROFILE|{'employerQuestions':[{'question':label,'answer':'https://linkedin.com/in/old','fieldType':'text','source':'user'}]}},[field(label)])
   self.assertEqual(result['answers'][0]['value'],'https://www.linkedin.com/in/chosen-candidate');self.assertEqual(result['answers'][0]['source'],'cv')
  for text in [CV,CV+'\nhttps://linkedin.com.evil.example/in/wrong',CV+'\nhttps://linkedin.com/company/employer']:
   result=build_plan({'cv':{'text':text},'applicantProfile':{'employerQuestions':[{'question':'LinkedIn','answer':'https://linkedin.com/in/old','fieldType':'text','source':'user'}]}},[field('LinkedIn')]);self.assertFalse(result['answers']);self.assertIn('chosen CV',result['unresolved'][0]['reason'])
 def test_ireland_work_rights_and_visa_use_separate_saved_choices(self):
  p=PROFILE|{'irelandRightToWork':True,'irelandVisaRequired':False,'ukRightToWork':False}
  result=plan([field('Are you authorized to work in Ireland?','select',options=['Yes','No']),field('Do you require a work visa for Ireland?','select',options=['Yes','No'])],p)
  self.assertEqual([a['value'] for a in result['answers']],['Yes','No'])
  self.assertTrue(all(a['source']=='edit_profile' for a in result['answers']))
  result=plan([field('Are you authorized to work in Ireland?')],PROFILE|{'irelandVisaRequired':False})
  self.assertFalse(result['answers']);self.assertEqual(result['unresolved'][0]['profile_field'],'irelandRightToWork')
 def test_uk_or_ireland_authorization_uses_any_saved_yes_else_no(self):
  questions=['Are you authorized to work in the United Kingdom or Ireland for any employer?','Do you have the right to work in Ireland or the UK?']
  cases=[(False,False,'No'),(False,True,'Yes'),(True,False,'Yes'),(True,True,'Yes'),(True,None,'Yes'),(None,True,'Yes'),(False,None,'No'),(None,False,'No'),(None,None,'No')]
  for q in questions:
   for uk,ireland,expected in cases:
    with self.subTest(question=q,uk=uk,ireland=ireland):
     result=plan([field(q,'radio',options=['Yes','No'])],PROFILE|{'ukRightToWork':uk,'irelandRightToWork':ireland})
     self.assertEqual(result['answers'][0]['value'],expected)
     self.assertEqual(result['answers'][0]['source'],'edit_profile')
     self.assertFalse(result['unresolved'])
  self.assertEqual(plan([field(questions[0])],{})['answers'][0]['value'],'No')
 def test_ireland_does_not_establish_northern_ireland_or_conditional_work_rights(self):
  p=PROFILE|{'ukRightToWork':False,'irelandRightToWork':True,'irelandVisaRequired':False}
  for q in ['Are you authorized to work in Northern Ireland?','Are you authorized to work in the UK and Ireland?','Are you authorized to work in Ireland or the UK without sponsorship?','Do you need sponsorship in the UK or Ireland?']:
   with self.subTest(question=q):self.assertFalse(plan([field(q)],p)['answers'])
 def test_every_contact_field_uses_profile_instead_of_conflicting_cv(self):
  labels={'Zip code':'00100','Postal code':'00100','Location':'Abuja, Nigeria','Address':'10 Example Street','Street address':'10 Example Street','City':'Abuja','Country':'Nigeria','Phone number':'+2348012345678','Your current location':'Abuja, Nigeria','Where are you located?':'Abuja, Nigeria','Phone number (with country code)':'+2348012345678'}
  result=plan([field(label) for label in labels])
  self.assertFalse(result['unresolved'])
  for answer in result['answers']:
   self.assertEqual(answer['value'],labels[answer['field_id']]);self.assertEqual(answer['source'],'edit_profile')
 def test_missing_contact_does_not_fallback_to_cv_or_old_library_answer(self):
  result=plan([field('Location'),field('Phone number')],{'employerQuestions':[{'question':'Location','answer':'Old library place','fieldType':'text','source':'user'}]})
  self.assertFalse(result['answers']);self.assertEqual(len(result['unresolved']),2)
  self.assertTrue(all('Edit Profile' in x['reason'] for x in result['unresolved']))
 def test_salary_uses_saved_amount_not_research_or_old_library_answer(self):
  result=plan([field('Expected annual salary in USD','number')],PROFILE|{'employerQuestions':[{'question':'Expected annual salary in USD','answer':'999999','fieldType':'number','source':'user'}]})
  self.assertEqual(result['answers'][0]['value'],'24000');self.assertEqual(result['answers'][0]['source'],'edit_profile')
 def test_salary_converts_year_to_month_and_preserves_text_units(self):
  profile=PROFILE|{'expectedSalary':{'amount':50000,'currency':'USD','period':'year'}}
  self.assertEqual(plan([field('Monthly salary expectation in USD','number')],profile)['answers'][0]['value'],'4166.67')
  self.assertEqual(plan([field('Expected salary')])['answers'][0]['value'],'USD 2000 per month')
 def test_numeric_text_field_gets_numeric_saved_amount(self):
  self.assertEqual(plan([field('Expected annual salary USD',numeric=True)])['answers'][0]['value'],'24000')
 def test_missing_salary_never_uses_available_research(self):
  result=plan([field('Expected salary')],PROFILE|{'expectedSalary':None})
  self.assertFalse(result['answers']);self.assertIn('research and guesses are disabled',result['unresolved'][0]['reason'])
 def test_salary_does_not_invent_current_history_hours_or_exchange_rates(self):
  for label,kind in [('Current salary in USD per year','number'),('Present compensation in USD per year','text'),('Minimum salary USD per year','number'),('Expected annual salary in GBP','number'),('Expected annual salary in naira','text'),('Expected hourly salary USD','number'),('Expected salary','number'),('Annual salary $','number'),('Expected annual salary in Canadian dollars','text')]:
   with self.subTest(label=label):self.assertFalse(plan([field(label,kind)])['answers'])
 def test_select_country_matches_only_offered_option(self):
  self.assertEqual(plan([field('Country','select',options=['Nigeria','United Kingdom'])])['answers'][0]['value'],'Nigeria')
  self.assertFalse(plan([field('Country','select',options=['UK','US'])])['answers'])
 def test_unrelated_location_questions_do_not_use_home_address(self):
  self.assertFalse(plan([field('Previous employer address'),field('Country of citizenship'),field('Are you willing to relocate?')])['answers'])
 def test_research_does_not_visit_supplied_salary_sources(self):
  visited=[]
  result=fetch_research({'salaryEvidence':[{'source_url':'https://salary.example/report','excerpt':'A long salary observation that should not be fetched anymore.'}]},fetch=lambda url:visited.append(url))
  self.assertFalse(visited);self.assertFalse(result['salary_evidence'])

if __name__=='__main__':unittest.main()


def test_state_comes_from_current_profile_and_never_from_the_cv():
    from application_agent.profile_answers import saved_profile_answer,profile_field
    for question in ['State','Province','State / province']:
        assert profile_field(question)=='state'
        assert saved_profile_answer({'applicantProfile':{'state':'Texas'},'cv':{'text':'California'}},question,{'type':'text'})[0]=='Texas'
        assert saved_profile_answer({'cv':{'text':'Texas'}},question,{'type':'text'})[0] is None


def test_combined_city_state_and_zip_uses_only_complete_current_profile_parts():
    from application_agent.profile_answers import saved_profile_answer,profile_field
    for label in ['City, State & Zip Code*','City, State and postal code','City / Province / Postcode']:
        assert profile_field(label)=='cityStateZipCode'
        payload={'applicantProfile':{'city':'Example City','state':'Example State','zipCode':'00123'},'cv':{'text':'Different City, Different State 99999'}}
        assert saved_profile_answer(payload,label,{'type':'text'})[0]=='Example City, Example State 00123'
        payload['applicantProfile'].pop('state')
        assert saved_profile_answer(payload,label,{'type':'text'})[0] is None
    assert profile_field('Are you willing to move to a different city, state & zip code?') is None


def test_combined_address_plan_does_not_reuse_old_library_or_cv_address():
    q='City, State & Zip Code*'
    profile=PROFILE|{'city':'Current City','state':'Current State','zipCode':'00123','employerQuestions':[{'question':q,'answer':'Old City, Old State 99999','fieldType':'text','source':'user'}]}
    answer=plan([field(q)],profile)['answers'][0]
    assert answer['value']=='Current City, Current State 00123' and answer['source']=='edit_profile'


class JobCountrySponsorshipTests(unittest.TestCase):
 question='At this time, Example is unable to provide employment sponsorship. Will you now, or in the future, require Example to provide employment sponsorship for the country in which you are applying? (for example, H-1B, or other employment-based visas)*'
 def test_generic_sponsorship_uses_explicit_role_country_and_its_saved_visa_choice(self):
  profile=PROFILE|{'country':'USA','usaVisaRequired':False,'canadaVisaRequired':True,'ukVisaRequired':True,'irelandVisaRequired':False}
  for location,value in [('United States - Remote','No'),('Canada - Remote','Yes'),('Remote US','No'),('UK (Hybrid)','Yes'),('Ireland','No')]:
   result=plan([field(self.question,'combobox',options=['Yes','No'])],profile|{'employerQuestions':[{'question':self.question,'answer':'Yes' if value=='No' else 'No','fieldType':'combobox','source':'user'}]},job={'location':location})
   self.assertEqual(result['answers'][0]['value'],value);self.assertEqual(result['answers'][0]['source'],'edit_profile')
   self.assertFalse(result['unresolved']);self.assertIn('explicit vacancy location',result['answers'][0]['evidence'])
 def test_missing_multi_country_and_conditional_scope_never_uses_applicant_residence(self):
  for location in ['', 'Remote', 'US or Canada', 'United States / Canada', 'UK, Germany', 'Dallas, TX', 'Anywhere in the world', 'Canada - Remote (US applicants only)']:
   result=plan([field(self.question,'select',options=['Yes','No'])],PROFILE|{'usaVisaRequired':False},job={'location':location})
   self.assertFalse(result['answers']);self.assertTrue(result['unresolved'])
  self.assertFalse(plan([field(self.question)],PROFILE,job={'location':'Canada'})['answers'])
 def test_right_to_work_and_negated_wording_are_not_sponsorship_inferences(self):
  for q in ['Are you authorized to work in the country in which you are applying?', 'Will you not require sponsorship for the country in which you are applying?', 'I acknowledge that I require sponsorship for the country in which you are applying.']:
   self.assertFalse(plan([field(q,'select',options=['Yes','No'])],PROFILE|{'usaVisaRequired':False},job={'location':'USA'})['answers'])
