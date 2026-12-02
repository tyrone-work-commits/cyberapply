import {test} from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
await mkdir('.sites-runtime/application-progress-tests',{recursive:true});
await writeFile('.sites-runtime/application-progress-tests/cyber-domain.mjs','export class DomainError extends Error {}');
for(const name of ['verification-question','verification-handoff'])await writeFile(`.sites-runtime/application-progress-tests/${name}.mjs`,ts.transpileModule(await readFile(`lib/${name}.ts`,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText.replace(/from '(\.\/[^']+)'/g,"from '$1.mjs'"));
await writeFile('.sites-runtime/application-progress-tests/manual-submission.mjs',ts.transpileModule(await readFile('lib/manual-submission.ts','utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText.replace(/from '(\.\/[^']+)'/g,"from '$1.mjs'"));
const code=ts.transpileModule(await readFile('lib/application-progress.ts','utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText.replace(/from '(\.\/[^']+)'/g,"from '$1.mjs'");
await writeFile('.sites-runtime/application-progress-tests/application-progress.mjs',code);
const {applicationProgress}=await import('../.sites-runtime/application-progress-tests/application-progress.mjs');
const at='2026-10-28T12:00:00.000Z',now=Date.parse(at);
test('closed-before-submit legacy record stays Ready with no ordinary retry or confirmation step',()=>{
 const item=request({status:'uncertain',claim:{id:'old',at,expiresAt:at},manualSubmission:{id:'manual',claimId:'old',state:'cancelled',challengeHosts:[],approvedHosts:[]},report:{journey:{version:1,continue_click_attempts:0,submit_click_attempts:0,possible_delivery:false,manual_submit_observed:false,human_submit_observed:0},manual_submission:{policy:'user_final_submit',human_submit_observed:0}}});
 const before=structuredClone(item),progress=applicationProgress(item,now+86400000);assert.equal(progress.label,'Ready – submit it yourself');assert.equal(progress.group,'submit_yourself');assert.equal(progress.canQueue,false);assert.equal(progress.steps[2].state,'pending');assert.deepEqual(item,before);
});
function request(overrides={}){return {id:'request-test',jobId:'job',draftId:'draft',draftVersion:1,text:'Original draft',candidate:{fullName:'Test Candidate',email:'test@example.test',skills:[],preferredRoles:[],resumeText:'CV snapshot',reviewed:false},cv:{fileId:'original-cv',name:'original.pdf',type:'application/pdf',size:1000},at,status:'needs_action',reason:'connection_required',sourceUrl:'https://employer.example/job',...overrides};}

test('queued means waiting for the runner, without claiming work has started',()=>{
 const result=applicationProgress(request({status:'queued'}),now);
 assert.equal(result.group,'in_progress');assert.equal(result.label,'Queued');
 assert.match(result.description,/Waiting for your browser runner/);
 assert.equal(result.steps[1].state,'pending');assert.equal(result.steps[2].state,'pending');
 assert.deepEqual(result.events,[{label:'Apply requested',at}]);assert.equal(result.canQueue,false);
});
test('a current claim shows working; an expired or missing claim shows interrupted preparation without a retry',()=>{
 const item=request({status:'processing',claim:{id:'claim',at,expiresAt:'2026-10-28T12:15:00.000Z'}});
 const active=applicationProgress(item,now);assert.equal(active.label,'Agent working');assert.equal(active.group,'in_progress');assert.equal(active.steps[1].state,'current');
 for(const partial of [{claim:undefined},{claim:{...item.claim,expiresAt:'not-a-date'}},{claim:{...item.claim,expiresAt:at}}]){
  const stale=applicationProgress({...item,...partial},now);assert.equal(stale.group,'needs_you');assert.equal(stale.label,'Preparation interrupted');assert.equal(stale.canQueue,false);assert.match(stale.description,/stopped reporting/);assert.equal(stale.steps[2].state,'pending');
 }
});

test('existing timeout-only records no longer claim employer confirmation is pending',()=>{
 const item=request({agentVersion:2,status:'uncertain',claim:{id:'claim',at,expiresAt:at},result:{at,message:'The browser runner stopped reporting. Check the employer outcome before any retry.'}}),before=structuredClone(item);
 const p=applicationProgress(item,now);assert.equal(p.group,'needs_you');assert.equal(p.label,'Preparation interrupted');assert.equal(p.canQueue,false);assert.equal(p.steps[2].state,'pending');assert.equal(p.events.at(-1).label,'Preparation connection interrupted');assert.deepEqual(item,before);
 for(const report of [{journey:{possible_delivery:true}},{journey:{submit_click_attempts:1}},{journey:{continue_click_attempts:1}},{journey:{human_submit_observed:1}},{manual_submission:{human_submit_observed:1}}])assert.equal(applicationProgress({...item,report},now).group,'check_outcome');
 assert.equal(applicationProgress({...item,result:{...item.result,message:'An unknown employer outcome'}},now).group,'check_outcome');
});
test('an Applied flag without confirmation is never presented as confirmed',()=>{
 for(const result of [undefined,{at,message:'Submit clicked'},{at,message:'Unknown',receipt:'   ',evidence:{url:'javascript:alert(1)',text:'Thanks'}}]){
  const progress=applicationProgress(request({status:'applied',result}),now);assert.equal(progress.group,'check_outcome');assert.equal(progress.canQueue,false);assert.notEqual(progress.label,'Applied');assert.notEqual(progress.steps[2].state,'done');
 }
});
test('legacy receipts and explicit employer evidence retain confirmed application history',()=>{
 for(const result of [{at,message:'Confirmed',receipt:'LEGACY-123'},{at,message:'Confirmed',evidence:{url:'https://employer.example/confirmation',text:'Thank you for applying'}}]){
  const progress=applicationProgress(request({status:'applied',result}),now);assert.equal(progress.group,'applied');assert.equal(progress.label,'Applied');assert.ok(progress.steps.every(step=>step.state==='done'));assert.equal(progress.events.at(-1).label,'Employer confirmation recorded');
 }
});
test('an uncertain result cannot be queued even when it contains a receipt-like string',()=>{
 const progress=applicationProgress(request({status:'uncertain',result:{at,message:'Unverified mail',receipt:'Possible receipt'}}),now);assert.equal(progress.group,'check_outcome');assert.equal(progress.label,'Awaiting confirmation');assert.equal(progress.canQueue,false);assert.equal(progress.events.at(-1).label,'Outcome needs checking');
});
test('known unsent work can queue only with its original CV and valid material state',()=>{
 for(const status of ['needs_action','needs_attention','failed'])assert.equal(applicationProgress(request({status}),now).canQueue,true);
 for(const overrides of [{cv:undefined},{reason:'cv_required'},{reason:'materials_changed'},{reason:'candidate_review_required'}])assert.equal(applicationProgress(request(overrides),now).canQueue,false);
});
test('displaying the journey never changes captured materials or invents intermediate events',()=>{
 const item=request({status:'needs_attention',claim:{id:'claim',at:'2026-10-28T12:01:00.000Z',expiresAt:'2026-10-28T12:16:00.000Z'},result:{at:'2026-10-28T12:02:00.000Z',message:'Question missing'}}),original=structuredClone(item);
 const progress=applicationProgress(item,now);assert.deepEqual(item,original);assert.equal(item.cv.fileId,'original-cv');
 assert.deepEqual(progress.events.map(event=>event.label),['Apply requested','Agent started','Agent requested your input']);assert.equal(progress.steps[2].state,'pending');
 assert.ok(progress.events.every(event=>!/(research|cover letter|filled|uploaded|submitted)/i.test(event.label)));
});

test('generated drafts are shown as approval needed, not applied',()=>{const progress=applicationProgress(request({status:'needs_attention',report:{unresolved:[{question:'Why this role?',source:'generated',suggested_value:'A draft awaiting review.'}]}}));assert.equal(progress.label,'Approval needed');assert.equal(progress.group,'needs_you');});

test('recorded actions distinguish an unopened form from an actual Submit attempt without releasing uncertainty',()=>{
 const item=request({status:'uncertain',report:{journey:{version:1,form_found:false,cv_attached:false,continue_click_attempts:0,submit_click_attempts:0}}});
 const progress=applicationProgress(item,now);
 assert.equal(progress.canQueue,false);assert.equal(progress.group,'check_outcome');
 assert.ok(progress.actionEvidence.includes('Agent Submit clicks: 0.'));
 assert.ok(progress.actionEvidence.includes('Application form not recorded as located.'));
 const submitted=applicationProgress(request({status:'uncertain',report:{journey:{version:1,form_found:true,cv_attached:true,continue_click_attempts:2,submit_click_attempts:1}}}),now);
 assert.ok(submitted.actionEvidence.includes('Agent Submit clicks: 1.'));assert.equal(submitted.canQueue,false);
});

test('manual Submit observations stay separate from agent clicks and never imply confirmation',()=>{
 const item=request({status:'uncertain',report:{journey:{version:1,submit_click_attempts:0,human_submit_observed:2,manual_submit_observed:true},manual_submission:{human_submit_observed:2}}}),before=structuredClone(item);
 const progress=applicationProgress(item,now);
 assert.ok(progress.actionEvidence.includes('Agent Submit clicks: 0.'));
 assert.ok(progress.actionEvidence.includes('Your Submit clicks observed: 2.'));
 assert.equal(progress.group,'check_outcome');assert.deepEqual(item,before);
 const fallback=applicationProgress(request({report:{journey:{version:1},manual_submission:{human_submit_observed:3}}}),now);
 assert.ok(fallback.actionEvidence.includes('Your Submit clicks observed: 3.'));
 const unknown=applicationProgress(request({report:{journey:{version:1,manual_submit_observed:true}}}),now);
 assert.ok(unknown.actionEvidence.includes('Manual submission activity observed; click count unavailable.'));
});

test('legacy six-step reports explain missing evidence without rewriting saved status or enabling another application',()=>{
 const item=request({status:'uncertain',result:{at,message:'This application exceeded the six-step limit. Please review it yourself.'}}),before=structuredClone(item);
 const progress=applicationProgress(item,now);
 assert.match(progress.description,/does not establish that Submit was clicked/);assert.equal(progress.canQueue,false);
 assert.match(progress.actionEvidence[0],/older report/);assert.deepEqual(item,before);
});

test('persistent manual submission shows Ready or Needs you without lease expiry or requeue',()=>{
 for(const [state,label] of [['ready','Ready – submit it yourself'],['needs_submit','Needs you: submit'],['cancel_requested','Cancellation requested']]){
 const p=applicationProgress(request({status:'processing',claim:{id:'claim',at,expiresAt:'2020-01-01'},manualSubmission:{id:'manual',claimId:'claim',state},report:{journey:{version:1,possible_delivery:true,submit_click_attempts:0}}}),now);
 assert.equal(p.label,label);assert.equal(p.group,state==='cancel_requested'?'needs_you':'submit_yourself');assert.equal(p.canQueue,false);assert.match(p.description,/press Submit/);
 }
});


test('Submit yourself groups only final manual submission, without altering records or recovery boundaries',()=>{
 for(const [state,expected] of [['ready','submit_yourself'],['needs_submit','submit_yourself'],['reopening','in_progress'],['cancel_requested','needs_you']]){
  const item=request({status:state==='reopening'?'queued':'processing',claim:{id:'claim',at,expiresAt:at},manualSubmission:{id:'manual',claimId:'claim',state,at,updatedAt:at,challengeHosts:[],approvedHosts:[]}}),before=structuredClone(item);
  assert.equal(applicationProgress(item,now).group,expected);assert.deepEqual(item,before);assert.equal(applicationProgress(item,now).canQueue,false);
 }
 for(const status of ['needs_attention','needs_action','failed'])assert.equal(applicationProgress(request({status}),now).group,'needs_you');
 assert.equal(applicationProgress(request({status:'uncertain'}),now).group,'check_outcome');
});


function cancelledPreparation(){return request({status:'uncertain',claim:{id:'claim',at,expiresAt:at},manualSubmission:{id:'manual',claimId:'claim',state:'cancel_requested',at,updatedAt:at,challengeHosts:[],approvedHosts:[],processingError:{source:'owner',at}},result:{at,message:'Manual submission was cancelled or the browser was closed.'},report:{journey:{version:1,continue_click_attempts:0,submit_click_attempts:0,possible_delivery:false,manual_submit_observed:false,human_submit_observed:0},manual_submission:{policy:'user_final_submit',state:'cancelled',human_submit_observed:0}}});}
test('acknowledged cancelled zero-Submit preparation belongs to Needs you, never awaiting a receipt or automatic retry',()=>{
 for(const state of ['cancel_requested','cancelled'])for(const possible of [false,true]){const a=cancelledPreparation();a.manualSubmission.state=state;a.report.journey.possible_delivery=possible;const before=structuredClone(a),p=applicationProgress(a,now);assert.equal(p.group,'needs_you');assert.equal(p.label,'Preparation stopped');assert.equal(p.canQueue,false);assert.equal(p.steps[1].label,'Preparation stopped');assert.equal(p.steps[2].state,'pending');assert.match(p.description,/No final Submit or employer confirmation is recorded/);assert.match(p.description,/earlier error or possible-delivery report remains/);assert.deepEqual(a,before);}
});
test('actual submission, receipt, live session or incomplete counters cannot be disguised as stopped preparation',()=>{
 for(const change of [a=>a.report.journey.submit_click_attempts=1,a=>a.report.journey.continue_click_attempts=1,a=>a.report.journey.human_submit_observed=1,a=>a.report.manual_submission.human_submit_observed=1,a=>a.report.journey.manual_submit_observed=true,a=>delete a.report.journey.human_submit_observed,a=>delete a.report.manual_submission.human_submit_observed,a=>a.manualSubmission.claimId='other',a=>a.status='processing',a=>a.manualSubmission.receipt={text:'Received',url:'https://employer.example/confirmation'},a=>a.receiptVerification={state:'confirmed'}]){const a=cancelledPreparation();change(a);const before=structuredClone(a);assert.notEqual(applicationProgress(a,now).label,'Preparation stopped');assert.deepEqual(a,before);}
 const applied=cancelledPreparation();applied.status='applied';applied.result={at,receipt:'Employer received application'};assert.equal(applicationProgress(applied,now).group,'applied');
});
