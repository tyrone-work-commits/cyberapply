import {DomainError,type ApplicationRequest} from './cyber-domain';
import {claimReportingInterrupted,hasSubmissionEvidence,manualDisplaySession} from './manual-submission';
import {persistentQuestionHandoff} from './verification-handoff';

export type PreparationRecovery={id:string;claimId:string;state:'checking'|'blocked'|'session_recovered'|'report_recovered'|'prepared';at:string;expiresAt:string;message:string;checkedBy:string[];manualSubmitOnly:true;previousMessage?:string;reason?:'connection_expired'};
export function interruptedPreparation(item:ApplicationRequest,now=Date.now()){
 return !item.agentStop&&item.agentVersion===2&&!manualDisplaySession(item)&&!persistentQuestionHandoff(item)&&!hasSubmissionEvidence(item)&&
  (claimReportingInterrupted(item)||item.status==='processing'&&(!Number.isFinite(Date.parse(item.claim?.expiresAt||''))||Date.parse(item.claim!.expiresAt)<=now));
}
/** Only a completed, identified report for this claim establishes no employer writes. */
export function verifiedUnsentPreparation(item:ApplicationRequest){
 const j=item.report?.journey as Record<string,unknown>|undefined;
 return !item.agentStop&&!!item.claim?.resultDelivery&&['needs_attention','failed','uncertain'].includes(item.status)&&!hasSubmissionEvidence(item)&&!item.manualSubmission&&!item.verificationHandoff&&
  j?.version===1&&j.possible_delivery===false&&j.continue_click_attempts===0&&j.submit_click_attempts===0&&j.human_submit_observed===0&&j.manual_submit_observed===false;
}
export function beginPreparationRecovery(item:ApplicationRequest,id:string,claimId:string,at=new Date().toISOString()){
 if(item.preparationRecovery?.id===id)return item.preparationRecovery;
 if(!interruptedPreparation(item,Date.parse(at))||!item.claim||item.claim.id!==claimId)throw new DomainError('This interrupted request changed. Reload its card; no application was restarted.',409);
 if(item.preparationRecovery?.state==='checking'&&Date.parse(item.preparationRecovery.expiresAt)>Date.parse(at))return item.preparationRecovery;
 return item.preparationRecovery={id,claimId,state:'checking',at,expiresAt:new Date(Date.parse(at)+60000).toISOString(),message:'Checking the original browser and encrypted saved report. No employer action is being repeated.',checkedBy:[],manualSubmitOnly:true,previousMessage:item.result?.message};
}
export function recoveryCommands(applications:ApplicationRequest[],workerId:string,now=Date.now()){
 return applications.filter(a=>a.preparationRecovery&&['checking','blocked'].includes(a.preparationRecovery.state)&&Date.parse(a.preparationRecovery.expiresAt)>now&&!a.preparationRecovery.checkedBy.includes(workerId)&&a.claim?.id===a.preparationRecovery.claimId).slice(0,10).map(a=>({requestId:a.id,claimId:a.claim!.id,checkId:a.preparationRecovery!.id,cvId:a.cv?.fileId,cvSha256:a.cvSha256}));
}
export function recoveryReportArrived(item:ApplicationRequest){
 const r=item.preparationRecovery;
 if(r&&r.claimId===item.claim?.id&&['checking','blocked'].includes(r.state)&&item.report){r.state='report_recovered';r.message='The original preparation report was recovered. Review this card for its real next step. Final Submit remains manual.';}
}
export function preparationRecoveryView(item:ApplicationRequest,hasOriginalCv:boolean,now=Date.now()){
 const r=item.preparationRecovery;
 const timedOut=r?.state==='checking'&&Date.parse(r.expiresAt)<=now;
 return {eligible:interruptedPreparation(item,now),recovery:r?{...r,...(timedOut?{state:'blocked' as const,message:'The worker did not confirm an original session or saved report. Keep this request paused until its employer outcome is established.'}:{})}:null,
  canPrepare:hasOriginalCv&&!!r&&r.state==='report_recovered'&&r.claimId===item.claim?.id&&verifiedUnsentPreparation(item),originalCv:item.cv?.name||null};
}
export function prepareRecoveredApplication(item:ApplicationRequest,id:string,claimId:string,at=new Date().toISOString()){
 const r=item.preparationRecovery;
 if(r?.id===id&&r.state==='prepared')return r;
 if(!r||r.id!==id||r.claimId!==claimId||item.claim?.id!==claimId||r.state!=='report_recovered'||!verifiedUnsentPreparation(item))throw new DomainError('Non-submission has not been established for this exact application. No form was restarted.',409);
 item.status='queued';item.agentAuthorizedAt=at;r.state='prepared';r.message='Preparation is queued for this same application with its original CV and saved answers. You must press final Submit yourself.';
 return r;
}
