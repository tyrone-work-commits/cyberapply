import { DomainError, emptyState, liveState, type State, type Profile } from './cyber-domain';

export const MAX_APPLICATION_DELETE_SELECTION=100;
export type DeletionScope='application'|'selected'|'cleared'|'candidate_facts';
export function deletionPlan(before:State,scope:DeletionScope,applicationId?:string,deleteCandidateFacts=false,replacement?:Profile,applicationIds?:string[]){
 const state=liveState(before),legacy=scope==='candidate_facts'||deleteCandidateFacts;
 if(scope==='selected'&&(!Array.isArray(applicationIds)||!applicationIds.length||applicationIds.length>MAX_APPLICATION_DELETE_SELECTION||applicationIds.some(id=>typeof id!=='string'||!id||id.length>300)||new Set(applicationIds).size!==applicationIds.length||applicationId||deleteCandidateFacts))throw new DomainError('Choose between 1 and 100 different applications.');
 const all=[...(state.applications||[]),...(state.applicationArchive?.applications||[])];
 const targets=scope==='application'?all.filter(item=>item.id===applicationId):scope==='selected'?(state.applications||[]).filter(item=>applicationIds!.includes(item.id)):scope==='cleared'?(state.applicationArchive?.applications||[]):[];
 if(scope==='selected'&&targets.length!==applicationIds!.length)throw new DomainError('One or more selected applications are no longer in your account. Reload before deleting.',404);
 if(scope==='application'&&!targets.length)throw new DomainError('That application is no longer in your account.',404);
 if(targets.some(item=>item.status==='processing')||(legacy&&state.applications?.some(item=>item.status==='processing')))throw new DomainError('Wait for the application in progress to finish or pause before deleting these records.',409);
 const ids=targets.map(item=>item.id),draftIds=[...new Set([...targets.map(item=>item.draftId),...(scope==='cleared'?state.applicationArchive?.drafts.map(item=>item.id)||[]:[])])];
 if(state.accountProfile?.employerQuestions)state.accountProfile.employerQuestions=state.accountProfile.employerQuestions.filter(item=>!ids.includes(item.originRequestId||''));
 if(scope==='cleared'&&!ids.length&&!draftIds.length&&!legacy)throw new DomainError('There are no cleared applications to delete.',409);
 const safety=new Set(state.applicationSafetyJobIds||[]);
 targets.filter(item=>['applied','uncertain'].includes(item.status)).forEach(item=>safety.add(item.jobId));
 if(safety.size)state.applicationSafetyJobIds=[...safety];
 const removedJobs=new Set(targets.map(item=>item.jobId));
 state.applications=(state.applications||[]).filter(item=>!ids.includes(item.id));
 state.drafts=state.drafts.filter(item=>!draftIds.includes(item.id));
 if(state.applicationArchive){
  state.applicationArchive.applications=state.applicationArchive.applications.filter(item=>!ids.includes(item.id));
  state.applicationArchive.drafts=state.applicationArchive.drafts.filter(item=>!draftIds.includes(item.id));
  if(!state.applicationArchive.applications.length&&!state.applicationArchive.drafts.length)delete state.applicationArchive;
 }
 for(const job of state.jobs)if(removedJobs.has(job.id)&&!safety.has(job.id)&&!state.applications.some(item=>item.jobId===job.id)&&job.disposition==='apply_requested')job.disposition='open';
 if(state.lastDecision&&(ids.includes(state.lastDecision.applicationId||'')||draftIds.includes(state.lastDecision.createdDraftId||'')))delete state.lastDecision;
 if(legacy){
  state.legacyCandidateFactsDeleted=true;
  state.profile=replacement?structuredClone(replacement):emptyState().profile;
  state.profile.reviewed=false;
  for(const item of [...state.applications,...(state.applicationArchive?.applications||[])]){
   item.candidate.reviewed=false;delete item.candidate.currentSalary;delete item.candidate.totalExperienceYears;delete item.candidate.cybersecurityExperienceYears;
  }
 }
 return {state,ids,draftIds,legacy};
}

