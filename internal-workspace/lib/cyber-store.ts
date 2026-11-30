import {cleanApplicationMedia,type ApplicationCleanupRow} from './application-media-cleanup';
import {automaticallySynchronizeApplications} from './application-profile-sync';
import {queueLocationCapture,queueMissingLocationChoices} from './application-choice-capture';
import {enrichJob} from './job-extraction';
import {configuredSearch} from './job-source-preferences';
import { env } from 'cloudflare:workers';
import { getChatGPTUser } from '@/app/chatgpt-auth';
import { actionSchema, emptyState, liveState, retireLocalAgent, DomainError, reduceAction, record, type State, type Activity, type Attachment } from './cyber-domain';
import { deletionPlan, deletionHistoryExpression, type DeletionScope } from './application-deletion';
import { extractCandidateFacts } from './candidate-facts';
import { extractResume } from './resume-extraction';
import { discover, mergeDiscovery } from './job-discovery';
import { defaultSearch } from './job-catalog';
import {fetchEmployerQuestions,mergeEmployerQuestionChoices,mergeApplicationQuestionChoices} from './employer-question-options';
import { liveSearchCooldown, type SearchCooldown } from './search-cooldown';
import {migrateWorkspaceRecords,readWorkspaceRecordState,prepareWorkspaceRecordWrite,deleteWorkspaceRecordStatements} from './workspace-record-store';

