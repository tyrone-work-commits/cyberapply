import {watchStorageKeys} from './agent-watch-storage';
import {recordingPrefix} from './application-recordings';
export type ApplicationCleanupRow={request_id:string;cover_key:string|null};
type CleanupStore={rows:()=>Promise<ApplicationCleanupRow[]>;complete:(id:string)=>Promise<void>;count:()=>Promise<number>};
type CleanupBucket={delete:(keys:string[])=>Promise<unknown>;list:(options:{prefix:string;limit:number})=>Promise<{objects:{key:string}[]}>};
/** Idempotent private-media cleanup after the guarded record deletion commits.
 * Pending rows survive storage errors, response loss and bounded request budgets.
 * Never reads CVs, restores application records or interacts with an employer.
 */
export async function cleanApplicationMedia(owner:string,store:CleanupStore,bucket:CleanupBucket,budget=12){
 let remaining=budget;
 try{for(const row of await store.rows()){
  if(remaining<3)break;
  const keys=watchStorageKeys(owner,row.request_id).all;
  if(row.cover_key?.startsWith(`owners/${encodeURIComponent(owner)}/career/application-letter-`))keys.push(row.cover_key);
  await bucket.delete(keys);remaining--;
  // Remove every recording checkpoint, with a durable bounded continuation.
  let empty=false;
  while(remaining>0){
   const prefix=recordingPrefix(owner,row.request_id);
   const page=await bucket.list({prefix,limit:1000});remaining--;
   if(!page.objects.length){empty=true;break;}
   if(page.objects.some(object=>!object.key.startsWith(prefix)))break;
   if(remaining<1)break;
   await bucket.delete(page.objects.map(o=>o.key));remaining--;
  }
  if(!empty)break;
  await store.complete(row.request_id);
 }}catch{/* Keep the committed records deleted and the cleanup row recoverable. */}
 return {cleanupPending:await store.count()};
}
