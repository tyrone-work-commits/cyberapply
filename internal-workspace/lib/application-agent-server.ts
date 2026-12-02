import {acknowledgeAgentStop} from './application-stop';
import {recoveryCommands,recoveryReportArrived} from './preparation-recovery';
import {beginConnectionRenewal,renewalView,renewalActive} from './agent-connection-renewal';
import {agentConnectionActive} from './agent-connection-policy';
import {assertPrivateVideoAvailable,privateVideoContext,privateVideoWorkerItem,rememberPrivateVideoTitle} from './private-videos';
import {resilientDatabase} from './storage-reads';
import {SAVED_RECORDINGS_ENABLED,RECORDINGS_DISABLED_MESSAGE,discardRecordingBody} from './recording-policy';
import {applicationSyncInfo,synchronizeApplicationProfile,acknowledgeApplicationSync,applicationSyncAllowed} from './application-profile-sync';
import {recoverExpiredBrowserSessions} from './application-browser-recovery-server';
import {canAutomaticallyRecoverBrowser} from './automatic-browser-recovery';
import {manualBrowserHealth,mergeManualReport} from './manual-browser-health';
import {getBrowserWindow,updateBrowserWindow} from './application-browser-window';
import {applicationLiveState} from './application-live-state';
import {desktopNotices} from './desktop-notices';
import {manualSession,manualDisplaySession,closedBeforeSubmit,recoverManualSubmission,restoreLostManualSubmission,restoreOwnerConfirmedUnsent,manualCommand,recordManualProcessingError,retryClosedSubmissionError} from './manual-submission';
import {claimLocationCapture,completeLocationCapture,queueMissingLocationChoices} from './application-choice-capture';
import {locationCapture,employerChoiceLimit,MAX_EMPLOYER_OPTION_LENGTH} from './employer-location-choices';
import {rememberEmployerQuestions} from './employer-questions';
import {recordingPrefix,recordingKey,recordingStatusKey,recordingRange,recordingClaimValid,MAX_RECORDING_SIZE} from './application-recordings';
import {applicationEmployerLink} from './application-employer-link';
import {downloadApplicationRecording} from './recording-download';
import {currentHandoff,handoffCommand,requestCloseReturn,isHumanAgentQuestion,inputHandoffQuestions,RECAPTCHA_HOSTS,RECAPTCHA_QUESTION} from './verification-handoff';
import { env } from 'cloudflare:workers';
import { z } from 'zod';
import { DomainError, record, type State } from './cyber-domain';
import { identity, load, loadApplicationMedia, save, files, response, failure, type Identity } from './cyber-store';
import { activeClaim, claimApplication, completeApplication, renewApplicationClaim, resultDeliverySeen, assertApplicationProfileCurrent, assertApplicationAuthorizationCurrent } from './application-agent-state';
import { runnerPresence, type PresenceRow } from './agent-presence';
import {watchStorageKeys,VIDEO_SLOTS} from './agent-watch-storage';
import { extractResume } from './resume-extraction';
import type {BrowserWindowRow} from './application-browser-window';

const digest=async(value:BufferSource)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',value)),x=>x.toString(16).padStart(2,'0')).join('');
const hash=(token:string)=>digest(new TextEncoder().encode(token));
async function json(request:Request){
  if(!request.headers.get('content-type')?.startsWith('application/json'))throw new DomainError('Send JSON.',415);
  const raw=await request.text();if(raw.length>65_000)throw new DomainError('Agent report is too large.',413);
  try{return JSON.parse(raw);}catch{throw new DomainError('Invalid JSON.');}
}
function sameOrigin(request:Request){const origin=request.headers.get('origin');if(origin&&origin!==new URL(request.url).origin)throw new DomainError('Cross-origin writes are not allowed.',403);}
function presenceDb(){if(!env.DB)throw new DomainError('Background status storage is unavailable.',503);return resilientDatabase(env.DB);}
export async function applicationWorker(request:Request){return worker(request);}
// Renewal metadata retains the same revocation and owner checks as other calls.
export async function applicationRenewalWorker(request:Request){return worker(request);}
async function worker(request:Request){
  const token=request.headers.get('authorization')?.replace(/^Bearer /,'')||'';
  const match=/^ca2\.([A-Za-z0-9_-]+)\.([a-f0-9]{64})$/.exec(token);
  if(!match)throw new DomainError('A new application-agent token is required.',401);
  let owner:string;try{owner=new TextDecoder('utf-8',{fatal:true}).decode(Uint8Array.from(atob(match[1].replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0)));}catch{throw new DomainError('Invalid agent token.',401);}
  if(owner.length>300)throw new DomainError('Invalid agent token.',401);
  // Do not create a workspace from an untrusted token.
  const row=await presenceDb().prepare('SELECT payload FROM cyber_workspaces WHERE owner_id=?').bind(owner).first<{payload:string}>();
  if(!row)throw new DomainError('Agent connection not found.',401);
  const config=JSON.parse(row.payload).newApplicationAgent;
  if(!agentConnectionActive(config)||config.tokenHash!==await hash(token))throw new DomainError('Agent connection was disconnected or replaced.',401);
  return {userId:owner,email:'',displayName:'Application agent',agentHash:await hash(token)};
}
function stillConnected(state:State,user:Identity&{agentHash:string}){
  const config=state.newApplicationAgent;
  if(!agentConnectionActive(config)||config!.tokenHash!==user.agentHash)throw new DomainError('Agent connection was disconnected or replaced.',401);
}
export async function applicationWorkerIdentity(request:Request){const user=await worker(request),current=await load(user);stillConnected(current.state,user);return user;}
async function original(user:Identity&{agentHash:string},requestId:string,claimId:string,allowInspect=false){
  const current=await load(user);stillConnected(current.state,user);
  const item=activeClaim(current.state,requestId,claimId),file=current.state.attachments.find(file=>file.id===item.cv!.fileId)!;
  if(!allowInspect)assertApplicationProfileCurrent(current.state,item);assertApplicationAuthorizationCurrent(current.state,item);
  const object=await files().get(file.key);if(!object)throw new DomainError('The chosen CV file is unavailable.',409);
  const bytes=new Uint8Array(await object.arrayBuffer());if(await digest(bytes)!==item.cvSha256)throw new DomainError('The selected CV content changed.',409);
  let coverBytes:Uint8Array<ArrayBuffer>|undefined;if(item.coverLetter){if(!item.coverLetter.key.startsWith(`owners/${encodeURIComponent(user.userId)}/career/application-letter-`))throw new DomainError('The reviewed cover letter is unavailable.',409);const object=await files().get(item.coverLetter.key);if(!object)throw new DomainError('The reviewed cover letter is unavailable.',409);coverBytes=new Uint8Array(await object.arrayBuffer());if(await digest(coverBytes)!==item.coverLetter.sha256)throw new DomainError('The reviewed cover letter changed. Stop before submitting.',409);}
  const latest=await load(user);stillConnected(latest.state,user);const latestRequest=activeClaim(latest.state,requestId,claimId);if(!allowInspect)assertApplicationProfileCurrent(latest.state,latestRequest);assertApplicationAuthorizationCurrent(latest.state,latestRequest);
  return {current,item,file,bytes,coverBytes};
}
const claimBody=z.object({requestId:z.string().max(300),claimId:z.string().uuid()}).strict();
const resultBody=claimBody.extend({deliveryId:z.string().uuid().optional(),status:z.enum(['applied','needs_attention','uncertain','failed']),message:z.string().trim().min(1).max(1500),receipt:z.string().max(1500).optional(),evidence:z.object({url:z.string().max(2000),text:z.string().trim().min(1).max(3000)}).strict().optional(),report:z.record(z.string(),z.unknown()).optional()}).strict();

