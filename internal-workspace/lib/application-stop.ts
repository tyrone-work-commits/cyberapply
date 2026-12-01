import {DomainError,record,type ApplicationRequest,type State} from './cyber-domain';

export type AgentStop={at:string;state:'requested'|'stopped';claimId?:string;acknowledgedAt?:string};
export function requestAgentStop(state:State,id:string,at=new Date().toISOString()){
 const item=state.applications?.find(a=>a.id===id);
 if(!item)throw new DomainError('This application is not in your workspace.',404);
 if(item.status==='applied')throw new DomainError('This application has already finished. Stopping cannot withdraw it.',409);
 if(item.agentStop)return item.agentStop;
 const active=item.status==='processing'&&!!item.claim;
 item.agentStop={at,state:active?'requested':'stopped',...(active?{claimId:item.claim!.id}:{})};
 delete item.agentAuthorizedAt;
 if(item.status==='queued')item.status='needs_action';
 // Existing workers understand these exact-session cancellation commands.
 if(active&&item.manualSubmission&&item.manualSubmission.claimId===item.claim!.id){item.manualSubmission.state='cancel_requested';item.manualSubmission.openRequested=false;}
 if(active&&item.verificationHandoff&&item.verificationHandoff.claimId===item.claim!.id)item.verificationHandoff.state='cancelled';
 const capture=item.report?.locationCapture as Record<string,unknown>|undefined;
 if(capture&&['queued','reading'].includes(String(capture.state))){capture.state='failed';capture.message='Stopped by you. No application was restarted.';capture.completedAt=at;}
 record(state,'stop_application_agent',active?'Requested stopping this application’s exact worker. Its outcome and saved materials are retained.':'Stopped further agent work for this application. Its saved materials are retained.','interface',at);
 return item.agentStop;
}
/** An acknowledgment stops work, but is never proof of non-delivery. */
export function acknowledgeAgentStop(item:ApplicationRequest,claimId:string,at=new Date().toISOString()){
 if(!item.agentStop||item.claim?.id!==claimId||item.agentStop.claimId!==claimId)throw new DomainError('This stop does not match the original application worker.',409);
 if(item.agentStop.state==='stopped')return;
 item.agentStop.state='stopped';item.agentStop.acknowledgedAt=at;
 if(item.status!=='applied')item.status='uncertain';
 if(item.manualSubmission&&item.manualSubmission.state!=='confirmed')item.manualSubmission.state='cancelled';
}
