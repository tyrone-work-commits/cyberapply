import {env} from 'cloudflare:workers';
import {z} from 'zod';
import {files,identity,loadApplicationMedia,response,failure,type Identity,type Snapshot} from './cyber-store';
import {DomainError,type ApplicationRequest,type Job} from './cyber-domain';
import {recordingPrefix,recordingClaimValid,retainedRecordingClaim} from './application-recordings';
import {watchStorageKeys} from './agent-watch-storage';
import {applicationEmployerLink} from './application-employer-link';
import {SAVED_RECORDINGS_ENABLED,RECORDINGS_DISABLED_MESSAGE} from './recording-policy';

export type PrivateVideoRow={owner_id:string;request_id:string;title:string;company:string;last_claim:string|null;claim_at:string|null;created_at:string;updated_at:string;application_deleted:number;state:'saved'|'deleting'|'deleted'};
const idSchema=z.string().min(1).max(300);
const detailsSchema=z.object({action:z.literal('save_details'),id:idSchema,title:z.string().trim().min(1).max(500),company:z.string().trim().min(1).max(300)}).strict();
function db(){if(!env.DB)throw new DomainError('Private video storage is unavailable.',503);return env.DB;}
export const privateVideoRow=(owner:string,id:string)=>db().prepare('SELECT * FROM cyber_private_videos WHERE owner_id=? AND request_id=?').bind(owner,id).first<PrivateVideoRow>();
export async function assertPrivateVideoAvailable(owner:string,id:string){if(!SAVED_RECORDINGS_ENABLED)return null;const row=await privateVideoRow(owner,id);if(row&&(row.application_deleted===1||row.state==='deleting'))throw new DomainError('This private video was deleted or is being deleted.',410);return row;}
/** Preserve the vacancy identity when recording starts, independently of later job/application edits. */
export async function rememberPrivateVideoTitle(user:Identity,id:string,current:Snapshot){
 if(!SAVED_RECORDINGS_ENABLED)return;
 const item=[...(current.state.applications||[]),...(current.state.applicationArchive?.applications||[])].find(a=>a.id===id),job=current.state.jobs.find(j=>j.id===item?.jobId);
 if(!item||!job)return;
 const row=await privateVideoRow(user.userId,id);if(row?.state==='saved'&&row.title&&row.company)return;
 await db().prepare("INSERT INTO cyber_private_videos(owner_id,request_id,title,company,last_claim,claim_at,created_at,updated_at,application_deleted,state) SELECT ?,?,?,?,?,?,?,?,0,'saved' WHERE EXISTS (SELECT 1 FROM cyber_workspaces WHERE owner_id=? AND revision=? AND json_extract(payload,'$.__deleting') IS NULL) ON CONFLICT(owner_id,request_id) DO UPDATE SET state='saved',title=excluded.title,company=excluded.company,last_claim=excluded.last_claim,claim_at=excluded.claim_at,updated_at=excluded.updated_at WHERE cyber_private_videos.application_deleted=0 AND cyber_private_videos.state='deleted'").bind(user.userId,id,job.title,job.company,item.claim?.id||null,item.claim?.at||null,item.at,new Date().toISOString(),user.userId,current.revision).run();
}
export async function privateVideoContext(user:Identity,id:string,library=false,loaded?:Snapshot){
 const current=loaded||await loadApplicationMedia(user,id),row=await assertPrivateVideoAvailable(user.userId,id);
 const item=[...(current.state.applications||[]),...(current.state.applicationArchive?.applications||[])].find(a=>a.id===id&&a.agentVersion===2),job=current.state.jobs.find(j=>j.id===item?.jobId);
 if(!item)throw new DomainError('This application and its recording are no longer available.',404);
 return {current,item,row,claimId:item?(item.claim?.id||null):(row?.last_claim||null),status:item?.agentStop?.state==='stopped'?'stopped':item?.status||'archived',updatedAt:item?.result?.at||row?.updated_at||item?.at||new Date(0).toISOString(),employer:{title:row?.title||job?.title||'Job title unavailable',company:row?.company||job?.company||'Employer unavailable',url:item?applicationEmployerLink(item,job):null}};
}
/** Recover a replaced media claim from server-owned saved history, never caller data. */
async function historicalMediaClaim(user:Identity,item:ApplicationRequest,claimId:string){
 const since=new Date(Date.now()-30*86400000).toISOString();
 // Bound history inspection, and require the same owner, request and vacancy.
 // Existing application/video deletion checks run before and after upload.
 let row=await db().prepare(`SELECT json_extract(payload,'$.claim') AS claim
 FROM (SELECT payload,created_at FROM cyber_workspace_records
 WHERE owner_id=? AND kind IN ('application','archived_application') AND id=? AND created_at>=?
 ORDER BY created_at DESC LIMIT 2000)
 WHERE json_extract(payload,'$.jobId')=? AND json_extract(payload,'$.agentVersion')=2
 AND json_extract(payload,'$.claim.id')=? ORDER BY created_at DESC LIMIT 1`)
 .bind(user.userId,item.id,since,item.jobId,claimId).first<{claim:string}>();
 if(!row)row=await db().prepare(`WITH recent AS (
  SELECT revision,payload FROM cyber_revisions WHERE owner_id=? AND created_at>=? ORDER BY revision DESC LIMIT 2000
 ) SELECT json_extract(application.value,'$.claim') AS claim FROM recent,
 json_each(recent.payload,'$.applications') AS application
 WHERE json_extract(application.value,'$.id')=? AND json_extract(application.value,'$.jobId')=?
 AND json_extract(application.value,'$.agentVersion')=2 AND json_extract(application.value,'$.claim.id')=?
 ORDER BY recent.revision DESC LIMIT 1`).bind(user.userId,since,item.id,item.jobId,claimId).first<{claim:string}>();
 if(!row)return null;
 try{
  const claim=JSON.parse(row.claim) as {id?:string;at?:string};
  return retainedRecordingClaim({},claimId,{claimId:claim.id,startedAt:claim.at});
 }catch{return null;}
}
/** Media-only continuation can finish uploading after record deletion, for the original claim only. */
export async function privateVideoWorkerItem(user:Identity,id:string,loaded:Snapshot,mediaClaimId?:string){
 await assertPrivateVideoAvailable(user.userId,id);
 const item=[...(loaded.state.applications||[]),...(loaded.state.applicationArchive?.applications||[])].find(a=>a.id===id&&a.agentVersion===2);
 if(item){
  if(!mediaClaimId||recordingClaimValid(item,mediaClaimId))return item;
  // Only already-owned footage or server-saved application history admits older
  // media stream. No new form authorization, application state or CV access.
  const prefix=recordingPrefix(user.userId,id)+mediaClaimId;
  const options={prefix,limit:2,include:['customMetadata']};
  const page=await files().list(options);
  const stored=page.objects.find(object=>object.key.startsWith(prefix)&&/^(?:-part-\d{3,16})?\.mp4$/.test(object.key.slice(prefix.length))&&object.customMetadata?.claimId===mediaClaimId);
  const claim=retainedRecordingClaim(item,mediaClaimId,stored?.customMetadata)||await historicalMediaClaim(user,item,mediaClaimId);
  if(!claim)throw new DomainError('This recording is not linked to an owned saved application attempt.',409);
  return {...item,status:'archived' as const,claim};
 }
 throw new DomainError('This application was deleted. Its recording cannot be uploaded again.',410);
}

async function cleanDeletedVideo(owner:string,id:string,budget:{remaining:number}){
 const row=await privateVideoRow(owner,id);if(!row||row.state==='deleted')return true;
 if(row.state!=='deleting')throw new DomainError('Confirm video deletion first.',409);
 if(budget.remaining<2)return false;
 await files().delete(watchStorageKeys(owner,id).all);budget.remaining--;
 while(budget.remaining>0){
  const page=await files().list({prefix:recordingPrefix(owner,id),limit:1000});budget.remaining--;
  if(!page.objects.length){await db().prepare("UPDATE cyber_private_videos SET state='deleted',title='',company='',last_claim=NULL,claim_at=NULL,updated_at=? WHERE owner_id=? AND request_id=? AND state='deleting'").bind(new Date().toISOString(),owner,id).run();return true;}
  if(budget.remaining<1)return false;
  await files().delete(page.objects.map(o=>o.key));budget.remaining--;
 }
 return false;
}

/** Retired separate library: videos are available only from retained applications. */
export async function privateVideos(request:Request){try{
 await identity(request);throw new DomainError('Open Watch recording from an existing application. Videos are deleted with their application.',410);
}catch(error){return failure(error);}}
