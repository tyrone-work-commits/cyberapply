import assert from 'node:assert/strict';import{randomUUID}from'node:crypto';
const base=process.env.CYBER_TEST_BASE;if(!base||!['127.0.0.1','localhost'].includes(new URL(base).hostname))throw Error('Isolated loopback Worker only.');
const auth={'oai-authenticated-user-id':'recording-policy-'+randomUUID(),'oai-authenticated-user-email':'fictional@example.test'};
async function call(path,{method='GET',body,headers=auth}={}){const r=await fetch(base+path,{method,headers:{...headers,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(15000)});const text=await r.text();let data;try{data=JSON.parse(text);}catch{data={error:'Local worker restarted'};}return{status:r.status,data};}
// Only rejected, non-mutating metadata requests can repeat after workerd resets.
// Never retry pairing, an authorized deletion or an employer application action.
async function denied(path,options,status){for(let n=0;n<3;n++){const r=await call(path,options);if(r.status===status)return;if(r.status!==503)assert.equal(r.status,status,path);await new Promise(r=>setTimeout(r,150));}assert.fail(path+' did not return the required rejection');}
assert.equal((await call('/api/workspace')).status,200);const pair=await call('/api/application-agent/pair',{method:'POST',body:{enabled:true,confirmation:'AUTHORIZE_CV_APPLICATIONS'}});assert.equal(pair.status,200);const worker={Authorization:'Bearer '+JSON.parse(pair.data.token).token};
assert.equal((await call('/api/recordings/remove')).data.hasRecordings,false);assert.equal((await call('/api/recordings/remove')).data.recordingEnabled,true);
assert.equal((await call('/api/recordings/remove',{method:'POST',body:{confirmation:'DELETE ALL SAVED RECORDINGS'}})).data.complete,true);
assert.equal((await call('/api/workspace')).data.state.applications.length,0);
for(const path of ['/api/private-videos','/api/private-videos/media?requestId=fictional&download=1']){await denied(path,{},410);await denied(path,{headers:{}},401);}
for(const path of ['/api/application-agent/recording','/api/application-agent/recording-status']){await denied(path,{method:'POST',headers:worker,body:{requestId:'fictional',claimId:'fictional'}},400);await denied(path,{method:'POST',headers:{},body:{}},401);}
await denied('/api/recordings/remove',{method:'POST',body:{confirmation:'wrong'}},400);await denied('/api/recordings/remove',{method:'POST',body:{confirmation:'DELETE ALL SAVED RECORDINGS'},headers:{...auth,Origin:'https://other.example'}},403);
console.log('PASS compiled recording policy: recording enabled, invalid upload metadata400, retired library410, anonymous401, origin403, fictional purge, application state unchanged.');
