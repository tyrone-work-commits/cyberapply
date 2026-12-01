import {z} from 'zod';
import {applicationWorker} from './application-agent-server';
import {identity,load,save,files,response,failure} from './cyber-store';
import {DomainError,record} from './cyber-domain';
import {beginPreparationRecovery,preparationRecoveryView,prepareRecoveredApplication,interruptedPreparation,recoveryReportArrived} from './preparation-recovery';
import {hasSubmissionEvidence} from './manual-submission';
const ids=z.object({requestId:z.string().min(1).max(300),claimId:z.string().uuid(),checkId:z.string().uuid()});
const digest=async(raw:BufferSource)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',raw)),x=>x.toString(16).padStart(2,'0')).join('');
async function body(request:Request){if(!request.headers.get('content-type')?.startsWith('application/json'))throw new DomainError('Send JSON.',415);const raw=await request.text();if(raw.length>2000)throw new DomainError('Recovery request is too large.',413);try{return JSON.parse(raw);}catch{throw new DomainError('Invalid recovery request.');}}
export async function ownerPreparationRecovery(request:Request){try{
 const user=await identity(request),url=new URL(request.url);
 const input=request.method==='POST'?ids.extend({command:z.enum(['check','prepare']),confirmation:z.literal('PREPARE_ORIGINAL_UNSENT_APPLICATION').optional()}).strict().parse(await body(request)):null;
 if(input){const origin=request.headers.get('origin');if(origin&&origin!==url.origin)throw new DomainError('Cross-origin writes are not allowed.',403);}
 const id=input?.requestId||z.string().min(1).max(300).parse(url.searchParams.get('requestId'));
 for(let attempt=0;attempt<3;attempt++){
  const current=await load(user),item=current.state.applications?.find(a=>a.id===id);if(!item)throw new DomainError('This application is not in your workspace.',404);
  const file=current.state.attachments.find(f=>f.id===item.cv?.fileId);
  if(!input)return response(preparationRecoveryView(item,!!file));
  const before=JSON.stringify(item);
  if(input.command==='check'){
   const recovery=beginPreparationRecovery(item,input.checkId,input.claimId);
   if(recovery.state==='checking'&&(!current.state.newApplicationAgent?.enabled||Date.parse(current.state.newApplicationAgent.expiresAt)<=Date.now())){recovery.state='blocked';recovery.reason='connection_expired';recovery.expiresAt=new Date().toISOString();recovery.message='The application agent connection is expired or disconnected. Check Agent settings before trying recovery again. The original CV, saved answers and submission outcome are unchanged; no form was restarted.';}
  }
  else{
   if(input.confirmation!=='PREPARE_ORIGINAL_UNSENT_APPLICATION')throw new DomainError('Confirm preparation with the original CV and saved answers; final Submit stays manual.',409);
   if(item.preparationRecovery?.id===input.checkId&&item.preparationRecovery.state==='prepared')return response(preparationRecoveryView(item,!!file));
   if(!file||!item.cvSha256)throw new DomainError('The original CV is unavailable. No different CV was selected.',409);
   const stored=await files().get(file.key);if(!stored||await digest(await stored.arrayBuffer())!==item.cvSha256)throw new DomainError('The original CV changed or is unavailable. No preparation was queued.',409);
   if(!current.state.newApplicationAgent?.enabled||Date.parse(current.state.newApplicationAgent.expiresAt)<=Date.now())throw new DomainError('Connect the application agent in Settings before preparing again.',409);
   if(current.state.applications?.some(other=>other.id!==item.id&&(other.jobId===item.jobId||other.sourceUrl===item.sourceUrl)))throw new DomainError('Another saved request exists for this vacancy. No duplicate preparation was queued.',409);
   prepareRecoveredApplication(item,input.checkId,input.claimId);
  }
  if(JSON.stringify(item)===before)return response(preparationRecoveryView(item,!!file));
  record(current.state,input.command==='check'?'check_preparation_recovery':'prepare_verified_unsent','Checked original application recovery; final Submit stays manual.','interface');
  try{await save(user,current.revision,current.state,'preparation_recovery_'+input.command);return response(preparationRecoveryView(item,!!file));}catch(error){if(error instanceof DomainError&&error.status===409)continue;throw error;}
 }
 throw new DomainError('Recovery status changed. Check this card again; no employer action was repeated.',409);
}catch(error){return failure(error);}}

export async function workerPreparationRecovery(request:Request){try{
 const user=await applicationWorker(request),input=ids.extend({workerId:z.string().uuid(),outcome:z.enum(['active','report_recovered','report_pending','not_found']),sessionId:z.string().uuid().optional(),cvId:z.string().max(300).optional(),cvSha256:z.string().regex(/^[a-f0-9]{64}$/).optional()}).strict().parse(await body(request));
 for(let attempt=0;attempt<3;attempt++){
  const current=await load(user),item=current.state.applications?.find(a=>a.id===input.requestId),r=item?.preparationRecovery;
  if(!item||!r||r.id!==input.checkId||r.claimId!==input.claimId||item.claim?.id!==input.claimId)throw new DomainError('This recovery check or original claim changed. No form was restarted.',409);
  if(['session_recovered','report_recovered','prepared'].includes(r.state))return response({recorded:true});
  if(Date.parse(r.expiresAt)<=Date.now())throw new DomainError('This recovery check expired; check again from its card.',409);
  if(r.checkedBy.includes(input.workerId))return response({recorded:true});
  const before=JSON.stringify(item);
  if(item.report&&item.claim?.resultDelivery)recoveryReportArrived(item);
  else if(input.outcome==='active'){
   if(!interruptedPreparation(item)||hasSubmissionEvidence(item)||!input.sessionId||input.cvId!==item.cv?.fileId||input.cvSha256!==item.cvSha256||!current.state.attachments.some(f=>f.id===item.cv?.fileId))throw new DomainError('The original browser or CV could not be matched. No new form was opened.',409);
   // This is a live worker's exact in-memory page, never a replacement claim.
   item.status='processing';item.claim.expiresAt=new Date(Date.now()+15*60000).toISOString();r.state='session_recovered';r.message='The worker recovered the same original browser. It will continue preparation; final Submit is yours.';item.result={at:new Date().toISOString(),message:r.message};
  }else if(input.outcome==='report_pending'){r.message='The original report is saved privately on your computer. Waiting for CyberApply to acknowledge it; no employer action will be replayed.';}
  else{r.state='blocked';r.message='No original browser or saved report was found by this worker. The employer outcome is unknown. Keep this request paused; a missing email does not prove non-submission.';}
  if(input.outcome!=='report_pending')r.checkedBy=[...new Set([...r.checkedBy,input.workerId])].slice(0,20);
  if(JSON.stringify(item)===before)return response({recorded:true});
  try{await save(user,current.revision,current.state,'preparation_recovery_result');return response({recorded:true});}catch(error){if(error instanceof DomainError&&error.status===409)continue;throw error;}
 }
 throw new DomainError('Recovery result could not be saved yet.',503);
}catch(error){return failure(error);}}
