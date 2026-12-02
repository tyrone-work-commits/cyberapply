import assert from 'node:assert/strict';import{randomUUID}from'node:crypto';import{writeFile}from'node:fs/promises';
const base=process.env.CYBER_TEST_BASE;if(!base||!['127.0.0.1','localhost'].includes(new URL(base).hostname))throw Error('Isolated loopback only');
const owner='stop-'+randomUUID(),auth={'oai-authenticated-user-id':owner,'oai-authenticated-user-email':'fictional@example.test'};let current,checks=0;
const eq=(a,b)=>{assert.deepEqual(a,b);checks++;};
async function call(path,{body,headers=auth}={}){const r=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{...headers,...(body&&!(body instanceof FormData)?{'Content-Type':'application/json'}:{})},body:body instanceof FormData?body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(20000)});return{status:r.status,data:await r.json()};}
async function load(){return current=(await call('/api/workspace')).data;}
async function act(action){await load();const r=await call('/api/workspace',{body:{revision:current.revision,action}});eq(r.status,200);current=r.data;}
await load();await act({type:'complete_onboarding',fullName:'Fictional Stop Applicant',headline:'Analyst',targetRole:'Cybersecurity'});
const f=new FormData();f.set('revision',String(current.revision));f.set('file',new File(['Fictional Stop Applicant\nfictional@example.test\nInvestigated security alerts.'],'fictional-cv.txt',{type:'text/plain'}));eq((await call('/api/files',{body:f})).status,200);
const pair=await call('/api/application-agent/pair',{body:{enabled:true,confirmation:'AUTHORIZE_CV_APPLICATIONS'}});eq(pair.status,200);const worker={Authorization:'Bearer '+JSON.parse(pair.data.token).token};
for(let i=0;i<4;i++){const url='https://fixture.example/'+owner+'/'+i;await act({type:'add_job',title:'Fictional role '+i,company:'Isolated Stop Test',location:'Remote',workMode:'Remote',url,description:'No employer is contacted.',skills:[]});await act({type:'decide_job',jobId:current.state.jobs.find(j=>j.url===url).id,decision:'apply'});}
const before=structuredClone((await load()).state),first=before.applications[0],stop=id=>call('/api/applications/stop',{body:{requestId:id}}),cap={profileAnswersVersion:5,manualSubmitVersion:4,verificationHandoffVersion:2,renewalPauseVersion:1,parallelApplicationsVersion:1};
eq((await stop(first.id)).data.stop.state,'stopped');eq((await stop(first.id)).status,200);eq((await load()).state.applications.find(a=>a.id===first.id).status,'needs_action');
const second=(await call('/api/application-agent/claim',{body:cap,headers:worker})).data.task;assert.ok(second&&second.requestId!==first.id);checks++;
eq((await stop(second.requestId)).data.stop.state,'requested');
eq((await call('/api/application-agent/renewal',{headers:worker,body:{requestId:second.requestId,claimId:second.claimId,event:'poll',stopControlVersion:1}})).data.command,'stop');
eq((await call('/api/application-agent/renewal',{headers:worker,body:{requestId:second.requestId,claimId:second.claimId,event:'stopped',stopControlVersion:1}})).status,200);
eq((await load()).state.applications.find(a=>a.id===second.requestId).agentStop.state,'stopped');
const third=(await call('/api/application-agent/claim',{body:cap,headers:worker})).data.task;assert.ok(third);checks++;
const manual={requestId:third.requestId,claimId:third.claimId,id:randomUUID(),event:'ready',browserHealthVersion:1,browserSessionId:randomUUID(),challengeHosts:[],report:{journey:{version:1,possible_delivery:false,continue_click_attempts:0,submit_click_attempts:0,human_submit_observed:0,manual_submit_observed:false},manual_submission:{policy:'user_final_submit',human_submit_observed:0}}};
eq((await call('/api/application-agent/manual-submit',{headers:worker,body:manual})).status,200);eq((await stop(third.requestId)).data.stop.state,'requested');
const ended=await call('/api/application-agent/manual-submit',{headers:worker,body:{...manual,event:'poll'}});eq(ended.status,200);eq(ended.data.session.state,'cancelled');eq(ended.data.session.openRequested,false);
eq((await load()).state.applications.find(a=>a.id===third.requestId).status,'uncertain');
const fourth=(await call('/api/application-agent/claim',{body:cap,headers:worker})).data.task;assert.ok(fourth);checks++;
const handoff={requestId:fourth.requestId,claimId:fourth.claimId,id:randomUUID(),event:'begin',kind:'question',persistent:true,closeReturnsControl:true,questions:['Which of the following best describes you?'],challengeHosts:[]};
eq((await call('/api/application-agent/handoff',{headers:worker,body:handoff})).status,200);eq((await stop(fourth.requestId)).data.stop.state,'requested');
const returned=await call('/api/application-agent/handoff?'+new URLSearchParams({requestId:fourth.requestId,claimId:fourth.claimId}),{headers:worker});eq(returned.status,200);eq(returned.data.handoff.state,'cancelled');
const after=(await load()).state;eq(after.attachments,before.attachments);eq(after.selectedCvId,before.selectedCvId);eq(after.accountProfile,before.accountProfile);eq(after.applications.length,4);for(const a of after.applications){const old=before.applications.find(x=>x.id===a.id);eq(a.cv,old.cv);eq(a.confirmedAnswers,old.confirmedAnswers);}
eq((await call('/api/application-agent/claim',{body:cap,headers:worker})).data.task,null);
await writeFile('.sites-runtime/stop-ui-owner.json',JSON.stringify({auth,ids:after.applications.map(a=>a.id)}));
// Denial checks last: an error response may restart the local workerd emulator.
const other={'oai-authenticated-user-id':'other-'+randomUUID(),'oai-authenticated-user-email':'other@example.test'};eq((await call('/api/applications/stop',{headers:other,body:{requestId:first.id}})).status,404);
eq((await call('/api/applications/stop',{headers:{...auth,Origin:'https://other.example'},body:{requestId:first.id}})).status,403);
console.log('PASS '+checks+' Stop agent HTTP checks; no employer contacted, no real application changed.');
