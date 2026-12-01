// Loopback-only fictional owner; no employer navigation or real credentials.
import assert from'node:assert/strict';import{randomUUID}from'node:crypto';
const base=process.env.CYBER_TEST_BASE;if(!base||!['127.0.0.1','localhost'].includes(new URL(base).hostname))throw Error('Loopback only.');
const auth={'oai-authenticated-user-id':'renewal-'+randomUUID(),'oai-authenticated-user-email':'fictional@example.test'};let checks=0,current;
const eq=(a,b)=>{assert.deepEqual(a,b);checks++;};
async function call(path,{body,headers=auth}={}){const r=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{...headers,...(body&&!(body instanceof FormData)?{'Content-Type':'application/json'}:{})},body:body instanceof FormData?body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(20000)});return{status:r.status,data:await r.json()};}
async function load(){return current=(await call('/api/workspace')).data;}
async function act(action){await load();const r=await call('/api/workspace',{body:{revision:current.revision,action}});eq(r.status,200);current=r.data;}
const pairPath='/api/application-agent/pair',authorize={enabled:true,confirmation:'AUTHORIZE_CV_APPLICATIONS'},renew={...authorize,renewExisting:true};
eq((await call(pairPath,{body:renew})).status,409);
await load();await act({type:'complete_onboarding',fullName:'Fictional Renewal Applicant',headline:'Analyst',targetRole:'Cybersecurity'});
const upload=new FormData();upload.set('revision',String(current.revision));upload.set('file',new File(['Fictional Renewal Applicant\nfictional@example.test\nSecurity alert investigation.'],'fictional-cv.txt',{type:'text/plain'}));eq((await call('/api/files',{body:upload})).status,200);
const paired=await call(pairPath,{body:authorize});eq(paired.status,200);const worker={Authorization:'Bearer '+JSON.parse(paired.data.token).token};
const url='https://fixture.example/'+randomUUID();await act({type:'add_job',title:'Fictional renewal role',company:'Isolated test fixture',location:'Remote',workMode:'Remote',url,description:'Fictional test only.',skills:[]});
await act({type:'decide_job',jobId:current.state.jobs.find(j=>j.url===url).id,decision:'apply'});
const task=(await call('/api/application-agent/claim',{headers:worker,body:{profileAnswersVersion:5,manualSubmitVersion:4,verificationHandoffVersion:2,coverLetterVersion:1,parallelApplicationsVersion:1}})).data.task;assert.ok(task);checks++;
const before=structuredClone((await load()).state);
const blocked=await call(pairPath,{body:authorize});eq(blocked.status,409);assert.match(blocked.data.error,/Renew existing connection/);checks++;
const renewed=await call(pairPath,{body:renew});eq(renewed.status,200);eq(renewed.data.renewed,true);eq(renewed.data.token,undefined);
const after=(await load()).state;eq(after.applications,before.applications);eq(after.attachments,before.attachments);eq(after.accountProfile,before.accountProfile);eq(after.newApplicationAgent.tokenHash,before.newApplicationAgent.tokenHash);eq(after.newApplicationAgent.issuedAt,before.newApplicationAgent.issuedAt);eq(after.selectedCvId,before.selectedCvId);
eq((await call('/api/application-agent/heartbeat',{headers:worker,body:{state:'working'}})).status,200);
eq((await call('/api/application-agent/claim',{headers:worker,body:{profileAnswersVersion:5,manualSubmitVersion:4,verificationHandoffVersion:2,coverLetterVersion:1,parallelApplicationsVersion:1}})).data.task,null);
const other={'oai-authenticated-user-id':'other-'+randomUUID(),'oai-authenticated-user-email':'other@example.test'};eq((await call('/api/workspace',{headers:other})).status,200);eq((await call(pairPath,{body:renew,headers:other})).status,409);
const revoked=await fetch(base+pairPath,{method:'DELETE',headers:auth,signal:AbortSignal.timeout(20000)});eq(revoked.status,200);eq((await call(pairPath,{body:renew})).status,409);
eq((await call(pairPath,{body:renew,headers:{...auth,Origin:'https://different.example'}})).status,403);
console.log(`PASS ${checks} renewal HTTP checks: same token and claim retained, old worker authorized, owner/origin isolation, replacement still blocked and disconnected renewal refused. No employer contacted.`);
