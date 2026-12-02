import {test} from 'node:test';import assert from 'node:assert/strict';
import {compileLibrary} from './support/compile-library.mjs';
const dir='.sites-runtime/profile-sync-tests';await compileLibrary(dir,['application-profile-sync','application-agent-state']);
const {applicationProfile,activateCv}=await import('../'+dir+'/cyber-domain.mjs'),{preparedProfileKey}=await import('../'+dir+'/prepared-profile.mjs'),{applicationSyncInfo,synchronizeApplicationProfile,acknowledgeApplicationSync,automaticallySynchronizeApplications}=await import('../'+dir+'/application-profile-sync.mjs'),{assertApplicationProfileCurrent}=await import('../'+dir+'/application-agent-state.mjs');
const now=new Date().toISOString(),row={id:'q',question:'Preferred shift?',fieldType:'select',source:'user',answer:'Day',status:'answered',options:['Day','Night'],updatedAt:now};
function fixture(){const state={accountProfile:{fullName:'Fictional Person',city:'Old',employerQuestions:[structuredClone(row)]}},app={id:'one',agentVersion:2,status:'processing',claim:{id:'claim',expiresAt:now},verificationHandoff:{id:'h',claimId:'claim',profileSyncVersion:1,persistent:true,state:'waiting',kind:'question',phase:'before_submit',questions:['Which of the following best describes you?'],challengeHosts:[],approvedHosts:[]},confirmedAnswers:[{question:row.question,value:'Day'},{question:'I agree to store my data',value:'true'}],cv:{fileId:'cv'},cvSha256:'original'};app.applicantProfile=applicationProfile(state);return {state,app};}
test('capture timestamps, order and non-user inferred answer updates do not make a prepared form stale',()=>{const {state,app}=fixture();state.accountProfile.employerQuestions[0].updatedAt='later';state.accountProfile.employerQuestions[0].optionsCheckedAt='later';state.accountProfile.employerQuestions.unshift({...row,id:'derived',source:'edit_profile',answer:'inferred'});assert.equal(preparedProfileKey(app.applicantProfile),preparedProfileKey(applicationProfile(state)));assert.doesNotThrow(()=>assertApplicationProfileCurrent(state,app));});
test('actual profile/library changes need exact-claim native acknowledgement, never a restart',()=>{const {state,app}=fixture(),before=structuredClone(app);state.accountProfile.city='New';state.accountProfile.employerQuestions[0].answer='Night';assert.equal(applicationSyncInfo(state,app).outOfSync,true);assert.throws(()=>assertApplicationProfileCurrent(state,app),/not in sync/);const sync=synchronizeApplicationProfile(state,app);assert.equal(sync.state,'pending');assert.equal(app.status,before.status);assert.deepEqual(app.claim,before.claim);assert.deepEqual(app.cv,before.cv);assert.equal(app.verificationHandoff.id,'h');assert.deepEqual(app.confirmedAnswers,[before.confirmedAnswers[1]]);assert.throws(()=>assertApplicationProfileCurrent(state,app),/not in sync/);assert.throws(()=>acknowledgeApplicationSync(app,sync.id,'other'));acknowledgeApplicationSync(app,sync.id,'claim');assert.doesNotThrow(()=>assertApplicationProfileCurrent(state,app));});
test('metadata-only sync works with older in-memory worker; real answer changes do not fake an acknowledgement',()=>{const {state,app}=fixture();delete app.verificationHandoff.profileSyncVersion;state.accountProfile.employerQuestions[0].optionsCheckedAt='new';assert.equal(synchronizeApplicationProfile(state,app).state,'applied');state.accountProfile.city='New';assert.equal(applicationSyncInfo(state,app).canSync,false);assert.throws(()=>synchronizeApplicationProfile(state,app),/older browser runner/);assert.equal(app.applicantProfile.city,'Old');});
test('failure stays blocked and can request another in-place revision',()=>{const {state,app}=fixture();state.accountProfile.city='New';let sync=synchronizeApplicationProfile(state,app);acknowledgeApplicationSync(app,sync.id,'claim','form_needs_answers');assert.throws(()=>assertApplicationProfileCurrent(state,app));const retry=synchronizeApplicationProfile(state,app);assert.equal(retry.state,'pending');assert.notEqual(retry.id,sync.id);});
test('possible delivery, confirmed results, final-submit handoffs and non-paused forms cannot be synchronized',()=>{for(const change of [{status:'uncertain'},{status:'applied'},{result:{receipt:'thanks'}},{manualSubmission:{state:'ready'}},{report:{journey:{possible_delivery:true}}},{report:{journey:{continue_click_attempts:1}}},{verificationHandoff:undefined}]){const {state,app}=fixture();Object.assign(app,change);assert.throws(()=>synchronizeApplicationProfile(state,app));}});

