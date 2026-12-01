// Loopback-only fictional owner; no employer navigation or real credentials.
import assert from'node:assert/strict';import{randomUUID}from'node:crypto';
import{execFileSync}from'node:child_process';
const base=process.env.CYBER_TEST_BASE;if(!base||!['127.0.0.1','localhost'].includes(new URL(base).hostname))throw Error('Loopback only.');
const owner='renewal-'+randomUUID(),auth={'oai-authenticated-user-id':owner,'oai-authenticated-user-email':'fictional@example.test'};let checks=0,current;
const eq=(a,b)=>{assert.deepEqual(a,b);checks++;};
async function call(path,{body,headers=auth}={}){const r=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{...headers,...(body&&!(body instanceof FormData)?{'Content-Type':'application/json'}:{})},body:body instanceof FormData?body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(20000)});return{status:r.status,data:await r.json()};}
async function load(){return current=(await call('/api/workspace')).data;}
async function act(action){await load();const r=await call('/api/workspace',{body:{revision:current.revision,action}});eq(r.status,200);current=r.data;}
const pairPath='/api/application-agent/pair',authorize={enabled:true,confirmation:'AUTHORIZE_CV_APPLICATIONS'},renew={...authorize,renewExisting:true};
eq((await call(pairPath,{body:renew})).status,409);
await load();await act({type:'complete_onboarding',fullName:'Fictional Renewal Applicant',headline:'Analyst',targetRole:'Cybersecurity'});
const upload=new FormData();upload.set('revision',String(current.revision));upload.set('file',new File(['Fictional Renewal Applicant\nfictional@example.test\nSecurity alert investigation.'],'fictional-cv.txt',{type:'text/plain'}));eq((await call('/api/files',{body:upload})).status,200);
const paired=await call(pairPath,{body:authorize});eq(paired.status,200);eq(paired.data.expiresAt,null);const worker={Authorization:'Bearer '+JSON.parse(paired.data.token).token};
const url='https://fixture.example/'+randomUUID();await act({type:'add_job',title:'Fictional renewal role',company:'Isolated test fixture',location:'Remote',workMode:'Remote',url,description:'Fictional test only.',skills:[]});
await act({type:'decide_job',jobId:current.state.jobs.find(j=>j.url===url).id,decision:'apply'});
const task=(await call('/api/application-agent/claim',{headers:worker,body:{profileAnswersVersion:5,manualSubmitVersion:4,verificationHandoffVersion:2,coverLetterVersion:1,parallelApplicationsVersion:1,renewalPauseVersion:1}})).data.task;assert.ok(task);checks++;eq(task.renewalPauseVersion,1);
// Expire only this generated loopback fixture's credential; never run against a hosted DB.
execFileSync('../.venv/Scripts/python.exe',['-c',`import sqlite3,sys,re
from pathlib import Path
owner=sys.argv[1]
assert re.fullmatch(r'renewal-[a-f0-9-]{36}',owner)
found=False
for path in Path('.wrangler/state').rglob('*.sqlite'):
 c=sqlite3.connect(path,timeout=5)
 if c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='cyber_workspaces'").fetchone() and c.execute('SELECT 1 FROM cyber_workspaces WHERE owner_id=?',(owner,)).fetchone():
  c.execute("UPDATE cyber_workspaces SET payload=json_set(payload,'$.newApplicationAgent.expiresAt',?) WHERE owner_id=?",('2026-01-01T00:00:00.000Z',owner));c.commit();found=True
 c.close()
assert found
`,owner],{stdio:'pipe',timeout:30000});
const before=structuredClone((await load()).state);
// Existing legacy dates no longer disable normal worker access or reconnect an active page.
const legacyStatus=await call(pairPath);eq(legacyStatus.data.connected,true);eq(legacyStatus.data.expiresAt,null);eq(legacyStatus.data.automaticExpiry,false);
eq((await call('/api/application-agent/heartbeat',{headers:worker,body:{state:'working'}})).status,200);
const cv=await fetch(base+'/api/application-agent/cv?'+new URLSearchParams({requestId:task.requestId,claimId:task.claimId}),{headers:worker,signal:AbortSignal.timeout(20000)});eq(cv.status,200);assert.ok((await cv.arrayBuffer()).byteLength);checks++;
const blocked=await call(pairPath,{body:authorize});eq(blocked.status,409);assert.match(blocked.data.error,/does not expire/);checks++;
const renewed=await call(pairPath,{body:{...renew,operationId:randomUUID()}});eq(renewed.status,200);eq(renewed.data.renewed,false);eq(renewed.data.renewal.state,'pausing');eq(renewed.data.token,undefined);eq((await load()).state.newApplicationAgent.expiresAt,before.newApplicationAgent.expiresAt);
const ids={requestId:task.requestId,claimId:task.claimId,operationId:renewed.data.renewal.id};
const gate=body=>call('/api/application-agent/renewal',{headers:worker,body:{...ids,...body}});
eq((await gate({event:'poll'})).data.command,'pause');
eq((await gate({event:'paused',claimId:randomUUID()})).status,409);
eq((await gate({event:'paused'})).data.command,'resume');
eq((await gate({event:'resumed'})).status,200);eq((await call(pairPath)).data.renewal.state,'complete');
const after=(await load()).state;eq(after.applications,before.applications);eq(after.attachments,before.attachments);eq(after.accountProfile,before.accountProfile);eq(after.newApplicationAgent.tokenHash,before.newApplicationAgent.tokenHash);eq(after.newApplicationAgent.issuedAt,before.newApplicationAgent.issuedAt);eq(after.newApplicationAgent.expiresAt,null);eq(after.selectedCvId,before.selectedCvId);
eq((await call('/api/application-agent/heartbeat',{headers:worker,body:{state:'working'}})).status,200);
eq((await call('/api/application-agent/claim',{headers:worker,body:{profileAnswersVersion:5,manualSubmitVersion:4,verificationHandoffVersion:2,coverLetterVersion:1,parallelApplicationsVersion:1}})).data.task,null);
const other={'oai-authenticated-user-id':'other-'+randomUUID(),'oai-authenticated-user-email':'other@example.test'};eq((await call('/api/workspace',{headers:other})).status,200);eq((await call(pairPath,{body:renew,headers:other})).status,409);
const oldOther=await call(pairPath,{body:authorize,headers:other}),newOther=await call(pairPath,{body:authorize,headers:other});eq(oldOther.status,200);eq(newOther.status,200);eq(newOther.data.expiresAt,null);
eq((await call('/api/application-agent/heartbeat',{headers:{Authorization:'Bearer '+JSON.parse(newOther.data.token).token},body:{state:'working'}})).status,200);
const revoked=await fetch(base+pairPath,{method:'DELETE',headers:auth,signal:AbortSignal.timeout(20000)});eq(revoked.status,200);eq((await call(pairPath,{body:renew})).status,409);
eq((await call(pairPath,{body:renew,headers:{...auth,Origin:'https://different.example'}})).status,403);
// Local workerd sometimes resets after a rejection. Only these already-revoked
// fictional credentials may repeat this metadata-only denial check; never retry
// an authorized POST, application action or employer request here.
for(const credential of[worker,{Authorization:'Bearer '+JSON.parse(oldOther.data.token).token}]){let denied=false;for(let attempt=0;attempt<3;attempt++){try{const r=await fetch(base+'/api/application-agent/heartbeat',{method:'POST',headers:{...credential,'Content-Type':'application/json'},body:JSON.stringify({state:'working'}),signal:AbortSignal.timeout(20000)});await r.text();if(r.status===401){eq(r.status,401);denied=true;break;}if(r.status!==503)eq(r.status,401);}catch(error){if(!['ECONNRESET','UND_ERR_SOCKET'].includes(error.cause?.code))throw error;}await new Promise(r=>setTimeout(r,100));}assert.ok(denied,'The exact revoked token must explicitly return401.');}
console.log(`PASS ${checks} non-expiring token HTTP checks: new token has no deadline, legacy token reads its original CV and checks in, same claim/CV/answers preserved, optional pause–resume retained, owner/origin isolation and disconnect/replacement revocation. No employer contacted.`);
