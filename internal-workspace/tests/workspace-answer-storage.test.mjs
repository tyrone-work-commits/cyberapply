import {test} from 'node:test';
import assert from 'node:assert/strict';
import {compileLibrary} from './support/compile-library.mjs';
const dir='.sites-runtime/workspace-answer-storage';
await compileLibrary(dir,['cyber-domain','application-deletion']);
const d=await import('../'+dir+'/cyber-domain.mjs');
const {workspaceStorageJson,expandWorkspaceStorage}=await import('../'+dir+'/employer-questions.mjs');
const {deletionPlan}=await import('../'+dir+'/application-deletion.mjs');
const at='2026-11-30T14:00:00Z',bytes=x=>new TextEncoder().encode(typeof x==='string'?x:JSON.stringify(x)).length;
function fixture(){
 const s=d.emptyState('fictional@example.test');
 s.profile={...s.profile,fullName:'Fictional Applicant',resumeText:'Fictional CV — secure API work. '.repeat(200)};
 const row={id:'remembered',question:'Preferred shift?',fieldType:'combobox',answer:'Day',source:'user',evidence:'Fictional user answer',status:'answered',jobSpecific:false,jobId:'job-0',updatedAt:at,options:['Day','Night']};
 s.accountProfile={fullName:'Fictional Applicant',headline:'Security',targetRole:'Security engineer',completedAt:at,employerQuestions:[row]};
 s.jobs=Array.from({length:190},(_,i)=>({id:'job-'+i,title:'Fictional security role '+i,company:'Fixture employer',location:'Remote',workMode:'Remote',url:'https://employer.example/job/'+i,description:('Fictional vacancy security requirements. '+i+' ').repeat(150),skills:['Python'],sample:false,saved:i===1,disposition:i<10?'apply_requested':'open',createdAt:at}));
 s.attachments=[{id:'original-cv',key:'owners/fictional/original',name:'fictional.txt',type:'text/plain',size:100,createdAt:at,textExtracted:true}];s.selectedCvId='original-cv';
 s.newApplicationAgent={enabled:true,tokenHash:'fixture-hash',issuedAt:at,expiresAt:'2027-12-01T00:00:00Z'};
 const snapshot=Array.from({length:60},(_,i)=>({...row,id:'snapshot-'+i,question:'Previous question '+i,answer:'Fictional saved evidence. '.repeat(45)}));
 s.applications=Array.from({length:10},(_,i)=>({id:'request-'+i,jobId:'job-'+i,draftId:'draft-'+i,draftVersion:1,text:'Fictional draft',candidate:structuredClone(s.profile),applicantProfile:{fullName:s.accountProfile.fullName,employerQuestions:structuredClone(snapshot)},cv:{fileId:'original-cv',name:'fictional.txt',type:'text/plain',size:100},at,status:i===9?'uncertain':'needs_attention',reason:'connection_required',sourceUrl:s.jobs[i].url,agentVersion:2,report:{questions:[{question:'Preferred shift?',field_type:'combobox',options:['Day','Night']}],unresolved:[{question:'Preferred shift?',field_type:'combobox'}],journey:{possible_delivery:i===9}},...(i===9?{result:{at,message:'Outcome unknown'}}:{})}));
 s.drafts=s.applications.map(a=>({id:a.draftId,jobId:a.jobId,text:a.text,status:'draft',version:1,createdAt:at,updatedAt:at}));
 return s;
}
test('large legacy workspace round-trips losslessly within the unchanged D1 row cap',()=>{
 const s=fixture(),before=structuredClone(s);assert.ok(bytes(s)>1_650_000);
 const payload=d.workspacePayload(s);assert.ok(bytes(payload)<d.MAX_WORKSPACE_BYTES);assert.ok(bytes(payload)<bytes(s)/2);
 assert.deepEqual(expandWorkspaceStorage(JSON.parse(payload)),s);assert.deepEqual(s,before);
 assert.deepEqual(JSON.parse(payload).accountProfile.employerQuestions,s.accountProfile.employerQuestions);
 assert.equal(JSON.parse(payload).applications[9].status,'uncertain');
});
test('approve saves the exact answer and continues the same unsent request after storage reload',()=>{
 const original=fixture(),before=structuredClone(original),loaded=d.liveState(JSON.parse(d.workspacePayload(original)));
 const result=d.reduceAction(loaded,d.actionSchema.parse({type:'answer_application_questions',applicationId:'request-0',answers:[{question:'Preferred shift?',value:'Night'}],confirmation:'CONFIRMED',continueAgent:true}),'interface',at);
 const saved=d.liveState(JSON.parse(d.workspacePayload(result.state)));
 assert.equal(saved.applications[0].status,'queued');assert.equal(saved.applications[0].id,'request-0');assert.deepEqual(saved.applications[0].confirmedAnswers,[{question:'Preferred shift?',value:'Night'}]);
 assert.equal(saved.accountProfile.employerQuestions.find(q=>q.question==='Preferred shift?').answer,'Night');
 for(const key of ['profile','attachments','selectedCvId','drafts','newApplicationAgent','jobs'])assert.deepEqual(saved[key],before[key]);
 assert.deepEqual(saved.applications.slice(1),before.applications.slice(1));assert.deepEqual(original,before);
 assert.equal(saved.applications.length,10);assert.equal(saved.applications[0].result,undefined);
});
test('compressed archives/history remain readable and deletion removes only targeted records',()=>{
 const s=fixture();s.applicationArchive={applications:[{...s.applications.pop(),id:'archived'}],drafts:[],at};
 const reloaded=d.liveState(JSON.parse(d.workspacePayload(s)));assert.deepEqual(reloaded,s);
 const deleted=deletionPlan(reloaded,'application','request-1').state;
 assert.ok(!deleted.applications.some(a=>a.id==='request-1'));assert.deepEqual(deleted.applicationArchive,s.applicationArchive);
 assert.deepEqual(deleted.attachments,s.attachments);assert.deepEqual(expandWorkspaceStorage(JSON.parse(d.workspacePayload(deleted))),deleted);
});
test('corrupt compact records fail closed; limits and possible-delivery protection still apply',()=>{
 const s=fixture(),stored=JSON.parse(workspaceStorageJson(s));stored.jobs[0].description.bytes=9_000_000;
 assert.throws(()=>expandWorkspaceStorage(stored),/Invalid compact/);
 const before=structuredClone(s);assert.throws(()=>d.reduceAction(s,{type:'answer_application_questions',applicationId:'request-9',answers:[{question:'Preferred shift?',value:'Night'}],confirmation:'CONFIRMED',continueAgent:true},'interface',at),/known unsent/);assert.deepEqual(s,before);
 const full=d.emptyState();full.profile.resumeText='x'.repeat(d.MAX_WORKSPACE_BYTES);assert.throws(()=>d.workspacePayload(full),e=>e.status===413);
});