test('saved profile edits automatically queue one same-browser revision and leave the claim and original CV intact',()=>{
 const {state,app}=fixture();state.applications=[app];const before=structuredClone(app);state.accountProfile.city='New City';
 assert.equal(automaticallySynchronizeApplications(state),1);assert.equal(app.profileSync.state,'pending');
 assert.equal(app.applicantProfile.city,'New City');assert.deepEqual(app.cv,before.cv);assert.deepEqual(app.claim,before.claim);assert.equal(app.verificationHandoff.id,before.verificationHandoff.id);assert.equal(app.status,'processing');
 const id=app.profileSync.id;assert.equal(automaticallySynchronizeApplications(state),0);assert.equal(app.profileSync.id,id);
 acknowledgeApplicationSync(app,id,'claim');assert.doesNotThrow(()=>assertApplicationProfileCurrent(state,app));
});

test('a newer library edit supersedes an in-flight revision; stale acknowledgements cannot win',()=>{
 const {state,app}=fixture();state.applications=[app];state.accountProfile.employerQuestions[0].answer='Night';
 automaticallySynchronizeApplications(state);const first=app.profileSync.id;
 state.accountProfile.employerQuestions[0].answer='Day';state.accountProfile.employerQuestions[0].updatedAt='later';
 assert.equal(automaticallySynchronizeApplications(state),1);assert.notEqual(app.profileSync.id,first);
 assert.throws(()=>acknowledgeApplicationSync(app,first,'claim'));assert.equal(app.applicantProfile.employerQuestions[0].answer,'Day');
});

test('automatic sync defers active filling/older browsers and starts on the next safe pause',()=>{
 const {state,app}=fixture();state.applications=[app];state.accountProfile.city='New';const handoff=app.verificationHandoff;delete app.verificationHandoff;
 assert.equal(automaticallySynchronizeApplications(state),0);assert.equal(app.applicantProfile.city,'Old');
 app.verificationHandoff={...handoff,profileSyncVersion:undefined};assert.equal(automaticallySynchronizeApplications(state),0);
 app.verificationHandoff.profileSyncVersion=1;assert.equal(automaticallySynchronizeApplications(state),1);
});

test('failed revisions do not retry on unrelated writes; a genuine new edit may synchronize again',()=>{
 const {state,app}=fixture();state.applications=[app];state.accountProfile.city='New';automaticallySynchronizeApplications(state);
 acknowledgeApplicationSync(app,app.profileSync.id,'claim','form_needs_answers');assert.equal(automaticallySynchronizeApplications(state),0);assert.equal(app.profileSync.state,'failed');
 state.accountProfile.city='Corrected';assert.equal(automaticallySynchronizeApplications(state),1);
});

test('automatic sync never touches delivered, final-submit, foreign-version or archived applications',()=>{
 for(const change of [{status:'uncertain'},{status:'applied'},{status:'failed'},{result:{receipt:'proof'}},{manualSubmission:{state:'ready'}},{report:{journey:{possible_delivery:true}}},{report:{journey:{submit_click_attempts:1}}},{agentVersion:undefined}]){
  const {state,app}=fixture();Object.assign(app,change);state.applications=[app];state.accountProfile.city='New';const before=structuredClone(app);
  assert.equal(automaticallySynchronizeApplications(state),0);assert.deepEqual(app,before);
 }
});

test('paused/queued requests update only prepared facts, and older confirmed contact answers cannot override a saved change',()=>{
 for(const status of ['queued','needs_attention','needs_action']){const {state,app}=fixture();app.status=status;delete app.verificationHandoff;state.applications=[app];state.accountProfile.city='New';app.confirmedAnswers.push({question:'City',value:'Old'});
  assert.equal(automaticallySynchronizeApplications(state),1);assert.equal(app.profileSync.state,'applied');assert.equal(app.status,status);assert.ok(!app.confirmedAnswers.some(a=>a.question==='City'));assert.ok(app.confirmedAnswers.some(a=>a.question==='I agree to store my data'));
 }
});

test('selecting a different CV leaves an existing agent application and its approved answers unchanged',()=>{
 const {state,app}=fixture();app.status='needs_attention';state.applications=[app];state.profile={fullName:'Old',email:'old@example.test',resumeText:'Original CV',skills:[],preferredRoles:[]};state.attachments=[];state.drafts=[];
 const before=structuredClone(app),file={id:'new-cv',name:'new.txt',type:'text/plain',size:50,createdAt:now,textExtracted:true};state.attachments.push(file);
 activateCv(state,file,{text:'Different fictional CV\nSecurity analyst with documented alert review.',format:'TXT',warnings:[]});
 assert.equal(state.selectedCvId,'new-cv');assert.deepEqual(app,before);assert.equal(automaticallySynchronizeApplications(state),0);
});

test('cleared/deleted reusable library answers and changed phone country cannot linger as stale confirmed overrides',()=>{
 for(const removed of [true,false]){const {state,app}=fixture();state.applications=[app];
  app.applicantProfile.phone='+10000000000';state.accountProfile.phone='+234000000000';app.report={questions:[{question:'Country',field_type:'combobox',phoneCountry:true}]};app.confirmedAnswers.push({question:'Country',value:'Old calling country'});
  if(removed)state.accountProfile.employerQuestions=[];else state.accountProfile.employerQuestions[0].answer='';
  assert.equal(automaticallySynchronizeApplications(state),1);
  assert.deepEqual(app.confirmedAnswers,[{question:'I agree to store my data',value:'true'}]);
 }
});
