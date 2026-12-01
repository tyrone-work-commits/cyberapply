import {test} from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
await mkdir('.sites-runtime/new-agent-tests',{recursive:true});
for(const name of ['prepared-profile','verification-question','verification-handoff','employer-location-choices','application-form-questions','application-question-choices','employer-questions','features','candidate-facts','cover-letter','cyber-domain','manual-submission','application-agent-state']){
 const code=ts.transpileModule(await readFile(`lib/${name}.ts`,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText.replace(/from '\.\/([^']+)'/g,"from './$1.mjs'");
 await writeFile(`.sites-runtime/new-agent-tests/${name}.mjs`,code);
}
const {emptyState,reduceAction,retireLocalAgent,actionSchema}=await import('../.sites-runtime/new-agent-tests/cyber-domain.mjs');
const {claimApplication,activeClaim,completeApplication,assertApplicationProfileCurrent,renewApplicationClaim,resultDeliverySeen}=await import('../.sites-runtime/new-agent-tests/application-agent-state.mjs');
const at='2026-10-28T11:00:00.000Z';
function fixture(){const s=emptyState();s.attachments=[{id:'cv',key:'owners/test/cv',name:'cv.txt',type:'text/plain',size:100,createdAt:at,textExtracted:true}];s.selectedCvId='cv';s.profile.resumeText='Test Candidate\ncandidate@example.test\nSOC Analyst 2023 - 2025\nInvestigated security alerts.';s.newApplicationAgent={enabled:true,tokenHash:'hash',issuedAt:at,expiresAt:'2026-11-28T11:00:00.000Z'};s.jobs=[{id:'job',title:'SOC Analyst',company:'Test',location:'Nigeria',workMode:'Remote',url:'https://employer.example/jobs/1',description:'Review security alerts and investigate incidents.',skills:[],sample:false,saved:false,disposition:'open',createdAt:at}];return s;}
const apply=s=>reduceAction(s,{type:'decide_job',jobId:'job',decision:'apply'},'interface',at).state;

test('active claim renewals are bounded metadata and cannot revive expired or foreign runs',()=>{
 const s=apply(fixture()),item=claimApplication(s,at),original=structuredClone(item);
 assert.equal(renewApplicationClaim(s,item.id,item.claim.id,'2026-10-28T11:01:00Z'),false);assert.deepEqual(item,original);
 assert.equal(renewApplicationClaim(s,item.id,item.claim.id,'2026-10-28T11:11:00Z'),true);
 assert.equal(item.claim.expiresAt,'2026-10-28T11:26:00.000Z');assert.equal(item.status,'processing');assert.deepEqual(item.cv,original.cv);
 assert.throws(()=>renewApplicationClaim(s,item.id,'foreign','2026-10-28T11:12:00Z'),/unavailable/);
 assert.throws(()=>renewApplicationClaim(s,item.id,item.claim.id,'2026-10-28T11:27:00Z'),/unavailable/);
 item.status='uncertain';assert.throws(()=>renewApplicationClaim(s,item.id,item.claim.id,'2026-10-28T11:12:00Z'),/unavailable/);
});

test('metadata delivery acknowledgments require the exact claim, identifier and report hash',()=>{
 const s=apply(fixture()),item=claimApplication(s,at);item.claim.resultDelivery={id:'delivery',hash:'saved-hash'};
 assert.equal(resultDeliverySeen(item,item.claim.id,'delivery','saved-hash'),true);
 assert.throws(()=>resultDeliverySeen(item,item.claim.id,'delivery','changed-hash'),/different contents/);
 assert.equal(resultDeliverySeen(item,'foreign','delivery','saved-hash'),false);assert.equal(resultDeliverySeen(undefined,item.claim.id,'delivery','saved-hash'),false);
});
test('only an enabled new agent and selected CV queue a new swipe; old token never queues',()=>{let s=apply(fixture());assert.equal(s.applications[0].status,'queued');assert.equal(s.applications[0].agentVersion,2);assert.equal(retireLocalAgent(s).applications[0].status,'queued');const old=fixture();delete old.newApplicationAgent;old.agentPairing={tokenHash:'old',expiresAt:'2030-01-01',issuedAt:at};assert.equal(apply(old).applications[0].status,'needs_action');const noCV=fixture();delete noCV.selectedCvId;assert.equal(apply(noCV).applications[0].reason,'cv_required');});
test('claims are single-use and Applied requires explicit confirmation evidence',()=>{const s=apply(fixture()),item=claimApplication(s,at);assert.equal(item.status,'processing');assert.equal(claimApplication(s,at),null);const input={requestId:item.id,claimId:item.claim.id,status:'applied',message:'Received'};assert.throws(()=>completeApplication(s,input,at),/confirmation/);completeApplication(s,{...input,receipt:'Application received',evidence:{url:'https://employer.example/thanks',text:'Thank you for applying'}},at);assert.equal(s.applications[0].status,'applied');assert.throws(()=>completeApplication(s,input,at),/unavailable/);});
test('expired in-flight claim becomes uncertain and cannot silently retry',()=>{let s=apply(fixture());claimApplication(s,at);assert.equal(claimApplication(s,'2026-10-28T11:16:00.000Z'),null);assert.equal(s.applications[0].status,'uncertain');assert.throws(()=>reduceAction(s,{type:'queue_application_agent',applicationId:s.applications[0].id},'interface',at),/known outcome/);});

test('delayed preparation reports reconcile the original expired claim without granting new actions',()=>{
 for(const sweep of [false,true]){
  const s=apply(fixture()),item=claimApplication(s,at),claimId=item.claim.id,cv=structuredClone(item.cv),later='2026-10-28T11:16:00.000Z';
  if(sweep)claimApplication(s,later);
  assert.throws(()=>activeClaim(s,item.id,claimId,later),/unavailable/);
  completeApplication(s,{requestId:item.id,claimId,status:'needs_attention',message:'Form needs an answer; no submission was attempted.',report:{journey:{version:1,possible_delivery:false,continue_click_attempts:0,submit_click_attempts:0},questions:[{question:'Preferred shift?',field_type:'select',options:['Day','Night']}]}},later);
  assert.equal(item.status,'needs_attention');assert.equal(item.claim.id,claimId);assert.deepEqual(item.cv,cv);assert.equal(item.report.questions[0].options[1],'Night');
  assert.equal(s.applications.length,1);assert.equal(claimApplication(s,later),null);
 }
});

test('delayed result cannot revive a foreign claim, cancelled form, terminal result or deleted request',()=>{
 const later='2026-10-28T11:16:00.000Z';
 for(const mode of ['foreign','cancelled','failed','deleted']){
  const s=apply(fixture()),item=claimApplication(s,at),claimId=item.claim.id;claimApplication(s,later);
  if(mode==='foreign')item.claim.id='replacement';
  if(mode==='cancelled')item.manualSubmission={state:'cancelled'};
  if(mode==='failed')item.status='failed';
  if(mode==='deleted')s.applications=[];
  assert.throws(()=>completeApplication(s,{requestId:item.id,claimId,status:'needs_attention',message:'Late'},later),/unavailable/);
 }
});

test('expired claim still requires an employer receipt for Applied and never clears known delivery',()=>{
 const s=apply(fixture()),item=claimApplication(s,at),claimId=item.claim.id,later='2026-10-28T11:16:00.000Z';claimApplication(s,later);
 assert.throws(()=>completeApplication(s,{requestId:item.id,claimId,status:'applied',message:'No receipt'},later),/confirmation/);
 item.report={journey:{version:1,possible_delivery:true,submit_click_attempts:1}};
 assert.throws(()=>completeApplication(s,{requestId:item.id,claimId,status:'needs_attention',message:'Unsent'},later),/duplicate protection/);
 completeApplication(s,{requestId:item.id,claimId,status:'applied',message:'Employer confirmed',receipt:'Thank you for applying',evidence:{url:'https://employer.example/thanks',text:'Thank you for applying'}},later);
 assert.equal(item.status,'applied');assert.throws(()=>completeApplication(s,{requestId:item.id,claimId,status:'failed',message:'Late replacement'},later),/unavailable/);
});
test('CV edits invalidate queued authorization while preserving original snapshot',()=>{const s=apply(fixture()),cv=s.applications[0].cv;const changed=reduceAction(s,{type:'edit_draft',draftId:s.drafts[0].id,text:'Updated cover letter for this exact job and my CV.',expectedVersion:1},'interface',at).state;assert.equal(changed.applications[0].status,'needs_action');assert.equal(changed.applications[0].agentAuthorizedAt,undefined);assert.deepEqual(changed.applications[0].cv,cv);assert.throws(()=>reduceAction(changed,{type:'queue_application_agent',applicationId:changed.applications[0].id},'interface',at),/Update/);});
test('deleted selected file prevents claim access and does not report Applied',()=>{const s=apply(fixture()),item=claimApplication(s,at);s.attachments=[];assert.throws(()=>activeClaim(s,item.id,item.claim.id,at),/unavailable/);});

test('claim snapshots current Edit Profile and stale profile blocks authorization without losing results',()=>{const s=apply(fixture());s.accountProfile={fullName:'Profile Person',headline:'',targetRole:'SOC Analyst',completedAt:at,location:'Abuja',zipCode:'00100',phone:'+2348012345678',expectedSalary:{amount:2000,currency:'USD',period:'month'}};const request=claimApplication(s,at);assert.equal(request.applicantProfile.fullName,'Profile Person');s.accountProfile.fullName='Changed Name';assert.throws(()=>assertApplicationProfileCurrent(s,request),/not in sync/);s.accountProfile.fullName='Profile Person';assert.equal(request.applicantProfile.location,'Abuja');assert.equal(request.applicantProfile.expectedSalary.amount,2000);assertApplicationProfileCurrent(s,request);s.accountProfile.expectedSalary.amount=3000;assert.equal(request.applicantProfile.expectedSalary.amount,2000);assert.throws(()=>assertApplicationProfileCurrent(s,request),/not in sync/);completeApplication(s,{requestId:request.id,claimId:request.claim.id,status:'needs_attention',message:'Profile changed; no submission'},at);assert.equal(request.status,'needs_attention');});

test('right-to-work and visa answers are separate nullable profile facts and claim edits revoke authorization',()=>{let s=fixture();s=reduceAction(s,{type:'complete_onboarding',fullName:'QA',headline:'',targetRole:'SOC Analyst',ukVisaRequired:true,ukRightToWork:false,usaVisaRequired:false,usaRightToWork:true,canadaRightToWork:null},'interface',at).state;s=apply(s);const request=claimApplication(s,at);assert.equal(request.applicantProfile.ukVisaRequired,true);assert.equal(request.applicantProfile.ukRightToWork,false);assert.equal(request.applicantProfile.canadaRightToWork,null);s.accountProfile.ukRightToWork=true;assert.throws(()=>assertApplicationProfileCurrent(s,request),/not in sync/);});

test('Ireland choices persist independently, default to unknown, and revoke stale claim authorization',()=>{
 let s=fixture();let request=claimApplication(apply(s),at);
 assert.equal(request.applicantProfile.irelandVisaRequired,null);assert.equal(request.applicantProfile.irelandRightToWork,null);
 s=reduceAction(s,{type:'complete_onboarding',fullName:'QA',headline:'',targetRole:'SOC Analyst',ukRightToWork:false,irelandVisaRequired:false,irelandRightToWork:true},'interface',at).state;
 assert.equal(s.accountProfile.irelandVisaRequired,false);assert.equal(s.accountProfile.irelandRightToWork,true);assert.equal(s.accountProfile.ukRightToWork,false);
 s=apply(s);request=claimApplication(s,at);
 assert.equal(request.applicantProfile.irelandVisaRequired,false);assert.equal(request.applicantProfile.irelandRightToWork,true);
 s.accountProfile.irelandRightToWork=false;assert.equal(request.applicantProfile.irelandRightToWork,true);assert.throws(()=>assertApplicationProfileCurrent(s,request),/not in sync/);
 s=reduceAction(fixture(),{type:'complete_onboarding',fullName:'QA',headline:'',targetRole:'SOC Analyst',irelandVisaRequired:null,irelandRightToWork:null},'interface',at).state;
 assert.equal(s.accountProfile.irelandVisaRequired,null);assert.equal(s.accountProfile.irelandRightToWork,null);
 assert.throws(()=>actionSchema.parse({type:'complete_onboarding',fullName:'QA',headline:'',targetRole:'SOC Analyst',irelandRightToWork:'Yes'}));
});

test('state is included in fresh claims and edits revoke stale authorization',()=>{const s=apply(fixture());s.accountProfile={fullName:'QA',headline:'',targetRole:'SOC Analyst',completedAt:at,state:'Texas',city:'Dallas',country:'USA'};const request=claimApplication(s,at);assert.equal(request.applicantProfile.state,'Texas');s.accountProfile.state='California';assert.throws(()=>assertApplicationProfileCurrent(s,request),/not in sync/);});


test('claim includes the answer library and library edits block stale submission',()=>{
 const s=apply(fixture());
 s.accountProfile={fullName:'QA',headline:'',targetRole:'SOC Analyst',completedAt:at,city:'Abuja',employerQuestions:[{id:'shift',question:'Which shift do you prefer?',fieldType:'select',answer:'Evening',source:'user',evidence:'Explicit saved answer',status:'answered',jobSpecific:false,jobId:'job',updatedAt:at,options:['Morning','Evening'],reusePolicy:'exact_question'}]};
 const request=claimApplication(s,at);
 assert.equal(request.cv.fileId,'cv');
 assert.equal(request.applicantProfile.city,'Abuja');
 assert.equal(request.applicantProfile.employerQuestions[0].answer,'Evening');
 assertApplicationProfileCurrent(s,request);
 s.accountProfile.employerQuestions[0].answer='Morning';
 assert.equal(request.applicantProfile.employerQuestions[0].answer,'Evening');
 assert.throws(()=>assertApplicationProfileCurrent(s,request),/Answers library/);
 assert.equal(request.status,'processing');
 assert.equal(request.result,undefined);
});

test('manual final-submit sessions survive claim expiry, block a second runner and only accept evidence',()=>{
 const s=apply(fixture()),r=claimApplication(s,at),claim=r.claim.id;
 r.manualSubmission={id:'manual',claimId:claim,state:'ready',at,updatedAt:at,challengeHosts:[],approvedHosts:[]};
 const later='2026-11-15T16:00:00.000Z';
 assert.equal(activeClaim(s,r.id,claim,later),r);assert.equal(claimApplication(s,later),null);assert.equal(r.status,'processing');
 assert.throws(()=>activeClaim(s,r.id,'other',later),/unavailable/);
 assert.throws(()=>completeApplication(s,{requestId:r.id,claimId:claim,status:'applied',message:'No receipt'},later),/confirmation/);
 completeApplication(s,{requestId:r.id,claimId:claim,status:'applied',message:'Confirmed',receipt:'Thank you for applying',evidence:{url:'https://employer.example/thanks',text:'Thank you for applying'}},later);
 assert.equal(r.status,'applied');
});

test('persistent verification reserves the exact claim and CV without requeue after lease expiry',()=>{
 const s=apply(fixture()),r=claimApplication(s,at);r.verificationHandoff={id:'verification',persistent:true,claimId:r.claim.id,kind:'question',phase:'before_submit',state:'opened',questions:['Which of the following best describes you?'],challengeHosts:[],approvedHosts:[],at,expiresAt:at};
 const later='2026-11-15T16:00:00Z';assert.equal(activeClaim(s,r.id,r.claim.id,later),r);assert.equal(claimApplication(s,later),null);assert.equal(r.status,'processing');assert.equal(r.cv.fileId,'cv');assert.throws(()=>activeClaim(s,r.id,'foreign',later),/unavailable/);
});