export type Identity = { userId: string; email: string; displayName: string };
export type Snapshot = { revision: number; updatedAt: string; state: State; searchCooldown:SearchCooldown };
class SearchCooldownError extends DomainError {
  constructor(public cooldown:SearchCooldown){super('Live search is temporarily paused. Your last results are saved.',429);}
}
function db() { if (!env.DB) throw new DomainError('Workspace storage is unavailable.', 503); return env.DB; }
export function workspaceIdentity(user: Identity, mode: unknown): Identity {
  if (mode === 'demo') throw new DomainError('This workspace is no longer available. Open your own workspace.', 410);
  if (mode !== undefined && mode !== null && mode !== 'personal') throw new DomainError('Unknown workspace.');
  return user;
}
export async function identity(request?: Request): Promise<Identity> { const user = await getChatGPTUser(); if (!user) throw new DomainError('Sign in with ChatGPT to access your private workspace.', 401); return workspaceIdentity(user,request?new URL(request.url).searchParams.get('mode'):undefined); }
export async function load(user: Identity): Promise<Snapshot> {
  const now = new Date().toISOString();
  await db().prepare('INSERT OR IGNORE INTO cyber_workspaces (owner_id,revision,payload,write_token,updated_at) VALUES (?,0,?,?,?)').bind(user.userId, JSON.stringify(emptyState(user.email)), crypto.randomUUID(), now).run();
  let row = await db().prepare('SELECT revision,payload,updated_at FROM cyber_workspaces WHERE owner_id=?').bind(user.userId).first<{revision:number;payload:string;updated_at:string}>();
  if (!row) throw new DomainError('Workspace could not be loaded.', 503);
  const stored=JSON.parse(row.payload);
  if(stored.__deleting===true)throw new DomainError('Your CyberApply account deletion is in progress. Open Account to retry cleanup.',409);
  row=await migrateWorkspaceRecords(db(),user.userId,row);
  if(JSON.parse(row.payload).__deleting===true)throw new DomainError('Your CyberApply account deletion is in progress. Open Account to retry cleanup.',409);
  const state=retireLocalAgent(await readWorkspaceRecordState(db(),user.userId,row.payload));state.jobs=state.jobs.map(job=>job.extracted?job:enrichJob(job));
  return {revision:row.revision, updatedAt:row.updated_at, state, searchCooldown:liveSearchCooldown(state.discovery?.lastSearch.at)};
}
export async function save(user: Identity, expected: number, state: State, action: string): Promise<Snapshot> {
  if (!Number.isSafeInteger(expected) || expected < 0) throw new DomainError('A current workspace revision is required.');
  state.jobs=state.jobs.map(job=>job.extracted?job:enrichJob(job));
  const previous=await db().prepare('SELECT payload FROM cyber_workspaces WHERE owner_id=? AND revision=?').bind(user.userId,expected).first<{payload:string}>();
  if(!previous)throw new DomainError('Your workspace changed. Reload before saving; your previous records are safe.',409);
  const revision = expected + 1, at = new Date().toISOString(), token = crypto.randomUUID();
  if(automaticallySynchronizeApplications(state,at))record(state,'automatic_application_profile_sync','Automatically synchronized prepared answers with saved profile/library changes; original CVs and application sessions retained.','interface',at);
  const {payload,statements}=await prepareWorkspaceRecordWrite(db(),user.userId,state,revision,previous.payload,token,at);
  const results = await db().batch([
    db().prepare("UPDATE cyber_workspaces SET payload=?,revision=?,write_token=?,updated_at=? WHERE owner_id=? AND revision=? AND json_extract(payload,'$.__deleting') IS NULL").bind(payload,revision,token,at,user.userId,expected),
    ...statements,
    db().prepare('INSERT INTO cyber_revisions (owner_id,revision,payload,action,created_at) SELECT ?,?,?,?,? WHERE EXISTS (SELECT 1 FROM cyber_workspaces WHERE owner_id=? AND write_token=?)').bind(user.userId,revision,payload,action,at,user.userId,token),
  ]);
  if (results[0].meta.changes !== 1) throw new DomainError('Your workspace changed in another window or tool. Reload before trying again; your previous work is safe.', 409);
  return {revision,updatedAt:at,state,searchCooldown:liveSearchCooldown(state.discovery?.lastSearch.at)};
}
export async function act(user: Identity, expected: number, input: unknown, source: Activity['source']) {
  const parsed = actionSchema.safeParse(input);
  if (!parsed.success) throw new DomainError(parsed.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; '));
  if(parsed.data.type==='save_profile')throw new DomainError('The old Candidate Facts editor and manual review have been permanently retired. Use Edit Profile for personal details and CV review for your chosen file.',410);
  const current = await load(user);
  if (current.revision !== expected) throw new DomainError('Your workspace changed. Reload before saving.', 409);
  const result = reduceAction(current.state, parsed.data, source);
  return {...await save(user, expected, result.state, parsed.data.type),message:result.message};
}

export async function refreshEmployerQuestionChoices(user:Identity,expected:number,questionId:string){
 const current=await load(user);
 if(current.revision!==expected)throw new DomainError('Your workspace changed. Reload before refreshing choices.',409);
 const question=current.state.accountProfile?.employerQuestions?.find(q=>q.id===questionId);
 const job=current.state.jobs.find(j=>j.id===question?.jobId);
 if(!question||!job)throw new DomainError('The original question and vacancy are no longer available.',404);
 const rows=await fetchEmployerQuestions(job);
 const message=mergeEmployerQuestionChoices(current.state,questionId,rows,new Date().toISOString());
 return {...await save(user,expected,current.state,'refresh_employer_question_choices'),message};
}

export async function refreshApplicationQuestionChoices(user:Identity,expected:number,applicationId:string){
 const initial=await load(user);
 if(expected>initial.revision)throw new DomainError('Reload your workspace before refreshing choices.',409);
 const original=initial.state.applications?.find(a=>a.id===applicationId),job=initial.state.jobs.find(j=>j.id===original?.jobId);
 if(!original||!job)throw new DomainError('The original application and vacancy are no longer available.',404);
 if(original.status==='processing')throw new DomainError('Wait for the active agent report before refreshing choices.',409);
 const rows=await fetchEmployerQuestions(job);
 // The request contains no applicant answers. Merge only newly read metadata
 // into the latest owner record, so heartbeat/menu updates cannot erase edits
 // or force a full-page reload of the user's unsaved answer form.
 for(let attempt=0;attempt<3;attempt++){
  const current=await load(user),application=current.state.applications?.find(a=>a.id===applicationId),latestJob=current.state.jobs.find(j=>j.id===application?.jobId);
  if(!application||!latestJob)throw new DomainError('The original application and vacancy are no longer available.',404);
  if(application.jobId!==original.jobId||JSON.stringify(latestJob.source)!==JSON.stringify(job.source))throw new DomainError('This vacancy source changed. Reload before reading its menus.',409);
  if(application.status==='processing')throw new DomainError('Wait for the active agent report before refreshing choices.',409);
  if(Date.now()-Date.parse(String(application.report?.optionsRefreshedAt||''))<15000)throw new DomainError('These employer choices were just refreshed. Wait a few seconds before checking again.',429);
  const at=new Date().toISOString();let message=mergeApplicationQuestionChoices(current.state,applicationId,rows,at);
  if(queueMissingLocationChoices(current.state,applicationId,at,true))message+=' The background agent will read the missing employer menus without restarting this application.';
  application.report={...application.report,optionsRefreshedAt:at};
  try{return {...await save(user,current.revision,current.state,'refresh_application_question_choices'),message};}
  catch(error){if(error instanceof DomainError&&error.status===409&&attempt<2)continue;throw error;}
 }
 throw new DomainError('The employer choices could not be saved. Your answers remain unchanged.',409);
}

export async function applicationCleanupStatus(user:Identity){
 await ensureAccountActive(user);
 const row=await db().prepare('SELECT COUNT(*) AS count FROM cyber_application_media_cleanup WHERE owner_id=?').bind(user.userId).first<{count:number}>();
 return {cleanupPending:row?.count||0};
}
export async function finishApplicationCleanup(user:Identity){
 await ensureAccountActive(user);
 return cleanApplicationMedia(user.userId,{
  rows:async()=>{const rows=await db().prepare('SELECT request_id,cover_key FROM cyber_application_media_cleanup WHERE owner_id=? ORDER BY created_at,request_id LIMIT 100').bind(user.userId).all<ApplicationCleanupRow>();return rows.results;},
  complete:async id=>{await db().batch([db().prepare('DELETE FROM cyber_application_browser_windows WHERE owner_id=? AND request_id=?').bind(user.userId,id),db().prepare('DELETE FROM cyber_application_media_cleanup WHERE owner_id=? AND request_id=?').bind(user.userId,id)]);},
  count:async()=>(await applicationCleanupStatus(user)).cleanupPending,
 },files());
}

export async function permanentlyDeleteApplications(user:Identity,expected:number,scope:DeletionScope,applicationId?:string,deleteCandidateFacts=false,applicationIds?:string[]){
 const current=await load(user);
 if(current.revision!==expected)throw new DomainError('Your workspace changed. Reload before permanently deleting records.',409);
 const legacy=scope==='candidate_facts'||deleteCandidateFacts;
 let replacement=emptyState().profile;
 if(legacy&&current.state.selectedCvId){
  const file=current.state.attachments.find(item=>item.id===current.state.selectedCvId);
  if(file){const object=await files().get(file.key);if(!object)throw new DomainError('The selected CV is unavailable. No records were deleted.',409);
   const extracted=await extractResume(new Uint8Array(await object.arrayBuffer()),file.name);
   replacement={...replacement,...extractCandidateFacts(extracted.text),resumeText:extracted.text,reviewed:false};
  }
 }
 const plan=deletionPlan(current.state,scope,applicationId,deleteCandidateFacts,replacement,applicationIds);
 const at=new Date().toISOString(),revision=expected+1,token=crypto.randomUUID();
 record(plan.state,'permanently_delete_application_records',`Permanently deleted ${plan.ids.length} application records and ${plan.draftIds.length} drafts${plan.legacy?' and retired legacy Candidate Facts reviews':''}.`,'interface',at);
 const previous=await db().prepare('SELECT payload FROM cyber_workspaces WHERE owner_id=? AND revision=?').bind(user.userId,expected).first<{payload:string}>();
 if(!previous)throw new DomainError('Your workspace changed. Reload before deleting records.',409);
 const {payload,statements}=await prepareWorkspaceRecordWrite(db(),user.userId,plan.state,revision,previous.payload,token,at);
 const redaction=deletionHistoryExpression(plan.ids,plan.draftIds,plan.legacy);
 const guard='EXISTS (SELECT 1 FROM cyber_workspaces WHERE owner_id=? AND write_token=?)';
 const results=await db().batch([
  db().prepare("UPDATE cyber_workspaces SET payload=?,revision=?,write_token=?,updated_at=? WHERE owner_id=? AND revision=? AND json_extract(payload,'$.__deleting') IS NULL").bind(payload,revision,token,at,user.userId,expected),
  ...statements,
  db().prepare(`WITH redacted AS (SELECT owner_id,revision,${redaction.expression} AS clean FROM cyber_revisions WHERE owner_id=? AND ${guard}) UPDATE cyber_revisions SET payload=(SELECT CASE WHEN json_array_length(clean,'$.applicationArchive.applications')=0 AND json_array_length(clean,'$.applicationArchive.drafts')=0 AND NOT EXISTS (SELECT 1 FROM json_each(clean,'$.__workspaceRecords.entries') WHERE json_extract(value,'$.kind') IN ('archived_application','archived_draft')) THEN json_remove(clean,'$.applicationArchive','$.lastDecision') ELSE json_remove(clean,'$.lastDecision') END FROM redacted WHERE redacted.owner_id=cyber_revisions.owner_id AND redacted.revision=cyber_revisions.revision) WHERE owner_id=? AND ${guard}`).bind(...redaction.params,user.userId,user.userId,token,user.userId,user.userId,token),
  ...deleteWorkspaceRecordStatements(db(),user.userId,token,plan.ids,plan.draftIds,plan.legacy),
  db().prepare(`INSERT INTO cyber_revisions (owner_id,revision,payload,action,created_at) SELECT ?,?,?,?,? WHERE ${guard}`).bind(user.userId,revision,payload,'permanently_delete_application_records',at,user.userId,token),
  db().prepare(`INSERT INTO cyber_private_videos(owner_id,request_id,title,company,last_claim,claim_at,created_at,updated_at,application_deleted) SELECT ?,json_extract(value,'$.id'),json_extract(value,'$.title'),json_extract(value,'$.company'),json_extract(value,'$.claim'),json_extract(value,'$.claimAt'),json_extract(value,'$.at'),?,1 FROM json_each(?) WHERE ${guard} ON CONFLICT(owner_id,request_id) DO UPDATE SET application_deleted=1,last_claim=excluded.last_claim,claim_at=excluded.claim_at,updated_at=excluded.updated_at`).bind(user.userId,at,JSON.stringify([...(current.state.applications||[]),...(current.state.applicationArchive?.applications||[])].filter(item=>item.agentVersion===2&&plan.ids.includes(item.id)).map(item=>({id:item.id,title:current.state.jobs.find(j=>j.id===item.jobId)?.title||'Application video',company:current.state.jobs.find(j=>j.id===item.jobId)?.company||'Employer',claim:item.claim?.id||null,claimAt:item.claim?.at||null,at:item.at}))),user.userId,token),
  db().prepare(`INSERT OR IGNORE INTO cyber_application_media_cleanup (owner_id,request_id,cover_key,created_at) SELECT ?,json_extract(value,'$.id'),json_extract(value,'$.key'),? FROM json_each(?) WHERE ${guard}`).bind(user.userId,at,JSON.stringify([...(current.state.applications||[]),...(current.state.applicationArchive?.applications||[])].filter(item=>plan.ids.includes(item.id)).map(item=>({id:item.id,key:item.coverLetter?.key||null}))),user.userId,token),
 ]);
 if(results[0].meta.changes!==1)throw new DomainError('Your workspace changed. Reload before permanently deleting records.',409);
 // The cleanup journal commits atomically with the exact owner/revision deletion.
 // A later R2 error must not report the already removed records as undeleted.
 let cleanupPending=plan.ids.length;
 try{cleanupPending=(await finishApplicationCleanup(user)).cleanupPending;}catch{/* Journal remains durable for an explicit cleanup retry. */}
 return {revision,updatedAt:at,state:plan.state,searchCooldown:liveSearchCooldown(plan.state.discovery?.lastSearch.at),cleanupPending:0,message:'Application records deleted. Private videos are kept in Settings → Private videos until you delete them there. Your original CV files remain saved.'};
}
export function sourceSecrets(){const value=(env as unknown as Record<string,string|undefined>).RECRUITEE_BOARD_TOKENS;if(!value)return {};try{const parsed=JSON.parse(value);if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))return {};return{recruitee:Object.fromEntries(Object.entries(parsed).filter(([board,token])=>/^[a-z0-9][a-z0-9-]{0,79}$/.test(board)&&typeof token==='string'&&token.length<=2000&&!/[\r\n]/.test(token)) as [string,string][])};}catch{return {};}}
export async function discoverJobs(user:Identity,expected:number,settings:unknown,source:Activity['source']) {
  if(!Number.isSafeInteger(expected)||expected<0)throw new DomainError('A current numeric workspace revision is required.');
  const current=await load(user);
  if(current.revision!==expected)throw new DomainError('Your workspace changed. Reload before searching.',409);
  if(current.searchCooldown.remainingMs>0)throw new SearchCooldownError(current.searchCooldown);
  const effective=await configuredSearch(user,settings,current.state.discovery?.settings??defaultSearch);
  const result=await discover(effective,fetch,new Date().toISOString(),sourceSecrets());
  const merged=mergeDiscovery(current.state,result.settings,result.results,result.at,source);
  return {...await save(user,expected,merged.state,'discover_jobs'),message:merged.message,report:merged.report};
}
export async function history(user: Identity, before = 2147483647) {
  await ensureAccountActive(user);
  const rows = await db().prepare('SELECT revision,action,created_at FROM cyber_revisions WHERE owner_id=? AND revision<? ORDER BY revision DESC LIMIT 30').bind(user.userId,before).all();
  return rows.results.filter(item => !['load_examples','simulate_apply'].includes(String(item.action)));
}
export async function revision(user: Identity, number: number) {
  await ensureAccountActive(user);
  const row = await db().prepare('SELECT revision,payload,action,created_at FROM cyber_revisions WHERE owner_id=? AND revision=?').bind(user.userId,number).first<{revision:number;payload:string;action:string;created_at:string}>();
  if (!row) throw new DomainError('That saved version is not in your workspace.',404);
  return {revision:row.revision,state:liveState(await readWorkspaceRecordState(db(),user.userId,row.payload)),action:row.action,at:row.created_at};
}
export function files() { if (!env.BUCKET) throw new DomainError('Private file storage is unavailable.',503); return env.BUCKET; }
async function ensureAccountActive(user:Identity){
  const row=await db().prepare("SELECT 1 AS deleting FROM cyber_workspaces WHERE owner_id=? AND json_extract(payload,'$.__deleting')=1").bind(user.userId).first();
  if(row)throw new DomainError('Your CyberApply account deletion is in progress. Open Account to retry cleanup.',409);
}
export async function accountStatus(user:Identity){
  const row=await db().prepare('SELECT revision,payload FROM cyber_workspaces WHERE owner_id=?').bind(user.userId).first<{revision:number;payload:string}>();
  if(!row)return {revision:0,deleting:false,files:0,jobs:0,applications:0};
  const stored=JSON.parse(row.payload);
  if(stored.__deleting===true)return {revision:row.revision,deleting:true,files:0,jobs:0,applications:0};
  const state=liveState(await readWorkspaceRecordState(db(),user.userId,row.payload));
  return {revision:row.revision,deleting:false,files:state.attachments.length,jobs:state.jobs.length,applications:state.applications?.length||0};
}
export async function deleteAccount(user:Identity,expected:number){
  if(!Number.isSafeInteger(expected)||expected<0)throw new DomainError('Reload your account before deleting it.',400);
  let current=await accountStatus(user);
  if(!current.deleting&&current.revision===0){await load(user);current=await accountStatus(user);}
  if(!current.deleting){
    if(current.revision!==expected)throw new DomainError('Your workspace changed. Reload your account before deleting it.',409);
    // A marker blocks reads and writes while cleanup runs and lets the owner retry an interrupted deletion.
    const marker=JSON.stringify({__deleting:true});
    const now=new Date().toISOString();
    const result=await db().prepare("UPDATE cyber_workspaces SET payload=?,revision=revision+1,write_token=?,updated_at=? WHERE owner_id=? AND revision=? AND json_extract(payload,'$.__deleting') IS NULL").bind(marker,crypto.randomUUID(),now,user.userId,expected).run();
    if(result.meta.changes!==1)throw new DomainError('Your workspace changed. Reload your account before deleting it.',409);
  }
  const prefix=`owners/${encodeURIComponent(user.userId)}/`;
  try{
    while(true){
      const page=await files().list({prefix,limit:1000});
      const keys=page.objects.map(object=>object.key);
      if(!keys.length)break;
      await files().delete(keys);
    }
  }catch{
    throw new DomainError('Account deletion is paused while private CV storage is unavailable. Your workspace is locked. Return to Account and retry deletion.',503);
  }
  try{
    await db().batch([
      db().prepare('DELETE FROM cyber_ai_usage WHERE owner_id=?').bind(user.userId),
      db().prepare('DELETE FROM cyber_career_versions WHERE owner_id=?').bind(user.userId),
      db().prepare('DELETE FROM cyber_career_records WHERE owner_id=?').bind(user.userId),
      db().prepare('DELETE FROM cyber_career_usage WHERE owner_id=?').bind(user.userId),
      db().prepare('DELETE FROM cyber_agent_presence WHERE owner_id=?').bind(user.userId),
      db().prepare('DELETE FROM cyber_application_browser_windows WHERE owner_id=?').bind(user.userId),
      db().prepare('DELETE FROM cyber_application_media_cleanup WHERE owner_id=?').bind(user.userId),
      db().prepare('DELETE FROM cyber_private_videos WHERE owner_id=?').bind(user.userId),
      db().prepare('DELETE FROM cyber_receipt_checks WHERE owner_id=?').bind(user.userId),
      db().prepare('DELETE FROM cyber_workspace_records WHERE owner_id=?').bind(user.userId),
    db().prepare('DELETE FROM cyber_revisions WHERE owner_id=?').bind(user.userId),
      db().prepare("DELETE FROM cyber_workspaces WHERE owner_id=? AND json_extract(payload,'$.__deleting')=1").bind(user.userId),
    ]);
  }catch{
    throw new DomainError('Account deletion is paused while workspace storage is unavailable. Your workspace is locked. Return to Account and retry deletion.',503);
  }
  return {deleted:true};
}
export function ownedFile(state: State, id: string): Attachment { const file = state.attachments.find(item=>item.id===id); if(!file) throw new DomainError('File not found in your workspace.',404); return file; }
export function response(value: unknown, status = 200) { return Response.json(value,{status,headers:{'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}}); }
export function failure(error: unknown) { if(error instanceof SearchCooldownError){const result=response({error:error.message,searchCooldown:error.cooldown},429);result.headers.set('Retry-After',String(Math.ceil(error.cooldown.remainingMs/1000)));return result;} if(error instanceof DomainError) return response({error:error.message},error.status); console.error('CyberApply request failed',error instanceof Error?error.name:'unknown'); return response({error:'The operation could not be completed. Your saved work has been retained.'},500); }

export async function requestLocationChoiceCapture(user:Identity,expected:number,applicationId:string,cityQuery:string){
 const current=await load(user);if(current.revision!==expected)throw new DomainError('Your workspace changed. Reload before reading menus.',409);
 queueLocationCapture(current.state,applicationId,cityQuery);
 return {...await save(user,expected,current.state,'queue_location_choice_capture'),message:'Read-only menu capture requested. Keep your background agent running. Your application was not restarted.'};
}
