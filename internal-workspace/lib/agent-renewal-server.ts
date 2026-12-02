import{z}from'zod';
import{applicationRenewalWorker}from'./application-agent-server';
import{acknowledgeConnectionRenewal}from'./agent-connection-renewal';
import{acknowledgeAgentStop}from'./application-stop';
import{activeClaim}from'./application-agent-state';
import{load,save,response,failure}from'./cyber-store';
import{DomainError}from'./cyber-domain';
export async function renewalCheckpoint(request:Request){try{
 const user=await applicationRenewalWorker(request);
 if(!request.headers.get('content-type')?.startsWith('application/json'))throw new DomainError('Send JSON.',415);
 const raw=await request.text();if(raw.length>2000)throw new DomainError('Pause metadata is too large.',413);
 const input=z.object({requestId:z.string().min(1).max(300),claimId:z.string().uuid(),event:z.enum(['poll','paused','resumed','stopped']),operationId:z.string().uuid().optional(),stopControlVersion:z.literal(1).optional()}).strict().parse(JSON.parse(raw));
 for(let attempt=0;attempt<3;attempt++){
  const current=await load(user),config=current.state.newApplicationAgent;
  if(!config?.enabled||config.tokenHash!==user.agentHash)throw new DomainError('This connection was revoked.',401);
  const item=current.state.applications?.find(a=>a.id===input.requestId&&a.claim?.id===input.claimId);
  if(item?.agentStop){
   if(input.stopControlVersion!==1)throw new DomainError('You stopped this application’s agent. End this exact worker without replaying any action.',409);
   if(input.event==='stopped'&&item.agentStop.state!=='stopped'){acknowledgeAgentStop(item,input.claimId);try{await save(user,current.revision,current.state,'application_agent_stopped');}catch(error){if(error instanceof DomainError&&error.status===409)continue;throw error;}}
   return response({command:'stop'});
  }
  if(input.event==='stopped')throw new DomainError('No matching stop was requested.',409);
  activeClaim(current.state,input.requestId,input.claimId);
  const before=JSON.stringify(config),reply=acknowledgeConnectionRenewal(current.state,{...input,event:input.event as 'poll'|'paused'|'resumed'});
  if(JSON.stringify(config)===before)return response(reply);
  try{await save(user,current.revision,current.state,'agent_renewal_checkpoint');return response(reply);}catch(error){if(error instanceof DomainError&&error.status===409)continue;throw error;}
 }
 throw new DomainError('Pause status could not be confirmed yet. Keep the existing browser open.',503);
}catch(error){return failure(error);}}