export async function manualSubmitOwner(request:Request){try{
 const user=await identity(request),url=new URL(request.url);
 const body=request.method==='POST'?z.object({requestId:z.string().min(1).max(300),id:z.string().uuid(),command:z.enum(['open','cancel','restore','confirm_unsent','report_processing_error','retry_after_error']),openConfirmed:z.boolean().optional(),closedBeforeSubmitConfirmed:z.boolean().optional(),neverSubmittedConfirmed:z.boolean().optional(),retryAfterErrorConfirmed:z.boolean().optional(),keepHidden:z.boolean().optional(),approvedHosts:z.array(z.string().max(100)).max(7).default([])}).strict().parse(await json(request)):null;
 if(body)sameOrigin(request);
 const id=body?.requestId||watchId.parse(url.searchParams.get('requestId'));
 for(let attempt=0;attempt<3;attempt++){
  const current=await load(user),item=current.state.applications?.find(a=>a.id===id);if(!item)throw new DomainError('This application is not in your workspace.',404);
  const health=manualBrowserHealth(user.userId,item,await getBrowserWindow(presenceDb(),user.userId,item.id));
  if(!body)return response({session:manualDisplaySession(item),health});
  let session;
  if(body.command==='retry_after_error'){
   assertApplicationAuthorizationCurrent(current.state,item);
   const file=current.state.attachments.find(f=>f.id===item.cv?.fileId),job=current.state.jobs.find(j=>j.id===item.jobId);
   if(!file||!item.cvSha256||!job||job.source?.availability==='closed')throw new DomainError('The original CV or vacancy is unavailable.',409);
   const object=await files().get(file.key);if(!object||await digest(await object.arrayBuffer())!==item.cvSha256)throw new DomainError('The original CV changed or is unavailable. No new attempt was prepared.',409);
   session=retryClosedSubmissionError(item,body.id,body.retryAfterErrorConfirmed===true,body.neverSubmittedConfirmed===true);
  }else if(body.command==='report_processing_error'){
   if(health.state!=='connected')throw new DomainError('The exact employer browser must be connected to report this error.',409);
   session=recordManualProcessingError(item,body.id,'owner');
  }else if(body.command==='restore'||body.command==='confirm_unsent'){
   if(health.state!=='not_reporting'||!(body.command==='confirm_unsent'?health.canConfirmUnsent:health.canRestore))throw new DomainError('This session is connected or its unsent outcome cannot be established. No application was restarted.',409);
   assertApplicationAuthorizationCurrent(current.state,item);
   const file=current.state.attachments.find(f=>f.id===item.cv?.fileId),job=current.state.jobs.find(j=>j.id===item.jobId);
   if(!file||!item.cvSha256||!job||job.source?.availability==='closed')throw new DomainError('The original CV or vacancy is unavailable.',409);
   const object=await files().get(file.key);if(!object||await digest(await object.arrayBuffer())!==item.cvSha256)throw new DomainError('The original CV changed or is unavailable.',409);
   if(manualBrowserHealth(user.userId,item,await getBrowserWindow(presenceDb(),user.userId,item.id)).state!=='not_reporting')throw new DomainError('The original browser reconnected. Open that exact browser instead.',409);
   session=body.command==='confirm_unsent'?restoreOwnerConfirmedUnsent(item,body.id,body.approvedHosts,body.neverSubmittedConfirmed===true&&body.closedBeforeSubmitConfirmed===true):restoreLostManualSubmission(item,body.id,body.approvedHosts,body.openConfirmed===true&&body.closedBeforeSubmitConfirmed===true);
  }else if(closedBeforeSubmit(item)&&item.manualSubmission?.id===body.id){
   if(body.command==='cancel'){item.manualSubmission.state='cancelled';item.report={...item.report,manual_submission:{...(item.report?.manual_submission as object),recovery_cancelled:true}};item.manualSubmission.updatedAt=new Date().toISOString();session=null;}
   else {
    assertApplicationAuthorizationCurrent(current.state,item);
    const file=current.state.attachments.find(f=>f.id===item.cv?.fileId),job=current.state.jobs.find(j=>j.id===item.jobId);
    if(!file||!item.cvSha256||!job||job.source?.availability==='closed')throw new DomainError('The original CV or vacancy is unavailable. No browser was reopened.',409);
    const object=await files().get(file.key);if(!object||await digest(await object.arrayBuffer())!==item.cvSha256)throw new DomainError('The original CV changed or is unavailable. No browser was reopened.',409);
    session=recoverManualSubmission(item,body.id,body.approvedHosts,body.openConfirmed===true,body.closedBeforeSubmitConfirmed===true);
   }
  }else if(body.command==='cancel'&&health.state==='not_reporting'&&manualSession(item)?.id===body.id){
   item.manualSubmission!.state='cancelled';item.manualSubmission!.openRequested=false;item.status='uncertain';item.report=mergeManualReport(item.report,{manual_submission:{recovery_cancelled:true}});item.result={at:new Date().toISOString(),message:'Stopped waiting for the disconnected browser. The outcome is unverified; no application was restarted.'};session=null;
  }else{
   if(body.command==='open'&&health.state!=='connected')throw new DomainError('This exact application browser is not connected. The runner being online does not restore its old window. No new application was opened.',409);
   session=manualCommand(item,body.id,body.command,body.approvedHosts,body.openConfirmed===true);
  }
  if(body.keepHidden&&item.manualSubmission?.state==='reopening')delete item.manualSubmission.reopenConfirmedAt;
  try{await save(user,current.revision,current.state,'manual_submit_'+body.command);return response({session,health:manualBrowserHealth(user.userId,item,await getBrowserWindow(presenceDb(),user.userId,item.id))});}catch(error){if(error instanceof DomainError&&error.status===409)continue;throw error;}
 }
 throw new DomainError('Browser status changed. Refresh before trying again.',409);
}catch(error){return failure(error);}}

