
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
const base=process.env.CYBER_TEST_BASE||'http://127.0.0.1:8787';
if(!['127.0.0.1','localhost'].includes(new URL(base).hostname))throw Error('Run this check only against a local compiled Worker.');
const owner=`mcp-qa-${randomUUID()}`;
async function rpc(method,args={},signed=false){const response=await fetch(`${base}/mcp`,{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream',...(signed?{'oai-authenticated-user-id':owner,'oai-authenticated-user-email':`${owner}@example.test`}:{})},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params:args})});const raw=await response.text();let body;try{body=JSON.parse(raw);}catch{throw Error(`${response.status}: ${raw}`);}return{status:response.status,body};}
let count=0;const ok=(value,message)=>{assert.ok(value,message);console.log(`PASS ${++count}: ${message}`);};
const initialized=(await rpc('initialize',{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'QA',version:'1'}})).body.result;
ok(initialized.protocolVersion==='2025-03-26','MCP stateless initialization');
ok(/paired Windows browser runner/.test(initialized.instructions)&&/final Submit.*manual/.test(initialized.instructions)&&!/submission is not connected|saved as needs_action/.test(initialized.instructions),'initialization explains current preparation and manual boundaries');
const listing=await rpc('tools/list');assert.deepEqual(listing.body.result.tools.map(tool=>tool.name),['get_workspace','get_job_sources','discover_jobs','list_jobs','get_application_requests','get_application_drafts','get_history','get_saved_revision','add_job','save_job','decide_job','edit_application_draft','mark_draft_ready','review_resume']);ok(!JSON.stringify(listing).includes(owner),'14 current tools discoverable without retired Candidate Facts or private records');
assert.deepEqual(listing.body.result.tools.find(t=>t.name==='discover_jobs').inputSchema.properties.settings.properties.boards.items.properties.provider.enum,['greenhouse','lever','workable','ashby','smartrecruiters','recruitee']);
ok((await rpc('tools/call',{name:'get_workspace',arguments:{}})).status===401,'data calls require identity');
const call=async(name,args)=>{const result=await rpc('tools/call',{name,arguments:{mode:'personal',...args}},true);assert.equal(result.status,200);return result.body.result;};
let result=await call('get_workspace',{});ok(!result.isError,'authorized read works');const first=JSON.parse(result.content[0].text);
ok(!first.submissionConnected&&!first.connections.runnerConfigured&&first.connections.protectedFinalSubmit==='manual','a new account reports no runner and retains manual Submit');
result=await call('add_job',{revision:first.revision,job:{title:'QA Analyst',company:'QA Company',location:'Remote',workMode:'Remote',url:'https://qa.example.test/jobs/analyst',description:'Local fixture for checking durable listing writes by an agent.',skills:['SIEM']}});ok(!result.isError,'authorized listing action works');
const headers={'oai-authenticated-user-id':owner,'oai-authenticated-user-email':`${owner}@example.test`};const saved=await(await fetch(`${base}/api/workspace`,{headers})).json();ok(saved.state.jobs.length===1&&saved.state.activity[0].source==='agent','agent edits visible through the interface API');
result=await call('get_workspace',{owner_id:'other'});ok(result.isError,'owner injection rejected');
result=await call('save_job',{revision:String(saved.revision),jobId:saved.state.jobs[0].id,saved:true});ok(result.isError,'non-numeric revision rejected');
const malformed=await fetch(`${base}/mcp`,{method:'POST',headers:{'Content-Type':'application/json'},body:'null'});ok(malformed.status===400,'malformed envelope handled safely');
async function ownerRequest(path,method,body){const response=await fetch(base+path,{method,headers:{...headers,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});return{status:response.status,data:await response.json()};}
const paired=await ownerRequest('/api/application-agent/pair','POST',{enabled:true,confirmation:'AUTHORIZE_CV_APPLICATIONS'});assert.equal(paired.status,200);
const token=JSON.parse(paired.data.token).token;
const data=async name=>{const result=await call(name,{});assert.equal(result.isError,false);return JSON.parse(result.content[0].text);};
let status=await data('get_workspace');ok(status.connections.runnerConfigured&&!status.connections.runnerOnline&&!status.submissionConnected,'a valid pairing alone is not a heartbeat');
const heartbeat=state=>fetch(base+'/api/application-agent/heartbeat',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({state})});
assert.equal((await heartbeat('checking')).status,200);
for(const name of ['get_workspace','get_application_requests','get_application_drafts','get_job_sources']){status=await data(name);ok(status.submissionConnected&&status.connections.runnerState==='checking'&&status.connections.appliedRequires==='employer_confirmation',name+' reports the owned fresh runner honestly');assert.doesNotMatch(JSON.stringify(status.connections),/token_hash|tokenHash|ca2\./);}
const peer=await fetch(base+'/mcp',{method:'POST',headers:{'Content-Type':'application/json','oai-authenticated-user-id':owner+'-other','oai-authenticated-user-email':'other@example.test'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'get_workspace',arguments:{}}})});
const other=JSON.parse((await peer.json()).result.content[0].text);ok(!other.submissionConnected&&!other.connections.runnerConfigured,'another owner cannot see the paired runner');
assert.equal((await heartbeat('stopped')).status,200);status=await data('get_workspace');ok(!status.submissionConnected&&status.connections.runnerState==='stopped','a stopped runner does not appear online');
assert.equal((await ownerRequest('/api/application-agent/pair','DELETE')).status,200);status=await data('get_workspace');ok(!status.submissionConnected&&!status.connections.runnerConfigured,'revoked pairing no longer reports connected');
console.log(JSON.stringify({checks:count,localOnly:true}));