/** Redact product history in SQL without loading every CV-bearing revision into Worker memory. */
export function deletionHistoryExpression(ids:string[],draftIds:string[],legacy:boolean){
 const params:unknown[]=[];
 function filtered(path:string,keys:string[],candidate=false){
  params.push(JSON.stringify(keys));
  const value=candidate&&legacy?"json_remove(json_set(value,'$.candidate.reviewed',json('false')),'$.candidate.currentSalary','$.candidate.totalExperienceYears','$.candidate.cybersecurityExperienceYears')":'value';
  return `json((SELECT COALESCE(json_group_array(json(${value})),'[]') FROM json_each(payload,'${path}') WHERE json_extract(value,'$.id') NOT IN (SELECT value FROM json_each(?))))`;
 }
 const expression=`json_set(payload,'$.applications',${filtered('$.applications',ids,true)},'$.drafts',${filtered('$.drafts',draftIds)},'$.applicationArchive.applications',${filtered('$.applicationArchive.applications',ids,true)},'$.applicationArchive.drafts',${filtered('$.applicationArchive.drafts',draftIds)}${legacy?",'$.profile',json(?), '$.legacyCandidateFactsDeleted',json('true')":''})`;
 if(legacy)params.push(JSON.stringify(emptyState().profile));
 params.push(JSON.stringify(ids));
 const withQuestions=`json_patch(${expression},CASE WHEN json_type(payload,'$.accountProfile')='object' THEN json_object('accountProfile',json_object('employerQuestions',json((SELECT COALESCE(json_group_array(json(value)),'[]') FROM json_each(payload,'$.accountProfile.employerQuestions') WHERE COALESCE(json_extract(value,'$.originRequestId'),'') NOT IN (SELECT value FROM json_each(?)))))) ELSE json('{}') END)`;
 // Normalized revisions refer to immutable entity versions. Remove those
 // references before the explicitly deleted versions are purged in the batch.
 params.push(JSON.stringify(ids),JSON.stringify(draftIds),JSON.stringify(ids));
 const normalized=`json_patch(${withQuestions},CASE WHEN json_extract(payload,'$.__workspaceRecords.version')=1 THEN json_object('__workspaceRecords',json_object('version',1,'entries',json((SELECT COALESCE(json_group_array(json(ref.value)),'[]') FROM json_each(payload,'$.__workspaceRecords.entries') ref WHERE NOT ((json_extract(ref.value,'$.kind') IN ('application','archived_application') AND json_extract(ref.value,'$.id') IN (SELECT value FROM json_each(?))) OR (json_extract(ref.value,'$.kind') IN ('draft','archived_draft') AND json_extract(ref.value,'$.id') IN (SELECT value FROM json_each(?))) OR (json_extract(ref.value,'$.kind')='answer' AND EXISTS (SELECT 1 FROM cyber_workspace_records rec WHERE rec.owner_id=cyber_revisions.owner_id AND rec.kind='answer' AND rec.id=json_extract(ref.value,'$.id') AND rec.version=json_extract(ref.value,'$.version') AND json_extract(rec.payload,'$.originRequestId') IN (SELECT value FROM json_each(?))))))))) ELSE json('{}') END)`;
 return {expression:normalized,params};
}

/** Rewrite only versions that can contain the confirmed targets. Materialize
 * the redaction once instead of recomputing CV-bearing JSON for each CASE use.
 * Include origin-answer IDs: an older normalized revision may reference the
 * answer after its original application was cleared from that revision.
 */
export function deletionHistoryUpdate(owner:string,token:string,ids:string[],draftIds:string[],legacy:boolean){
 const redaction=deletionHistoryExpression(ids,draftIds,legacy);
 const guard='EXISTS (SELECT 1 FROM cyber_workspaces WHERE owner_id=? AND write_token=?)';
 const sql=`WITH needles AS MATERIALIZED (
  SELECT value AS id FROM json_each(?)
  UNION SELECT id FROM cyber_workspace_records WHERE owner_id=? AND kind='answer' AND json_extract(payload,'$.originRequestId') IN (SELECT value FROM json_each(?))
 ), targets AS MATERIALIZED (
  SELECT owner_id,revision,payload FROM cyber_revisions history WHERE owner_id=? AND ${guard} AND (${legacy?'1':'EXISTS (SELECT 1 FROM needles WHERE instr(history.payload,json_quote(needles.id))>0)'})
 ), redacted AS MATERIALIZED (
  SELECT owner_id,revision,${redaction.expression} AS clean FROM targets AS cyber_revisions
 ) UPDATE cyber_revisions SET payload=(SELECT CASE WHEN json_array_length(clean,'$.applicationArchive.applications')=0 AND json_array_length(clean,'$.applicationArchive.drafts')=0 AND NOT EXISTS (SELECT 1 FROM json_each(clean,'$.__workspaceRecords.entries') WHERE json_extract(value,'$.kind') IN ('archived_application','archived_draft')) THEN json_remove(clean,'$.applicationArchive','$.lastDecision') ELSE json_remove(clean,'$.lastDecision') END FROM redacted WHERE redacted.owner_id=cyber_revisions.owner_id AND redacted.revision=cyber_revisions.revision) WHERE owner_id=? AND revision IN (SELECT revision FROM targets) AND ${guard}`;
 return {sql,params:[JSON.stringify([...ids,...draftIds]),owner,JSON.stringify(ids),owner,owner,token,...redaction.params,owner,owner,token]};
}
