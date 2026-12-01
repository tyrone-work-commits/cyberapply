import{z}from'zod';
import{applicationRenewalWorker}from'./application-agent-server';
import{acknowledgeConnectionRenewal}from'./agent-connection-renewal';
import{activeClaim}from'./application-agent-state';
import{load,save,response,failure}from'./cyber-store';
import{DomainError}from'./cyber-domain';
export async function renewalCheckpoint(request:Request){try{
 const user=await applicationRenewalWorker(request);
 if(!request.headers.get('content-type')?.startsWith('application/json'))throw new DomainError('Send JSON.',415);
 const raw=await request.text();if(raw.length>2000)throw new DomainError('Pause metadata is too large.',413);
 const input=z.object({requestId:z.string().min(1).max(300),claimId:z.string().uuid(),event:z.enum(['poll','paused','resumed']),operationId:z.string().uuid().optional()}).strict().parse(JSON.parse(raw));
 for(let attempt=0;attempt<3;attempt++){
  const current=await load(user),config=current.state.newApplicationAgent;
  if(!config?.enabled||config.tokenHash!==user.agentHash)throw new DomainError('This connection was revoked.',401);
  activeClaim(current.state,input.requestId,input.claimId);
  const before=JSON.stringify(config),reply=acknowledgeConnectionRenewal(current.state,input);
  if(JSON.stringify(config)===before)return response(reply);
  try{await save(user,current.revision,current.state,'agent_renewal_checkpoint');return response(reply);}catch(error){if(error instanceof DomainError&&error.status===409)continue;throw error;}
 }
 throw new DomainError('Pause status could not be confirmed yet. Keep the existing browser open.',503);
}catch(error){return failure(error);}}