export async function manualSubmitWorker(request:Request){try{
 const user=await worker(request),url=new URL(request.url);
 const body=request.method==='POST'?claimBody.extend({id:z.string().uuid(),event:z.enum(['ready','needs_submit','processing_error','email_verification','poll','closed_before_submit','cancelled','confirmed']),submissionHttpStatus:z.number().int().min(400).max(599).optional(),browserHealthVersion:z.literal(1).optional(),recaptchaReadinessVersion:z.literal(1).optional(),browserSessionId:z.string().uuid().optional(),openedCommandId:z.string().uuid().optional(),openError:z.enum(['window_unavailable','recaptcha_unavailable']).optional(),openPreparation:z.object({commandId:z.string().uuid(),state:z.enum(['loading','ready','not_required','failed'])}).strict().optional(),challengeHosts:z.array(z.string().max(100)).max(7).default([]),evidence:z.object({url:z.string().max(2000),text:z.string().trim().min(1).max(3000)}).strict().optional(),report:z.record(z.string(),z.unknown()).optional()}).strict().parse(await json(request)):null;
 const ids=body||claimBody.parse({requestId:url.searchParams.get('requestId'),claimId:url.searchParams.get('claimId')});
 for(let attempt=0;attempt<3;attempt++){
  const current=await load(user);stillConnected(current.state,user);
  const prior=current.state.applications?.find(a=>a.id===ids.requestId);
  if(prior?.agentStop&&prior.claim?.id===ids.claimId&&prior.manualSubmission?.id===body?.id&&body&&body.event!=='confirmed'){
   const changed=prior.agentStop.state!=='stopped'||!!body.report;
   if(body.report)prior.report=mergeManualReport(prior.report,body.report);
   acknowledgeAgentStop(prior,ids.claimId);
   if(changed){try{await save(user,current.revision,current.state,'application_agent_stopped');}catch(error){if(error instanceof DomainError&&error.status===409)continue;throw error;}}
   return response({session:{...prior.manualSubmission,state:'cancelled',openRequested:false}});
  }
  if(body?.event==='cancelled'&&prior?.claim?.id===ids.claimId&&prior.manualSubmission?.id===body.id&&prior.manualSubmission.state==='cancelled'&&prior.status==='uncertain')return response({session:prior.manualSubmission});
  if(prior?.claim?.id===ids.claimId&&prior.status==='applied'&&prior.manualSubmission?.state==='confirmed'&&prior.manualSubmission.receipt&&(!body||prior.manualSubmission.id===body.id))return response({session:prior.manualSubmission});
  if(body?.event==='closed_before_submit'&&prior?.claim?.id===ids.claimId&&prior.manualSubmission?.id===body.id&&prior.manualSubmission.state==='closed_before_submit'&&closedBeforeSubmit(prior))return response({session:prior.manualSubmission});
  const item=activeClaim(current.state,ids.requestId,ids.claimId,undefined,body?.event==='confirmed');
  if(!body)return response({session:manualSession(item)});
  if(body.challengeHosts.some(host=>!RECAPTCHA_HOSTS.includes(host)))throw new DomainError('Unsupported reCAPTCHA host.',409);
  const now=new Date().toISOString();let h=manualSession(item);
  if(!h){
   if(!['ready','closed_before_submit'].includes(body.event))throw new DomainError('This browser has not reached manual submission.',409);
   assertApplicationProfileCurrent(current.state,item);assertApplicationAuthorizationCurrent(current.state,item);
   const recovery=item.manualSubmission?.state==='reopening'&&item.manualSubmission.claimId===ids.claimId?item.manualSubmission:null;
   const approved=recovery?.approvedHosts||[],mayOpen=!!recovery?.reopenConfirmedAt&&body.challengeHosts.every(host=>approved.includes(host));
   item.manualSubmission={id:body.id,claimId:ids.claimId,state:'ready',at:now,updatedAt:now,challengeHosts:body.challengeHosts,approvedHosts:approved.filter(host=>body.challengeHosts.includes(host)),openRequested:mayOpen,...(recovery?.retryAfterErrorAt?{retryAfterErrorAt:recovery.retryAfterErrorAt}:{}),...(body.browserHealthVersion===1&&body.browserSessionId?{browserHealthVersion:1 as const,browserSessionId:body.browserSessionId}:{}),...(body.recaptchaReadinessVersion===1?{recaptchaReadinessVersion:1 as const}:{})};h=item.manualSubmission;
  }else if(h.id!==body.id)throw new DomainError('Another exact browser owns this submission.',409);
  if(h.browserSessionId&&body.browserSessionId&&h.browserSessionId!==body.browserSessionId)throw new DomainError('This is not the browser that owns this manual session.',409);
  const touchBrowser=async()=>{if(body.browserHealthVersion===1&&body.browserSessionId){
   const event=body.event==='ready'?'ready':['confirmed','cancelled','closed_before_submit'].includes(body.event)?'closed':'poll';
   if(event==='closed'&&!await getBrowserWindow(presenceDb(),user.userId,item.id))await updateBrowserWindow(presenceDb(),user.userId,item,{sessionId:body.browserSessionId,event:'ready'});
   await updateBrowserWindow(presenceDb(),user.userId,item,{sessionId:body.browserSessionId,event});
  }};
  if(body.event==='poll')await touchBrowser();
  const mergedReport=body.report?mergeManualReport(item.report,body.report):item.report;
  const criticalChanged=JSON.stringify(mergedReport?.journey)!==JSON.stringify(item.report?.journey)||JSON.stringify(mergedReport?.manual_submission)!==JSON.stringify(item.report?.manual_submission);
  const newAck=!!body.openedCommandId&&body.openedCommandId===h.openCommandId&&(h.openedCommandId!==body.openedCommandId||h.openError!==body.openError);
  const preparationChanged=!!body.openPreparation&&body.openPreparation.commandId===h.openCommandId&&JSON.stringify(body.openPreparation)!==JSON.stringify(h.openPreparation);
  const pendingOpen=!!h.openCommandId&&h.openedCommandId!==h.openCommandId&&!newAck;
  if(body.event==='poll'&&!h.openRequested&&!newAck&&!preparationChanged&&!criticalChanged&&body.challengeHosts.every(host=>h!.challengeHosts.includes(host)))return response({session:{...h,...(body.browserHealthVersion===1?{openRequested:pendingOpen}: {})}});
  if(preparationChanged)h.openPreparation=body.openPreparation;
  if(newAck){h.openedCommandId=body.openedCommandId;h.openError=body.openError;}
  if((h.openRequested||pendingOpen)&&!h.browserExposedAt)h.browserExposedAt=now;
  if(body.browserHealthVersion===1&&h.openRequested&&!h.openCommandId){h.openCommandId=crypto.randomUUID();h.openRequestedAt=now;}

  h.challengeHosts=[...new Set([...h.challengeHosts,...body.challengeHosts])];h.updatedAt=now;
  if(body.event==='processing_error'&&h.state!=='cancel_requested')recordManualProcessingError(item,body.id,'browser',body.submissionHttpStatus);
  if(body.event==='needs_submit'&&h.state!=='cancel_requested')h.state='needs_submit';
  if(body.event==='email_verification'&&h.state!=='cancel_requested'){h.state='needs_submit';h.verificationStage='email_code';item.result={at:now,message:'The employer is asking for an emailed verification code. Enter it yourself in the same browser and finish its verification. This is not yet an application confirmation; the agent will not read the code or repeat Submit.'};}
  if(['ready','needs_submit'].includes(body.event)&&h.state!=='cancel_requested'&&!h.processingError&&!h.verificationStage)item.result={at:now,message:h.state==='needs_submit'?'The employer asked you to complete reCAPTCHA and resubmit. The agent will not retry. Submit it yourself in the same browser.':'Ready – submit it yourself. Open the CyberApply browser window and press Submit.'};
  if(body.event==='closed_before_submit'){
   const prior=item.report?.journey as Record<string,unknown>|undefined;
   if(item.result?.receipt||item.result?.evidence||h.receipt||prior?.possible_delivery===true||prior?.manual_submit_observed===true||Number(prior?.human_submit_observed)>0||Number(prior?.submit_click_attempts)>0||Number(prior?.continue_click_attempts)>0)throw new DomainError('An earlier action may have delivered data. Check the employer outcome before retrying.',409);
  }
  if(body.report)item.report=mergedReport;
  if(body.event==='confirmed'){
   if(!body.evidence)throw new DomainError('Employer confirmation evidence is required.',409);
   completeApplication(current.state,{requestId:ids.requestId,claimId:ids.claimId,status:'applied',message:'The employer displayed confirmation after you submitted in the CyberApply browser.',receipt:body.evidence.text,evidence:body.evidence,report:item.report});
   h.state='confirmed';h.receipt=body.evidence;
  }else if(body.event==='closed_before_submit'){
   if(h.state==='cancel_requested'){
    h.state='cancelled';item.status='uncertain';item.report={...item.report,manual_submission:{...(item.report?.manual_submission as object),recovery_cancelled:true}};item.result={at:now,message:'Manual submission was cancelled. No application was restarted.'};
   }else{
    h.state='closed_before_submit';item.status='needs_attention';
    if(!closedBeforeSubmit(item))throw new DomainError('Closing this browser does not prove the application is unsent. Check the employer outcome.',409);
    h.approvedHosts=[];h.openRequested=false;item.result={at:now,message:'Ready – submit it yourself. The browser closed before any recorded Continue or Submit. Confirm you closed before submitting to reopen and refill it with your original CV and saved answers.'};
   }
  }else if(body.event==='cancelled'){
   // Closing/cancelling a browser cannot prove that no data reached the employer.
   h.state='cancelled';item.status='uncertain';item.report={...item.report,manual_submission:{...(item.report?.manual_submission as object),recovery_cancelled:true}};item.result={at:now,message:'The manual-submit browser was cancelled or closed. No automatic retry will be made. Check the employer outcome before trying again.'};
  }
  if(body.event!=='poll')await touchBrowser();
  const display={...h,...(body.browserHealthVersion===1?{openRequested:!!h.openCommandId&&h.openedCommandId!==h.openCommandId}:{})};h.openRequested=false;
  try{await save(user,current.revision,current.state,'manual_submit_'+body.event);return response({session:display});}catch(error){if(error instanceof DomainError&&error.status===409)continue;throw error;}
 }
 throw new DomainError('Browser status changed. No employer action was replayed.',409);
}catch(error){return failure(error instanceof z.ZodError?new DomainError('Invalid manual browser update.',400):error);}}

export async function profileSyncOwner(request:Request){try{
 const user=await identity(request),url=new URL(request.url);
 const body=request.method==='POST'?z.object({requestId:z.string().min(1).max(300),claimId:z.string().uuid().optional()}).strict().parse(await json(request)):null;
 if(body)sameOrigin(request);
 if(!body&&url.searchParams.get('all')==='1'){
  const current=await load(user);
  return response({items:Object.fromEntries((current.state.applications||[]).filter(item=>item.applicantProfile&&!['applied','uncertain','failed'].includes(item.status)).map(item=>[item.id,applicationSyncInfo(current.state,item)]))});
 }
 const id=body?.requestId||watchId.parse(url.searchParams.get('requestId'));
 for(let attempt=0;attempt<3;attempt++){
  const current=await load(user),item=current.state.applications?.find(a=>a.id===id);
  if(!item)throw new DomainError('This application is not in your workspace.',404);
  if(!body)return response({sync:applicationSyncInfo(current.state,item)});
  if(body.claimId!==item.claim?.id)throw new DomainError('The application browser changed. Reload this card before synchronizing.',409);
  const sync=synchronizeApplicationProfile(current.state,item);
  record(current.state,'synchronize_application_profile','Synchronized saved information for an existing application; no application was restarted.','interface');
  try{await save(user,current.revision,current.state,'application_profile_sync');return response({sync:applicationSyncInfo(current.state,item),id:sync.id});}catch(error){if(error instanceof DomainError&&error.status===409)continue;throw error;}
 }
 throw new DomainError('Saved information changed while synchronizing. Try again on this card.',409);
}catch(error){return failure(error);}}

export async function profileSyncWorker(request:Request){try{
 const user=await worker(request),url=new URL(request.url);
 const body=request.method==='POST'?claimBody.extend({id:z.string().uuid(),profileSyncVersion:z.literal(1),code:z.enum(['form_needs_answers','form_changed']).optional(),report:z.object({questions:z.array(z.record(z.string(),z.unknown())).max(100),answers:z.array(z.record(z.string(),z.unknown())).max(100),unresolved:z.array(z.record(z.string(),z.unknown())).max(100)}).strict().optional()}).strict().parse(await json(request)):null;
 const ids=body||claimBody.parse({requestId:url.searchParams.get('requestId'),claimId:url.searchParams.get('claimId')});
 for(let attempt=0;attempt<3;attempt++){
  const current=await load(user);stillConnected(current.state,user);const item=activeClaim(current.state,ids.requestId,ids.claimId);
  const h=currentHandoff(item);
  if(!applicationSyncAllowed(item)||!h||h.profileSyncVersion!==1)throw new DomainError('In-place synchronization is unavailable for this exact browser.',409);
  assertApplicationAuthorizationCurrent(current.state,item);
  if(!body)return response({sync:item.profileSync?.state==='pending'?item.profileSync:null,...(item.profileSync?.state==='pending'?{applicantProfile:item.applicantProfile,confirmedAnswers:item.confirmedAnswers||[]}:{})});
  const {applicationProfileChanged}=await import('./application-profile-sync');
  if(applicationProfileChanged(current.state,item))throw new DomainError('Saved answers changed again. Synchronize the newer information before continuing.',409);
  acknowledgeApplicationSync(item,body.id,ids.claimId,body.code);
  if(body.report)item.report={...item.report,...body.report};
  try{await save(user,current.revision,current.state,'application_profile_sync_ack');return response({sync:item.profileSync});}catch(error){if(error instanceof DomainError&&error.status===409)continue;throw error;}
 }
 throw new DomainError('Synchronization changed. No employer action was replayed.',409);
}catch(error){return failure(error);}}

