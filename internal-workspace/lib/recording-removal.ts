import {env} from 'cloudflare:workers';
import {z} from 'zod';
import {identity,files,response,failure} from './cyber-store';
import {SAVED_RECORDINGS_ENABLED} from './recording-policy';
import {DomainError} from './cyber-domain';
/** Explicit, owner-scoped, idempotent removal of retired recording objects. */
export async function removeSavedRecordings(request:Request){try{
 const user=await identity(request),prefix=`owners/${encodeURIComponent(user.userId)}/application-recordings/`;
 if(request.method==='GET'){
  const page=await files().list({prefix,limit:1});return response({hasRecordings:page.objects.length>0,recordingEnabled:SAVED_RECORDINGS_ENABLED});
 }
 if(!request.headers.get('content-type')?.startsWith('application/json'))throw new DomainError('Send JSON.',415);
 if(Number(request.headers.get('content-length')||0)>1000){await request.body?.cancel();throw new DomainError('Request too large.',413);}
 const raw=await request.text();if(raw.length>1000)throw new DomainError('Request too large.',413);
 const origin=request.headers.get('origin');if(origin&&origin!==new URL(request.url).origin)throw new DomainError('Cross-origin deletion is not allowed.',403);
 let decoded:unknown;try{decoded=JSON.parse(raw);}catch{throw new DomainError('Invalid JSON.');}
 z.object({confirmation:z.literal('DELETE ALL SAVED RECORDINGS')}).strict().parse(decoded);
 if(!env.DB)throw new DomainError('Recording cleanup is unavailable.',503);
 await env.DB.prepare("UPDATE cyber_private_videos SET state='deleting',updated_at=? WHERE owner_id=? AND state!='deleted'").bind(new Date().toISOString(),user.userId).run();
 let removed=0;
 for(let step=0;step<8;step++){
  const page=await files().list({prefix,limit:1000});
  if(!page.objects.length){
   await env.DB.prepare("UPDATE cyber_private_videos SET state='deleted',title='',company='',last_claim=NULL,claim_at=NULL,updated_at=? WHERE owner_id=?").bind(new Date().toISOString(),user.userId).run();
   return response({complete:true,removed});
  }
  const keys=page.objects.map(o=>o.key);if(keys.some(key=>!key.startsWith(prefix)))throw new DomainError('Unexpected recording path.',409);
  await files().delete(keys);removed+=keys.length;
 }
 return response({complete:false,removed});
}catch(error){return failure(error instanceof z.ZodError?new DomainError('Confirm permanent deletion of all saved recordings.',400):error);}}
