import {z} from 'zod';
import {DomainError} from './cyber-domain';
import {identity,load,save,response,failure} from './cyber-store';
import {requestAgentStop} from './application-stop';
export async function stopApplicationOwner(request:Request){try{
 const user=await identity(request),origin=request.headers.get('origin');
 if(origin&&origin!==new URL(request.url).origin)throw new DomainError('Cross-origin writes are not allowed.',403);
 if(!request.headers.get('content-type')?.startsWith('application/json'))throw new DomainError('Send JSON.',415);
 const raw=await request.text();if(raw.length>1000)throw new DomainError('Stop request is too large.',413);
 const input=z.object({requestId:z.string().min(1).max(300)}).strict().parse(JSON.parse(raw));
 for(let attempt=0;attempt<3;attempt++){
  const current=await load(user),before=JSON.stringify(current.state.applications),stop=requestAgentStop(current.state,input.requestId);
  if(JSON.stringify(current.state.applications)===before)return response({stop});
  try{await save(user,current.revision,current.state,'stop_application_agent');return response({stop});}catch(error){if(error instanceof DomainError&&error.status===409)continue;throw error;}
 }
 throw new DomainError('Stopping could not be confirmed yet. Reload this card to check its status.',503);
}catch(error){return failure(error);}}
