import {test} from 'node:test';
import assert from 'node:assert/strict';
import {compileLibrary} from './support/compile-library.mjs';
const dir='.sites-runtime/application-stop-tests';
await compileLibrary(dir,['application-stop','application-agent-state','application-progress','automatic-browser-recovery','preparation-recovery']);
const {requestAgentStop,acknowledgeAgentStop}=await import('../'+dir+'/application-stop.mjs');
const {activeClaim,claimApplication,completeApplication}=await import('../'+dir+'/application-agent-state.mjs');
const {applicationProgress}=await import('../'+dir+'/application-progress.mjs');
const {reduceAction}=await import('../'+dir+'/cyber-domain.mjs');
const {interruptedPreparation}=await import('../'+dir+'/preparation-recovery.mjs');
const at=new Date().toISOString(),future=new Date(Date.now()+900000).toISOString();
const fixture=(status='processing')=>({attachments:[{id:'cv'}],profile:{},jobs:[{id:'job',description:'Fictional test vacancy'}],drafts:[],activity:[],accountProfile:{fullName:'Fictional Applicant'},applications:[{id:'request',jobId:'job',agentVersion:2,status,at,reason:'connection_required',cv:{fileId:'cv'},claim:{id:'claim',at,expiresAt:future},agentAuthorizedAt:at,confirmedAnswers:[{question:'Travel?',value:'No'}],candidate:{},applicantProfile:{fullName:'Fictional Applicant'}}]});
test('stopping queued work preserves CV, profile and answers and cannot be claimed or restarted',()=>{
 const s=fixture('queued'),before=structuredClone(s);requestAgentStop(s,'request',at);
 assert.equal(s.applications[0].status,'needs_action');assert.equal(s.applications[0].agentStop.state,'stopped');assert.equal(claimApplication(s,at,true),null);
 assert.deepEqual(s.attachments,before.attachments);assert.deepEqual(s.accountProfile,before.accountProfile);assert.deepEqual(s.applications[0].confirmedAnswers,before.applications[0].confirmedAnswers);
 assert.throws(()=>reduceAction(s,{type:'queue_application_agent',applicationId:'request'},'interface',at),/stopped/);
});
test('active stop is pending until exact worker acknowledges, retains claim, blocks work and is idempotent',()=>{
 const s=fixture(),item=s.applications[0];requestAgentStop(s,'request',at);const before=structuredClone(s);
 assert.equal(item.agentStop.state,'requested');assert.equal(item.status,'processing');assert.throws(()=>activeClaim(s,'request','claim'),/stopped/);
 requestAgentStop(s,'request',at);assert.deepEqual(s,before);assert.throws(()=>acknowledgeAgentStop(item,'other'),/original/);
 acknowledgeAgentStop(item,'claim',at);assert.equal(item.agentStop.state,'stopped');assert.equal(item.status,'uncertain');assert.equal(item.claim.id,'claim');assert.equal(applicationProgress(item).canQueue,false);
});
test('legacy manual and verification sessions receive cancellation without a new browser or Submit',()=>{
 const s=fixture(),item=s.applications[0];item.manualSubmission={id:'manual',claimId:'claim',state:'ready',openRequested:true};item.verificationHandoff={id:'handoff',claimId:'claim',state:'opened'};
 requestAgentStop(s,'request',at);assert.equal(item.manualSubmission.state,'cancel_requested');assert.equal(item.manualSubmission.openRequested,false);assert.equal(item.verificationHandoff.state,'cancelled');
 assert.equal(applicationProgress(item).label,'Stopping agent');assert.equal(applicationProgress(item).canQueue,false);
});
test('stopped uncertain and interrupted work keeps evidence and cannot be recovered automatically',()=>{
 const s=fixture('uncertain'),item=s.applications[0];item.report={journey:{version:1,possible_delivery:true}};const report=structuredClone(item.report);requestAgentStop(s,'request',at);
 assert.equal(item.status,'uncertain');assert.deepEqual(item.report,report);assert.equal(applicationProgress(item).group,'check_outcome');assert.match(applicationProgress(item).description,/unverified/);assert.equal(interruptedPreparation(item),false);
});
test('completed applications cannot be stopped, and missing IDs cannot affect other records',()=>{
 for(const [s,id,pattern] of [[fixture('applied'),'request',/finished/],[fixture(),'other',/workspace/]]){const before=structuredClone(s);assert.throws(()=>requestAgentStop(s,id,at),pattern);assert.deepEqual(s,before);}
});
test('new same-claim employer evidence after stopping can confirm outcome without restarting the form',()=>{
 const s=fixture(),item=s.applications[0];requestAgentStop(s,'request',at);acknowledgeAgentStop(item,'claim',at);
 assert.throws(()=>completeApplication(s,{requestId:'request',claimId:'wrong',status:'applied',message:'Unrelated',receipt:'Thank you',evidence:{url:'https://employer.example/confirmation',text:'Thank you'}}),/stopped/);
 assert.throws(()=>completeApplication(s,{requestId:'request',claimId:'claim',status:'applied',message:'Confirmed',receipt:'',evidence:{url:'https://employer.example/confirmation',text:'Thank you'}}),/confirmation/);
 completeApplication(s,{requestId:'request',claimId:'claim',status:'applied',message:'Confirmed',receipt:'Thank you for applying',evidence:{url:'https://employer.example/confirmation',text:'Thank you for applying'}},at);
 assert.equal(item.status,'applied');assert.equal(applicationProgress(item).label,'Applied');assert.equal(item.agentStop.state,'stopped');
});
