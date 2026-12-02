// Isolated local owners. Worker responses are fixtures, never employer actions.
import assert from'node:assert/strict';import{randomUUID}from'node:crypto';import{writeFile}from'node:fs/promises';
const base=process.env.CYBER_TEST_BASE;if(!base||!['127.0.0.1','localhost'].includes(new URL(base).hostname))throw Error('Loopback only.');
const owner='recovery-button-'+randomUUID(),auth={'oai-authenticated-user-id':owner,'oai-authenticated-user-email':'fictional@example.test'};let current,worker,checks=0;
const eq=(a,b)=>{assert.deepEqual(a,b);checks++;};
async function call(path,{body,headers=auth}={}){const r=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{...headers,...(body&&!(body instanceof FormData)?{'Content-Type':'application/json'}:{})},body:body instanceof FormData?body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(20000)});return{status:r.status,data:await r.json()};}
async function load(){current=(await call('/api/workspace')).data;return current;}
async function act(action){await load();const r=await call('/api/workspace',{body:{revision:current.revision,action}});eq(r.status,200);current=r.data;}
await load();await act({type:'complete_onboarding',fullName:'Fictional Recovery Reviewer',headline:'SOC Analyst',targetRole:'Cybersecurity'});await act({type:'complete_tutorial'});
const upload=new FormData();upload.set('revision',String(current.revision));upload.set('file',new File(['Fictional Recovery Reviewer\nfictional@example.test\nInvestigated security alerts.'],'original-fictional-cv.txt',{type:'text/plain'}));eq((await call('/api/files',{body:upload})).status,200);
const pair=await call('/api/application-agent/pair',{body:{enabled:true,confirmation:'AUTHORIZE_CV_APPLICATIONS'}});eq(pair.status,200);worker={Authorization:'Bearer '+JSON.parse(pair.data.token).token};
const caps={profileAnswersVersion:5,manualSubmitVersion:4,verificationHandoffVersion:2,coverLetterVersion:1,parallelApplicationsVersion:1};
const message='The browser runner stopped reporting. Check the employer outcome before any retry.';
async function interrupted(title){const url='https://fixture.example/'+randomUUID();await act({type:'add_job',title,company:'Isolated fixture only',location:'Remote',workMode:'Remote',url,description:'Fictional local recovery fixture; no employer contacted.',skills:[]});await act({type:'decide_job',jobId:current.state.jobs.find(j=>j.url===url).id,decision:'apply'});const task=(await call('/api/application-agent/claim',{body:caps,headers:worker})).data.task;assert.ok(task);eq((await call('/api/application-agent/result',{body:{requestId:task.requestId,claimId:task.claimId,status:'uncertain',message},headers:worker})).status,200);return task;}
const ownerPath='/api/applications/preparation-recovery',workerPath='/api/application-agent/preparation-recovery';
async function check(task){const ids={requestId:task.requestId,claimId:task.claimId,checkId:randomUUID()};eq((await call(ownerPath,{body:{...ids,command:'check'}})).status,200);return ids;}
const unknown=await interrupted('Fictional interrupted security role');const ids=await check(unknown),workerId=randomUUID();const saved=await load();
eq((await call(ownerPath,{body:{...ids,command:'check'}})).status,200);eq((await load()).revision,saved.revision);
let heartbeat=await call('/api/application-agent/heartbeat',{headers:worker,body:{state:'checking',recoveryVersion:1,workerId}});eq(heartbeat.status,200);eq(heartbeat.data.recoveryChecks[0].checkId,ids.checkId);
eq((await call(workerPath,{headers:worker,body:{...ids,workerId,outcome:'not_found'}})).status,200);
let view=await call(ownerPath+'?requestId='+unknown.requestId);eq(view.data.recovery.state,'blocked');eq(view.data.canPrepare,false);
eq((await call(ownerPath,{body:{...ids,command:'prepare',confirmation:'PREPARE_ORIGINAL_UNSENT_APPLICATION'}})).status,409);eq((await load()).state.applications[0].status,'uncertain');
const other={'oai-authenticated-user-id':'other-'+randomUUID(),'oai-authenticated-user-email':'other@example.test'};eq((await call(ownerPath+'?requestId='+unknown.requestId,{headers:other})).status,404);
const live=await interrupted('Fictional surviving session');const liveIds=await check(live),liveBody={...liveIds,workerId:randomUUID(),outcome:'active',sessionId:randomUUID(),cvId:live.cv.id,cvSha256:live.cv.sha256};
eq((await call(workerPath,{headers:worker,body:{...liveBody,cvId:'wrong-cv'}})).status,409);eq((await call(workerPath,{headers:worker,body:liveBody})).status,200);
let recovered=(await load()).state.applications.find(a=>a.id===live.requestId);eq(recovered.status,'processing');eq(recovered.claim.id,live.claimId);eq(recovered.preparationRecovery.state,'session_recovered');eq(recovered.preparationRecovery.manualSubmitOnly,true);
eq((await call('/api/application-agent/result',{headers:worker,body:{requestId:live.requestId,claimId:live.claimId,status:'needs_attention',message:'Fictional original session finished checking.'}})).status,200);
const unsent=await interrupted('Fictional verified unsent report'),unsentIds=await check(unsent);
const report={journey:{version:1,possible_delivery:false,continue_click_attempts:0,submit_click_attempts:0,human_submit_observed:0,manual_submit_observed:false},questions:[{question:'Preferred shift?',field_type:'select',options:['Day','Night']}]};
eq((await call('/api/application-agent/result',{headers:worker,body:{requestId:unsent.requestId,claimId:unsent.claimId,deliveryId:randomUUID(),status:'needs_attention',message:'Fictional verified no employer writes.',report}})).status,200);
view=await call(ownerPath+'?requestId='+unsent.requestId);eq(view.data.canPrepare,true);eq(view.data.recovery.state,'report_recovered');
eq((await call(ownerPath,{body:{...unsentIds,command:'prepare'}})).status,409);
eq((await call(ownerPath,{body:{...unsentIds,command:'prepare',confirmation:'PREPARE_ORIGINAL_UNSENT_APPLICATION'}})).status,200);const prepared=await load();
eq((await call(ownerPath,{body:{...unsentIds,command:'prepare',confirmation:'PREPARE_ORIGINAL_UNSENT_APPLICATION'}})).status,200);eq((await load()).revision,prepared.revision);
const task=(await call('/api/application-agent/claim',{headers:worker,body:caps})).data.task;eq(task.requestId,unsent.requestId);eq(task.cv.id,unsent.cv.id);eq(task.cv.sha256,unsent.cv.sha256);eq(task.manualFinalSubmitOnly,true);eq((await load()).state.applications.length,3);
eq((await call('/api/application-agent/result',{headers:worker,body:{requestId:task.requestId,claimId:task.claimId,status:'needs_attention',message:'Local QA complete; no employer opened.'}})).status,200);
if(process.env.CYBER_RECOVERY_UI_FIXTURE){const extra=await interrupted('Fictional second interrupted role');await writeFile(process.env.CYBER_RECOVERY_UI_FIXTURE,JSON.stringify({owner,auth,worker,requests:[unknown.requestId,extra.requestId]}));}
eq((await call(ownerPath,{headers:{},body:{...ids,command:'check'}})).status,401);
console.log(`PASS ${checks} recovery-button HTTP checks: owner isolation, repeated check no-op, unknown outcome blocked, exact live claim/CV match, original report recovery, guarded/idempotent same-record preparation and manual final Submit flag. No employer contacted.`);
