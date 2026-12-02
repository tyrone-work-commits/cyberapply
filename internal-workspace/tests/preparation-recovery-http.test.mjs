// Disposable loopback owners only. No employer/browser/submission actions.
import assert from 'node:assert/strict';import{randomUUID}from'node:crypto';
const base=process.env.CYBER_TEST_BASE;if(!base||!['127.0.0.1','localhost'].includes(new URL(base).hostname))throw Error('Loopback QA only.');
const auth={'oai-authenticated-user-id':'recovery-'+randomUUID(),'oai-authenticated-user-email':'fictional@example.test'};let checks=0;
const eq=(a,b)=>{assert.deepEqual(a,b);checks++;};
async function call(path,{body,headers=auth}={}){const r=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{...headers,...(body&&!(body instanceof FormData)?{'Content-Type':'application/json'}:{})},body:body instanceof FormData?body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(20000)});return{status:r.status,data:await r.json()};}
let current=(await call('/api/workspace')).data;
async function act(action){const r=await call('/api/workspace',{body:{revision:current.revision,action}});eq(r.status,200);current=r.data;}
await act({type:'complete_onboarding',fullName:'Fictional Recovery Tester',headline:'SOC Analyst',targetRole:'Cybersecurity'});
const upload=new FormData();upload.set('revision',String(current.revision));upload.set('file',new File(['Fictional Recovery Tester\nfictional@example.test\nInvestigated security alerts.'],'fictional.txt',{type:'text/plain'}));eq((await call('/api/files',{body:upload})).status,200);
const paired=await call('/api/application-agent/pair',{body:{enabled:true,confirmation:'AUTHORIZE_CV_APPLICATIONS'}});eq(paired.status,200);const worker={Authorization:'Bearer '+JSON.parse(paired.data.token).token};current=(await call('/api/workspace')).data;
await act({type:'add_job',title:'Fictional Security Analyst',company:'Local fixture',location:'Remote',workMode:'Remote',url:'https://fixture.example/'+randomUUID(),description:'Isolated reporting metadata test; no employer contacted.',skills:[]});
await act({type:'decide_job',jobId:current.state.jobs[0].id,decision:'apply'});
const original=structuredClone(current.state),claim=(await call('/api/application-agent/claim',{headers:worker,body:{profileAnswersVersion:5,manualSubmitVersion:4,verificationHandoffVersion:2,coverLetterVersion:1}})).data.task;
eq(claim.resultDeliveryVersion,1);eq(claim.claimHeartbeatVersion,1);
const ids={requestId:claim.requestId,claimId:claim.claimId},before=(await call('/api/workspace')).data;
eq((await call('/api/application-agent/claim-heartbeat',{headers:worker,body:ids})).status,200);
eq((await call('/api/workspace')).data.revision,before.revision);
eq((await call('/api/application-agent/claim-heartbeat',{headers:worker,body:{...ids,claimId:randomUUID()}})).status,409);
const report={...ids,deliveryId:randomUUID(),status:'needs_attention',message:'Fictional report; no employer form opened.',report:{journey:{version:1,form_found:false,submit_click_attempts:0,continue_click_attempts:0,possible_delivery:false},questions:[{question:'Preferred shift?',field_type:'select',options:['Day','Night']}]}};
eq((await call('/api/application-agent/result',{headers:worker,body:report})).status,200);
const saved=(await call('/api/workspace')).data;
eq((await call('/api/application-agent/result',{headers:worker,body:report})).status,200);
eq((await call('/api/workspace')).data,saved);
eq((await call('/api/application-agent/result',{headers:worker,body:{...report,message:'Changed payload with old identifier'}})).status,409);
eq((await call('/api/application-agent/claim-heartbeat',{headers:worker,body:ids})).status,409);
eq((await call('/api/application-agent/result',{headers:{},body:report})).status,401);
const after=(await call('/api/workspace')).data.state;eq(after.applications.length,1);eq(after.applications[0].claim.id,claim.claimId);eq(after.applications[0].status,'needs_attention');eq(after.applications[0].cv,original.applications[0].cv);eq(after.attachments,original.attachments);eq(after.applications[0].report.questions[0].options,['Day','Night']);
console.log(`PASS ${checks} compiled recovery checks: authenticated keepalive, unchanged-lease no-op, foreign claim denial, exact identified report acknowledgment, lost-ack replay without new revision, changed-payload refusal, original CV/questions preserved.`);