// Same-claim commands contain no cookies, passwords, verification tokens or remote controls.
export async function verificationOwner(request:Request){try{
 const user=await identity(request),url=new URL(request.url);
 const body=request.method==='POST'?z.object({requestId:z.string().min(1).max(300),id:z.string().uuid(),command:z.enum(['open','resume','cancel']),approvedHosts:z.array(z.string().max(100)).max(7).default([])}).strict().parse(await json(request)):null;
 if(body)sameOrigin(request);
 const id=body?.requestId||watchId.parse(url.searchParams.get('requestId'));
 for(let attempt=0;attempt<3;attempt++){
  const current=await loadApplicationMedia(user,id),item=current.state.applications?.find(item=>item.id===id);if(!item)throw new DomainError('This application is not in your workspace.',404);
  if(!body){const h=currentHandoff(item);return response({active:!!h&&['waiting','opening','opened','resuming'].includes(h.state),handoff:h||null});}
  if(body.command!=='cancel')assertApplicationAuthorizationCurrent(current.state,item);
  if(body.command==='resume')assertApplicationProfileCurrent(current.state,item);
  const handoff=handoffCommand(item,body.id,body.command,body.approvedHosts);
  try{await save(user,current.revision,current.state,'verification_handoff_'+body.command);return response({active:!['cancelled'].includes(handoff.state),handoff});}catch(error){if(error instanceof DomainError&&error.status===409)continue;throw error;}
 }
 throw new DomainError('The handoff changed. Refresh its status before trying another command.',409);
}catch(error){return failure(error);}}
export async function verificationWorker(request:Request){try{
 const user=await worker(request),url=new URL(request.url);
 const body=request.method==='POST'?claimBody.extend({id:z.string().uuid(),profileSyncVersion:z.literal(1).optional(),event:z.enum(['begin','opened','return_requested','resumed','cancelled','expired','failed']),persistent:z.literal(true).optional(),closeReturnsControl:z.literal(true).optional(),kind:z.enum(['question','input','recaptcha','challenge']).optional(),phase:z.enum(['before_submit','after_submit']).optional(),questions:z.array(z.string().trim().min(1).max(300)).max(10).optional(),challengeHosts:z.array(z.string().max(100)).max(7).optional(),code:z.enum(['incomplete','window_unavailable','session_changed','connection_lost']).optional()}).strict().parse(await json(request)):null;
 const ids=body||claimBody.parse({requestId:url.searchParams.get('requestId'),claimId:url.searchParams.get('claimId')});
 for(let attempt=0;attempt<3;attempt++){
  const current=await load(user);stillConnected(current.state,user);
  const stopped=current.state.applications?.find(a=>a.id===ids.requestId&&a.claim?.id===ids.claimId&&a.agentStop&&a.verificationHandoff);
  if(stopped){const changed=stopped.agentStop!.state!=='stopped';acknowledgeAgentStop(stopped,ids.claimId);if(changed){try{await save(user,current.revision,current.state,'application_agent_stopped');}catch(error){if(error instanceof DomainError&&error.status===409)continue;throw error;}}return response({handoff:{...stopped.verificationHandoff,state:'cancelled'}});}
  const item=activeClaim(current.state,ids.requestId,ids.claimId);
  if(!body)return response({handoff:currentHandoff(item)});
  if(!['failed','cancelled','expired'].includes(body.event))assertApplicationAuthorizationCurrent(current.state,item);
  if(['resumed','return_requested'].includes(body.event)||body.event==='begin'&&item.verificationHandoff?.id!==body.id)assertApplicationProfileCurrent(current.state,item);
  if(body.event==='begin'){
   const kind=body.kind||'question',hosts=[...new Set(body.challengeHosts||[])].sort(),phase=body.phase||'before_submit';
   const valid=kind==='input'?phase==='before_submit'&&!hosts.length&&inputHandoffQuestions(body.questions||[]):kind==='question'?phase==='before_submit'&&!hosts.length&&!!body.questions?.length&&body.questions.every(isHumanAgentQuestion):kind==='recaptcha'&&body.questions?.length===1&&body.questions[0]===RECAPTCHA_QUESTION&&hosts.every(host=>RECAPTCHA_HOSTS.includes(host));
   if(!valid||body.persistent&&!['question','input'].includes(kind)||body.closeReturnsControl&&(!body.persistent||kind!=='question'))throw new DomainError('Unsupported handoff scope. Use a same-browser form-input handoff or a separately approved manual reCAPTCHA session.',409);
   if(item.verificationHandoff?.id===body.id)return response({handoff:item.verificationHandoff});
   if(item.verificationHandoff?.claimId===ids.claimId&&['cancelled','expired','failed'].includes(item.verificationHandoff.state))throw new DomainError('This browser handoff has ended. No new verification or employer action will be started on this claim.',409);
   if(currentHandoff(item)&&['waiting','opening','opened','resuming'].includes(item.verificationHandoff!.state))throw new DomainError('Another handoff is active for this exact browser.',409);
   const turn=item.verificationHandoff?.claimId===ids.claimId?item.verificationHandoff.turn+1:1;if(turn>8)throw new DomainError('This application reached its bounded verification handoff limit.',409);
   const now=Date.now(),expiresAt=body.persistent?Date.parse(item.claim!.expiresAt):Math.min(Date.parse(item.claim!.expiresAt)-90000,now+240000);if(expiresAt<=now)throw new DomainError('Not enough time remains in this exact claim. No new browser was started.',409);
   item.verificationHandoff={id:body.id,claimId:ids.claimId,turn,state:'waiting',...(body.profileSyncVersion===1?{profileSyncVersion:1 as const}:{}),...(body.persistent?{persistent:true as const}:{}),...(body.closeReturnsControl?{closeReturnsControl:true as const}:{}),kind:kind as 'question'|'input'|'recaptcha',phase,questions:body.questions!,challengeHosts:hosts,approvedHosts:[],at:new Date(now).toISOString(),expiresAt:new Date(expiresAt).toISOString()};
  }else{
   const h=item.verificationHandoff;if(!h||h.id!==body.id||h.claimId!==ids.claimId)throw new DomainError('This handoff does not belong to the current browser claim.',409);
   if(['resumed','cancelled','expired','failed'].includes(h.state))return response({handoff:h});
   if(body.event==='opened'&&!['opening','opened','resuming'].includes(h.state)||body.event==='resumed'&&h.state!=='resuming')throw new DomainError('The browser handoff command changed.',409);
   if(['opened','resumed'].includes(body.event)&&!currentHandoff(item))throw new DomainError('This browser handoff expired.',409);
   if(body.event==='return_requested')requestCloseReturn(item,body.id);else{h.state=body.event;h.code=body.code;h.at=new Date().toISOString();}
   if(h.persistent&&['resumed','failed','cancelled'].includes(h.state))item.claim!.expiresAt=new Date(Date.now()+(h.state==='resumed'?15*60000:120000)).toISOString();
  }
  try{await save(user,current.revision,current.state,'verification_handoff_'+body.event);return response({handoff:item.verificationHandoff});}catch(error){if(error instanceof DomainError&&error.status===409)continue;throw error;}
 }
 throw new DomainError('The exact browser handoff changed. No action was replayed.',409);
}catch(error){return failure(error);}}

export async function pair(request:Request){try{
  const user=await identity(request),current=await load(user),config=current.state.newApplicationAgent;
  if(request.method==='GET'){const presence=config?.enabled?await presenceDb().prepare('SELECT token_hash,state,seen_at FROM cyber_agent_presence WHERE owner_id=?').bind(user.userId).first<PresenceRow>():null;return response({revision:current.revision,connected:agentConnectionActive(config),enabled:config?.enabled||false,expiresAt:null,automaticExpiry:false,lastSeenAt:config?.lastSeenAt,renewal:renewalView(config?.renewal),...runnerPresence(config,presence)});}
  sameOrigin(request);
  if(request.method==='DELETE'){
    delete current.state.newApplicationAgent;
    for(const item of current.state.applications||[])if(item.agentVersion===2&&['queued','processing'].includes(item.status)){item.status=item.status==='processing'?'uncertain':'needs_action';item.result={at:new Date().toISOString(),message:'Agent disconnected. Check any in-progress employer outcome before retrying.'};}
    record(current.state,'disconnect_application_agent','Disconnected the CV application agent.','interface');
    await save(user,current.revision,current.state,'disconnect_application_agent');return response({connected:false,enabled:false});
  }
  const body=z.object({revision:z.number().int().optional(),enabled:z.literal(true),confirmation:z.literal('AUTHORIZE_CV_APPLICATIONS'),renewExisting:z.literal(true).optional(),operationId:z.string().uuid().optional()}).strict().parse(await json(request));
  if(body.revision!==undefined&&body.revision!==current.revision)throw new DomainError('Reload Settings before reconnecting.',409);
  if(body.renewExisting){
    const before=JSON.stringify(config),renewal=beginConnectionRenewal(current.state,body.operationId||crypto.randomUUID());
    if(JSON.stringify(config)!==before){record(current.state,'renew_application_agent','Requested pause–renew–resume with existing application browsers and claims retained.','interface');await save(user,current.revision,current.state,'renew_application_agent');}
    return response({renewed:!!renewal.renewedAt,renewal:renewalView(renewal),expiresAt:null,automaticExpiry:false,connected:agentConnectionActive(config),enabled:true});
  }
  if(current.state.applications?.some(item=>item.agentVersion===2&&item.status==='processing'))throw new DomainError('An application is in progress. Its existing token does not expire. Finish or explicitly cancel the original session before replacing the token; no replacement was made.',409);
  const owner=btoa(String.fromCharCode(...new TextEncoder().encode(user.userId))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
  const token=`ca2.${owner}.${Array.from(crypto.getRandomValues(new Uint8Array(32)),x=>x.toString(16).padStart(2,'0')).join('')}`;
  const at=new Date().toISOString(),expiresAt=null;
  current.state.newApplicationAgent={enabled:true,tokenHash:await hash(token),issuedAt:at,expiresAt};
  record(current.state,'connect_application_agent','Enabled the CV application agent for future Apply swipes.','interface',at);
  await save(user,current.revision,current.state,'connect_application_agent');
  const serviceToken=(env as unknown as Record<string,string|undefined>).APPLICATION_AGENT_SITE_ACCESS;
  // This one-time connection package is returned only to the authenticated owner.
  // Neither credential is written to workspace history or bundled in client code.
  const connection=JSON.stringify({token,site:new URL(request.url).origin,...(serviceToken?{serviceToken}:{})});
  return response({token:connection,expiresAt,connected:true,enabled:true});
}catch(error){return failure(error);}}

export async function restartRecovery(request:Request){try{
 const user=await worker(request),parsed=z.object({version:z.literal(1),computerBootAt:z.string().datetime({offset:true}),runnerStartedAt:z.string().datetime({offset:true})}).strict().safeParse(await json(request));
 if(!parsed.success)throw new DomainError('Invalid browser restart recovery metadata.',400);
 // Compatibility for already-running older workers: startup checks may read
 // this endpoint remains read-only. Safe automatic recovery runs on authenticated heartbeats.
 const current=await load(user);stillConnected(current.state,user);
 return response({restored:0,manualRecoveryRequired:true});
}catch(error){return failure(error);}}

export async function claim(request:Request){try{
  const user=await worker(request);const capability=await json(request);if(capability?.profileAnswersVersion!==5||capability?.manualSubmitVersion!==4||capability?.verificationHandoffVersion!==2)throw new DomainError('Update the browser runner: the filled browser must stay hidden until your explicit Open request. Install the current runner.',409);
  for(let attempt=0;attempt<3;attempt++){
    const current=await load(user);stillConnected(current.state,user);if(renewalActive(current.state.newApplicationAgent?.renewal)||current.state.applications?.some(a=>locationCapture(a.report)?.state==='reading'&&Date.parse(locationCapture(a.report)!.expiresAt)>Date.now()))return response({task:null});const before=JSON.stringify(current.state),item=claimApplication(current.state,undefined,capability?.parallelApplicationsVersion===1);
    if(!item&&JSON.stringify(current.state)===before)return response({task:null});
    current.state.newApplicationAgent!.lastSeenAt=new Date().toISOString();
    let task:unknown=null;
    if(item){
      const file=current.state.attachments.find(file=>file.id===item.cv!.fileId)!,job=current.state.jobs.find(job=>job.id===item.jobId)!;
      try{
        const object=await files().get(file.key);if(!object)throw new Error('missing');
        const bytes=new Uint8Array(await object.arrayBuffer()),extracted=await extractResume(bytes,file.name);
        if(item.coverLetter&&capability?.coverLetterVersion!==1)throw new Error('cover_letter_runner_update');
        item.cvSha256=await digest(bytes);
        if(capability?.renewalPauseVersion===1)item.claim!.renewalPauseVersion=1;
        task={requestId:item.id,claimId:item.claim!.id,...(item.preparationRecovery?.manualSubmitOnly?{manualFinalSubmitOnly:true}:{}),resultDeliveryVersion:1,claimHeartbeatVersion:1,...(item.claim!.renewalPauseVersion===1?{renewalPauseVersion:1}:{}),profileAnswersVersion:5,manualSubmitVersion:4,applicantProfile:item.applicantProfile,job:{id:job.id,title:job.title,company:job.company,description:job.description,url:job.url,applyUrl:job.applyUrl,location:job.location,source:job.source},cv:{id:file.id,name:file.name,type:file.type,sha256:item.cvSha256,text:extracted.text},confirmedAnswers:item.confirmedAnswers||[],...(item.coverLetter?{coverLetter:{text:item.coverLetter.text,name:item.coverLetter.name,type:item.coverLetter.type,sha256:item.coverLetter.sha256,version:item.coverLetter.version}}:{}),expiresAt:item.claim!.expiresAt};
      }catch(error){item.status='needs_attention';item.result={at:new Date().toISOString(),message:error instanceof Error&&error.message==='cover_letter_runner_update'?'Update your browser runner to use the reviewed cover-letter attachment. No employer submission was started.':'The chosen CV or reviewed cover letter could not be read. Check the saved materials before continuing.'};}
    }
    try{await save(user,current.revision,current.state,'application_agent_claim');return response({task});}catch(error){if(error instanceof DomainError&&error.status===409)continue;throw error;}
  }
  throw new DomainError('Workspace is changing. Wait before checking the queue again.',409);
}catch(error){return failure(error);}}
export async function cv(request:Request){try{
  const user=await worker(request),params=new URL(request.url).searchParams,body=claimBody.parse({requestId:params.get('requestId'),claimId:params.get('claimId')});
  const {bytes,file,item,coverBytes}=await original(user,body.requestId,body.claimId);const document=params.get('document');if(document&&document!=='cover_letter')throw new DomainError('Unknown application document.');if(document==='cover_letter'&&!coverBytes)throw new DomainError('No reviewed cover letter is attached.',404);
  return new Response(new Uint8Array(document==='cover_letter'?coverBytes!:bytes).buffer,{headers:{'Content-Type':document==='cover_letter'?item.coverLetter!.type:file.type,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
}catch(error){return failure(error);}}
export async function authorize(request:Request){try{
  const user=await worker(request),body=claimBody.parse(await json(request));
  const current=await load(user),item=activeClaim(current.state,body.requestId,body.claimId);
  // Opening an existing paused form is inspection, not permission to resume or submit.
  const inspect=currentHandoff(item)?.state==='opening';
  await original(user,body.requestId,body.claimId,inspect);return response({authorized:true});
}catch(error){return failure(error);}}
export async function claimHeartbeat(request:Request){try{
 const user=await worker(request),body=claimBody.parse(await json(request));
 for(let attempt=0;attempt<3;attempt++){
  const current=await load(user);stillConnected(current.state,user);
  const changed=renewApplicationClaim(current.state,body.requestId,body.claimId);
  const expiresAt=current.state.applications!.find(item=>item.id===body.requestId)!.claim!.expiresAt;
  if(!changed)return response({received:true,expiresAt});
  try{await save(user,current.revision,current.state,'application_claim_heartbeat');return response({received:true,expiresAt});}catch(error){if(error instanceof DomainError&&error.status===409)continue;throw error;}
 }
 throw new DomainError('Reporting connection is busy. No application was restarted.',409);
}catch(error){return failure(error);}}
export async function result(request:Request){try{
 const user=await worker(request),body=resultBody.parse(await json(request));
 const deliveryHash=body.deliveryId?await digest(new TextEncoder().encode(JSON.stringify(body))):undefined;
 for(let attempt=0;attempt<3;attempt++){
  const current=await load(user);stillConnected(current.state,user);
  const existing=current.state.applications?.find(a=>a.id===body.requestId);
  if(body.deliveryId&&resultDeliverySeen(existing,body.claimId,body.deliveryId,deliveryHash!))return response({recorded:true});
  if(existing?.agentStop&&existing.claim?.id===body.claimId){
   if(body.status==='applied'&&body.receipt&&body.evidence?.text.trim()){
    // Same-claim evidence uses the normal confirmation validation; no browser action.
    completeApplication(current.state,body);
   }else if(body.report){existing.report=mergeManualReport(existing.report,body.report);rememberEmployerQuestions(current.state,existing,body.report,new Date().toISOString());}
   if(existing.agentStop.claimId)acknowledgeAgentStop(existing,body.claimId);
   if(body.deliveryId)existing.claim!.resultDelivery={id:body.deliveryId,hash:deliveryHash!};
   try{await save(user,current.revision,current.state,'application_agent_stopped');return response({recorded:true});}catch(error){if(error instanceof DomainError&&error.status===409)continue;throw error;}
  }
  if(existing?.claim?.id===body.claimId&&existing.status==='applied'&&existing.manualSubmission?.state==='confirmed'&&existing.result?.evidence&&existing.manualSubmission.receipt){
   if(body.report){existing.report=mergeManualReport(existing.report,body.report);existing.report.manual_submission={...(existing.report.manual_submission as object),state:'confirmed'};rememberEmployerQuestions(current.state,existing,body.report,new Date().toISOString());}
   if(body.deliveryId)existing.claim!.resultDelivery={id:body.deliveryId,hash:deliveryHash!};
   if(body.report||body.deliveryId){try{await save(user,current.revision,current.state,'manual_submit_report');}catch(error){if(error instanceof DomainError&&error.status===409)continue;throw error;}}
   return response({recorded:true});
  }
  if(existing?.claim?.id===body.claimId&&existing.manualSubmission?.state==='closed_before_submit'&&closedBeforeSubmit(existing))return response({recorded:true});
  if(existing?.claim?.id===body.claimId&&existing.status==='uncertain'&&existing.manualSubmission?.state==='cancelled')return response({recorded:true});
  // A closing worker may hold a snapshot from before an owner-reported error.
  // Preserve same-attempt delivery evidence just as manual browser polls do.
  const completion=existing?.claim?.id===body.claimId&&existing.manualSubmission&&body.report?{...body,report:mergeManualReport(existing.report,body.report)}:body;
  const completed=completeApplication(current.state,completion);recoveryReportArrived(completed);
  if(body.deliveryId)completed.claim!.resultDelivery={id:body.deliveryId,hash:deliveryHash!};
  queueMissingLocationChoices(current.state,body.requestId);
  try{await save(user,current.revision,current.state,'application_agent_result');return response({recorded:true});}catch(error){if(error instanceof DomainError&&error.status===409)continue;throw error;}
 }
 throw new DomainError('Outcome metadata could not be saved yet. No employer action will be replayed.',503);
}catch(error){return failure(error);}}

// Metadata-only overflow delivery while the exact original claim is still active.
// It never queues, submits, authorizes a form or changes an application outcome.
export async function learnQuestions(request:Request){try{
 const user=await worker(request),parsed=claimBody.extend({questions:z.array(z.object({question:z.string().trim().min(1).max(4000),field_type:z.string().max(50),maxLength:z.number().int().min(0).max(1000000).optional(),options:z.array(z.string().max(MAX_EMPLOYER_OPTION_LENGTH)).max(400).optional(),optionsTruncated:z.boolean().optional(),multiple:z.boolean().optional(),value:z.string().max(20000).optional(),source:z.enum(['cv','cv_and_job','edit_profile','missing']).optional(),evidence:z.string().max(600).optional()}).strict().superRefine((row,ctx)=>{if((row.options?.length||0)>employerChoiceLimit(row.question))ctx.addIssue({code:'custom',message:'Too many employer choices.'});})).max(100)}).strict().safeParse(await json(request));
 if(!parsed.success)throw new DomainError('Invalid employer question choices. Check the question and catalog limits.');
 const body=parsed.data;
 for(let attempt=0;attempt<3;attempt++){
  const current=await load(user);stillConnected(current.state,user);const item=activeClaim(current.state,body.requestId,body.claimId);
  const report:Record<string,unknown>={questions:body.questions,answers:body.questions.filter(row=>row.value!==undefined)};
  rememberEmployerQuestions(current.state,item,report,new Date().toISOString());
  try{await save(user,current.revision,current.state,'application_agent_questions');return response({recorded:true,...report.answerMemory as object});}catch(error){if(error instanceof DomainError&&error.status===409)continue;throw error;}
 }
 throw new DomainError('Questions were not saved. The application outcome is unchanged.',409);
}catch(error){return failure(error);}}

export async function heartbeat(request:Request){try{
 const user=await worker(request),body=z.object({state:z.enum(['checking','running','working','reconnect_required','waiting_for_connection','needs_review','stopped']),recoveryVersion:z.literal(1).optional(),workerId:z.string().uuid().optional()}).strict().parse(await json(request));
 let current=await load(user);stillConnected(current.state,user);
 const at=new Date().toISOString();
 await presenceDb().prepare('INSERT INTO cyber_agent_presence (owner_id,token_hash,state,seen_at) VALUES (?,?,?,?) ON CONFLICT(owner_id) DO UPDATE SET token_hash=excluded.token_hash,state=excluded.state,seen_at=excluded.seen_at').bind(user.userId,user.agentHash,body.state,at).run();
 const rows=await presenceDb().prepare('SELECT * FROM cyber_application_browser_windows WHERE owner_id=? ORDER BY seen_at DESC LIMIT 1000').bind(user.userId).all<import('./application-browser-window').BrowserWindowRow>();
 if(body.state!=='stopped'&&current.state.applications?.some(item=>canAutomaticallyRecoverBrowser(user.userId,item,rows.results.find(row=>row.request_id===item.id)||null))){try{await recoverExpiredBrowserSessions(user,user.agentHash);current=await load(user);}catch{ /* Preserve heartbeat availability; a later check or optional button can retry recovery. */ }}
 const health=Object.fromEntries((current.state.applications||[]).filter(item=>!!manualSession(item)).map(item=>[item.id,manualBrowserHealth(user.userId,item,rows.results.find(row=>row.request_id===item.id)||null)]));
 return response({received:true,at,notices:body.state==='stopped'?[]:desktopNotices(current.state,Date.now(),health),...(body.recoveryVersion===1&&body.workerId&&body.state!=='stopped'?{recoveryChecks:recoveryCommands(current.state.applications||[],body.workerId)}:{})});
}catch(error){return failure(error);}}

// Read-only H.264 video uses a bounded private ring, outside workspace history.
type VideoManifest={claimId:string;streamId:string;mimeCodec:string;oldest:number;latest:number;at:number};
const watchId=z.string().min(1).max(300);
const codec=z.string().regex(/^video\/mp4; codecs="avc1\.[0-9A-Fa-f]{6}"$/);
async function watchItem(user:Identity,id:string){
 const current=await loadApplicationMedia(user,id),item=current.state.applications?.find(item=>item.id===id);
 if(!item)throw new DomainError('This application is not in your workspace.',404);
 return {current,item};
}
async function watchLease(owner:string,id:string){
 const stored=await files().get(watchStorageKeys(owner,id).lease);
 return stored?await stored.json<{expiresAt:number;claimId:string|null;protocol:number}>():null;
}
export async function watchViewer(request:Request){try{
 if(request.method==='POST')z.object({}).strict().parse(await json(request));
 const user=await identity(request),url=new URL(request.url),id=watchId.parse(url.searchParams.get('requestId'));
 const {current,item}=await watchItem(user,id),keys=watchStorageKeys(user.userId,id);await assertPrivateVideoAvailable(user.userId,id);
 const live=applicationLiveState(item),active=live.active;
 if(request.method==='GET'&&url.searchParams.get('part')==='status'){
  const job=current.state.jobs.find(job=>job.id===item.jobId);
  return response({...live,status:item.status,title:job?.title||'Application',company:job?.company||''});
 }
 if(request.method==='POST'){
  sameOrigin(request);
  if(active)await files().put(keys.lease,JSON.stringify({expiresAt:Date.now()+20000,claimId:item.status==='processing'?item.claim?.id:null,protocol:2}));
  else await files().delete(keys.all);
  const job=current.state.jobs.find(job=>job.id===item.jobId);
  return response({...live,status:item.status,title:job?.title||'Application',company:job?.company||''});
 }
 const empty=()=>new Response(null,{status:204,headers:{'Cache-Control':'private, no-store'}});
 if(!active||item.status!=='processing'||live.privateCheck)return empty();
 const lease=await watchLease(user.userId,id);
 if(!lease||lease.expiresAt<=Date.now()||lease.claimId!==item.claim?.id||lease.protocol!==2)return empty();
 const stored=await files().get(keys.manifest),manifest=stored?await stored.json<VideoManifest>():null;
 if(!manifest||manifest.claimId!==item.claim?.id||manifest.at<Date.now()-12000)return empty();
 const part=url.searchParams.get('part')||'manifest';
 if(part==='manifest')return response({streamId:manifest.streamId,mimeCodec:manifest.mimeCodec,oldest:manifest.oldest,latest:manifest.latest,at:manifest.at});
 if(url.searchParams.get('stream')!==manifest.streamId)return empty();
 const sequence=Number(url.searchParams.get('seq'));
 if(part!=='init'&&(part!=='segment'||!Number.isSafeInteger(sequence)||sequence<manifest.oldest||sequence>manifest.latest))return empty();
 const object=await files().get(part==='init'?keys.init:keys.segment(sequence)),meta=object?.customMetadata;
 if(!object||meta?.claimId!==item.claim?.id||meta.streamId!==manifest.streamId||part==='segment'&&meta.sequence!==String(sequence))return empty();
 const latest=await watchItem(user,id),leaseNow=await watchLease(user.userId,id);
 if(latest.item.status!=='processing'||latest.item.claim?.id!==manifest.claimId||!applicationLiveState(latest.item).active||applicationLiveState(latest.item).privateCheck||!leaseNow||leaseNow.expiresAt<=Date.now()||leaseNow.claimId!==manifest.claimId)return empty();
 await assertPrivateVideoAvailable(user.userId,id);
 return new Response(object.body,{headers:{'Content-Type':'video/mp4','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin'}});
}catch(error){return failure(error);}}
export async function watchWorker(request:Request){try{
 if(!request.headers.get('content-type')?.startsWith('application/json'))throw new DomainError('Send JSON.',415);
 if(Number(request.headers.get('content-length')||0)>710000){await request.body?.cancel();throw new DomainError('Video segment is too large.',413);}
 const raw=await request.text();if(raw.length>710000)throw new DomainError('Video segment is too large.',413);
 const user=await worker(request);let input;try{input=JSON.parse(raw);}catch{throw new DomainError('Invalid JSON.');}
 const body=claimBody.extend({protocol:z.number().optional(),video:z.object({streamId:z.string().uuid(),kind:z.enum(['init','segment']),sequence:z.number().int().min(0).max(10000),mimeCodec:codec,data:z.string().min(1).max(700000)}).strict().optional(),stop:z.boolean().optional(),frame:z.string().max(320000).optional()}).strict().parse(input);
 const {current}=await watchItem(user,body.requestId);await assertPrivateVideoAvailable(user.userId,body.requestId);stillConnected(current.state,user);activeClaim(current.state,body.requestId,body.claimId);
 const keys=watchStorageKeys(user.userId,body.requestId);
 if(body.stop){await files().delete(keys.all);return response({watching:false});}
 if(body.protocol!==2)return response({watching:false,upgradeRequired:true});
 const lease=await watchLease(user.userId,body.requestId);
 if(!lease||lease.expiresAt<=Date.now()||lease.claimId!==body.claimId||lease.protocol!==2){await files().delete(keys.all.filter(key=>key!==keys.lease));return response({watching:false});}
 if(body.video){
  if(applicationLiveState(current.state.applications!.find(item=>item.id===body.requestId)!).privateCheck)return response({watching:false});
  const video=body.video;let bytes:Uint8Array;try{bytes=Uint8Array.from(atob(video.data),c=>c.charCodeAt(0));}catch{throw new DomainError('Invalid video segment.');}
  const box=new TextDecoder().decode(bytes.slice(4,8));if(bytes.length<16||bytes.length>500000||(video.kind==='init'?box!=='ftyp':box!=='moof'))throw new DomainError('Invalid fragmented MP4 segment.');
  const latest=await watchItem(user,body.requestId);stillConnected(latest.current.state,user);activeClaim(latest.current.state,body.requestId,body.claimId);
  const currentLease=await watchLease(user.userId,body.requestId);if(!currentLease||currentLease.expiresAt<=Date.now()||currentLease.claimId!==body.claimId||currentLease.protocol!==2)return response({watching:false});
  const now=Date.now(),metadata={claimId:body.claimId,streamId:video.streamId,sequence:String(video.sequence)};
  if(video.kind==='init'){
   if(video.sequence!==0)throw new DomainError('Invalid video initialization.');
   await files().delete(keys.all.filter(key=>key!==keys.lease));
   await files().put(keys.init,bytes,{httpMetadata:{contentType:'video/mp4'},customMetadata:metadata});
   await files().put(keys.manifest,JSON.stringify({claimId:body.claimId,streamId:video.streamId,mimeCodec:video.mimeCodec,oldest:0,latest:-1,at:now} satisfies VideoManifest));
  }else{
   const stored=await files().get(keys.manifest),manifest=stored?await stored.json<VideoManifest>():null;
   if(!manifest||manifest.streamId!==video.streamId||manifest.claimId!==body.claimId||manifest.mimeCodec!==video.mimeCodec)throw new DomainError('The video session changed. Reconnect the viewer.',409);
   if(video.sequence===manifest.latest)return response({watching:true}); // Retry of this read-only media upload.
   if(video.sequence!==manifest.latest+1)throw new DomainError('The video sequence changed. Reconnect the viewer.',409);
   await files().put(keys.segment(video.sequence),bytes,{httpMetadata:{contentType:'video/mp4'},customMetadata:metadata});
   await files().put(keys.manifest,JSON.stringify({...manifest,latest:video.sequence,oldest:Math.max(0,video.sequence-VIDEO_SLOTS+1),at:now}));
  }
 }
 try{const final=await watchItem(user,body.requestId);stillConnected(final.current.state,user);activeClaim(final.current.state,body.requestId,body.claimId);await assertPrivateVideoAvailable(user.userId,body.requestId);}catch(error){await files().delete(keys.all);throw error;}
 return response({watching:true});
}catch(error){return failure(error);}}

function recordingOwnerItem(state:State,id:string){
 const item=[...(state.applications||[]),...(state.applicationArchive?.applications||[])].find(item=>item.id===id&&item.agentVersion===2);
 if(!item)throw new DomainError('This application is not in your workspace.',404);return item;
}
export async function saveRecording(request:Request){
 if(!SAVED_RECORDINGS_ENABLED){try{await discardRecordingBody(request);await worker(request);return response({error:RECORDINGS_DISABLED_MESSAGE,code:'recordings_disabled'},410);}catch(error){return failure(error instanceof z.ZodError?new DomainError('Invalid recording metadata.',400):error);}}
 let writtenKey:string|undefined,cleanupOwner:string|undefined,cleanupRequest:string|undefined;
 try{
  const user=await worker(request),url=new URL(request.url),ids=claimBody.parse({requestId:url.searchParams.get('requestId'),claimId:url.searchParams.get('claimId')});
  const current=await loadApplicationMedia(user,ids.requestId);stillConnected(current.state,user);const item=await privateVideoWorkerItem(user,ids.requestId,current,ids.claimId);
  if(!recordingClaimValid(item,ids.claimId))throw new DomainError('This recording does not match a recent application run.',409);
  await rememberPrivateVideoTitle(user,ids.requestId,current);
  const partValue=url.searchParams.get('part'),part=partValue===null?undefined:z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).parse(partValue);
  if(request.method==='GET'){const stored=await files().head(recordingKey(user.userId,ids.requestId,ids.claimId,part));return response({saved:!!stored,...(stored?{sha256:stored.customMetadata?.sha256}:{})});}
  if(request.headers.get('content-type')!=='video/mp4')throw new DomainError('Send an MP4 recording.',415);
  const size=Number(request.headers.get('content-length')),duration=Number(request.headers.get('x-recording-duration')),checksum=request.headers.get('x-recording-sha256')||'',started=request.headers.get('x-recording-started-at')||'',partial=request.headers.get('x-recording-partial'),reason=request.headers.get('x-recording-reason')||'';
  if(!Number.isSafeInteger(size)||size<16||size>MAX_RECORDING_SIZE)throw new DomainError('Recording must be smaller than 40 MB.',413);
  if(!Number.isFinite(duration)||duration<=0||duration>600.5||!Number.isFinite(Date.parse(started))||Date.parse(started)>Date.now()+60000||Date.parse(started)<Date.parse(item.claim!.at)-60000||!['true','false'].includes(partial||'')||!['','recording_limit','capture_interrupted'].includes(reason)||!/^[a-f0-9]{64}$/.test(checksum))throw new DomainError('Invalid recording metadata.');
  const key=recordingKey(user.userId,ids.requestId,ids.claimId,part),prior=await files().head(key);
  if(prior){if(request.body)await request.body.pipeTo(new WritableStream({write(){}}));if(prior.customMetadata?.sha256!==checksum)throw new DomainError('A different recording is already saved for this run.',409);return response({saved:true,alreadySaved:true});}
  if(!request.body)throw new DomainError('Recording data is missing.');
  let prefix=new Uint8Array(0);
  const validate=new TransformStream<Uint8Array,Uint8Array>({transform(chunk,controller){if(prefix.length<8){const next=new Uint8Array(Math.min(8,prefix.length+chunk.length));next.set(prefix);next.set(chunk.slice(0,8-prefix.length),prefix.length);prefix=next;if(prefix.length===8&&new TextDecoder().decode(prefix.slice(4,8))!=='ftyp')throw Error('Not an MP4 recording.');}controller.enqueue(chunk);},flush(){if(prefix.length<8)throw Error('Incomplete recording.');}});
  const fixed=new FixedLengthStream(size),pipe=request.body.pipeThrough(validate).pipeTo(fixed.writable),digestBytes=Uint8Array.from(checksum.match(/../g)!,value=>parseInt(value,16));
  const writing=files().put(key,fixed.readable,{sha256:digestBytes,onlyIf:{etagDoesNotMatch:'*'},httpMetadata:{contentType:'video/mp4'},customMetadata:{claimId:ids.claimId,...(part===undefined?{}:{part:String(part)}),sha256:checksum,duration:String(duration),startedAt:new Date(started).toISOString(),recordedAt:new Date().toISOString(),partial:partial!,reason}});
  const settled=await Promise.allSettled([pipe,writing]);
  if(settled.some(item=>item.status==='rejected'))throw new DomainError('Recording upload did not finish or its checksum did not match. The application outcome is unchanged.',400);
  const result=settled[1];if(result.status==='fulfilled'&&!result.value){const same=await files().head(key);if(same?.customMetadata?.sha256!==checksum)throw new DomainError('A different recording is already saved for this run.',409);return response({saved:true,alreadySaved:true});}
  writtenKey=key;cleanupOwner=user.userId;cleanupRequest=ids.requestId;
  // Do not leave a video behind if its owner/application was deleted during upload.
  const latest=await loadApplicationMedia(user,ids.requestId);stillConnected(latest.state,user);await privateVideoWorkerItem(user,ids.requestId,latest,ids.claimId);
  writtenKey=undefined;return response({saved:true,attempt:ids.claimId});
 }catch(error){
  if(writtenKey)try{await files().delete(writtenKey);}catch{
   if(error instanceof DomainError&&error.status===410&&cleanupOwner&&cleanupRequest)await presenceDb().prepare('INSERT OR IGNORE INTO cyber_application_media_cleanup(owner_id,request_id,cover_key,created_at) VALUES (?,?,NULL,?)').bind(cleanupOwner,cleanupRequest,new Date().toISOString()).run();
  }
  return failure(error instanceof z.ZodError?new DomainError('Invalid recording metadata.',400):error);
 }
}
export async function recordingViewer(request:Request,library=false){try{
 if(!SAVED_RECORDINGS_ENABLED){await identity(request);throw new DomainError(RECORDINGS_DISABLED_MESSAGE,410);}
 const user=await identity(request);if(library)throw new DomainError('Open Watch recording from an existing application.',410);
 const url=new URL(request.url),id=watchId.parse(url.searchParams.get('requestId')),context=await privateVideoContext(user,id,false),current=context.current;
 if(url.searchParams.get('download')==='1')return await downloadApplicationRecording(request,user,id,library);
 const attempt=url.searchParams.get('attempt');
 if(!attempt){
  const cursor=url.searchParams.get('cursor')||undefined;if(cursor&&cursor.length>2000)throw new DomainError('Invalid recording cursor.');
  const prefix=recordingPrefix(user.userId,id),options={prefix,limit:1000,cursor,include:['customMetadata']};
  // R2 paginates by key, not recording date. Always include the current claim,
  // even when older history fills the first page.
  const currentItem=context;
  const latestOptions={...options,prefix:prefix+(currentItem.claimId||''),limit:100,cursor:undefined};
  const [page,statusObject]=await Promise.all([files().list(options),currentItem.claimId?files().get(recordingStatusKey(user.userId,id,currentItem.claimId)):null]);
  const latestPage=page.truncated&&currentItem.claimId?await files().list(latestOptions):null;
  const objects=[...new Map([...page.objects,...(latestPage?.objects||[])].map(object=>[object.key,object])).values()];
  const media=objects.filter((object):object is NonNullable<typeof object>=>!!object).filter(object=>object.key.startsWith(prefix)&&/^[0-9a-f-]{36}(?:-part-\d{3,16})?\.mp4$/.test(object.key.slice(prefix.length))).map(object=>({attempt:object.customMetadata?.claimId,duration:Number(object.customMetadata?.duration||0),startedAt:object.customMetadata?.startedAt,recordedAt:object.customMetadata?.recordedAt,partial:object.customMetadata?.partial==='true',reason:object.customMetadata?.reason||'',size:object.size,part:object.customMetadata?.part===undefined?null:Number(object.customMetadata.part)})).filter(item=>item.attempt);
  const groups=new Map<string,typeof media>();for(const item of media){const group=groups.get(item.attempt!)||[];group.push(item);groups.set(item.attempt!,group);}
  const items=[...groups].map(([attempt,parts])=>{parts.sort((a,b)=>(a.part??-1)-(b.part??-1));return {attempt,duration:parts.reduce((n,p)=>n+p.duration,0),startedAt:parts[0].startedAt,recordedAt:parts[parts.length-1].recordedAt,partial:parts.some(p=>p.partial),reason:parts.find(p=>p.reason)?.reason||'',size:parts.reduce((n,p)=>n+p.size,0),parts};}).sort((a,b)=>String(b.startedAt).localeCompare(String(a.startedAt)));
  const status=statusObject?await statusObject.json<Record<string,unknown>>():null;
  return response({items,nextCursor:page.truncated?page.cursor:null,status,applicationStatus:currentItem.status,currentAttempt:currentItem.claimId,applicationUpdatedAt:currentItem.updatedAt,employer:currentItem.employer});
 }
 z.string().uuid().parse(attempt);const partValue=url.searchParams.get('part'),part=partValue===null?undefined:z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).parse(partValue);const key=recordingKey(user.userId,id,attempt,part),head=await files().head(key);if(!head)throw new DomainError('No saved recording was found for this run.',404);
 const range=recordingRange(request.headers.get('range'),head.size);
 if(range==='invalid')return new Response(null,{status:416,headers:{'Content-Range':`bytes */${head.size}`,'Cache-Control':'private, no-store'}});
 const object=await files().get(key,range?{range}:undefined);if(!object)throw new DomainError('This recording is no longer available.',404);
 await privateVideoContext(user,id,library);
 const headers=new Headers({'Content-Type':'video/mp4','Content-Length':String(range?range.length:head.size),'Accept-Ranges':'bytes','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin','Content-Disposition':'inline; filename="application-recording.mp4"'});
 if(range)headers.set('Content-Range',`bytes ${range.offset}-${range.offset+range.length-1}/${head.size}`);
 return new Response(request.method==='HEAD'?null:object.body,{status:range?206:200,headers});
}catch(error){return failure(error);}}


// Recording-only progress survives an expired form lease; it cannot alter the job outcome.
export async function recordingStatus(request:Request){try{
 if(!SAVED_RECORDINGS_ENABLED){await discardRecordingBody(request);await worker(request);throw new DomainError(RECORDINGS_DISABLED_MESSAGE,410);}
 const user=await worker(request),body=claimBody.extend({state:z.enum(['capturing','upload_pending','saved','failed','interrupted']),code:z.enum(['','recording_limit','capture_interrupted','no_frames','runner_interrupted','upload_retrying']),parts:z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),partial:z.boolean()}).strict().parse(await json(request));
 const current=await loadApplicationMedia(user,body.requestId);stillConnected(current.state,user);const item=await privateVideoWorkerItem(user,body.requestId,current,body.claimId);
 if(!recordingClaimValid(item,body.claimId))throw new DomainError('This recording does not match an owned application run.',409);
 const key=recordingStatusKey(user.userId,body.requestId,body.claimId);
 await files().put(key,JSON.stringify({state:body.state,code:body.code,parts:body.parts,partial:body.partial,at:new Date().toISOString(),attempt:body.claimId}));
 try{const latest=await loadApplicationMedia(user,body.requestId);stillConnected(latest.state,user);await privateVideoWorkerItem(user,body.requestId,latest,body.claimId);}catch(error){await files().delete(key);throw error;}
 return response({saved:true});
}catch(error){return failure(error instanceof z.ZodError?new DomainError('Invalid recording metadata.',400):error);}}

// Separate read-only leases never authorize an application claim, CV upload or Submit.
export async function locationChoicesClaim(request:Request){try{
 const user=await worker(request);z.object({version:z.literal(1)}).strict().parse(await json(request));
 for(let attempt=0;attempt<3;attempt++){const current=await load(user);stillConnected(current.state,user);const before=JSON.stringify(current.state),task=claimLocationCapture(current.state);if(JSON.stringify(current.state)===before)return response({task});try{await save(user,current.revision,current.state,'claim_location_choice_capture');return response({task});}catch(error){if(error instanceof DomainError&&error.status===409)continue;throw error;}}
 throw new DomainError('Workspace changed. Read-only capture will wait.',409);
}catch(error){return failure(error);}}
export async function locationChoicesResult(request:Request){try{
 const user=await worker(request),body=z.object({applicationId:z.string().min(1).max(300),captureId:z.string().uuid(),code:z.enum(['','unavailable','verification','no_results']),questions:z.array(z.object({question:z.string().min(1).max(1000),field_type:z.enum(['combobox','select']),options:z.array(z.string().min(1).max(MAX_EMPLOYER_OPTION_LENGTH)).max(400),optionsTruncated:z.boolean().optional(),lookupQuery:z.string().max(120).optional(),phoneCountry:z.boolean().optional()}).strict()).max(12)}).strict().parse(await json(request));
 for(let attempt=0;attempt<3;attempt++){const current=await load(user);stillConnected(current.state,user);const message=completeLocationCapture(current.state,body.applicationId,body.captureId,body.questions,body.code);try{await save(user,current.revision,current.state,'complete_location_choice_capture');return response({recorded:true,message});}catch(error){if(error instanceof DomainError&&error.status===409)continue;throw error;}}
 throw new DomainError('Menu metadata was not saved. Application outcome is unchanged.',409);
}catch(error){return failure(error);}}
