import {DomainError,MAX_WORKSPACE_BYTES,workspacePayload,type State} from './cyber-domain';
import {expandWorkspaceStorage,workspaceStorageParts,type WorkspaceRecordKind,type WorkspaceRecordData} from './employer-questions';

type Ref={kind:WorkspaceRecordKind;id:string;version:string};
type Row=Ref&{payload:string};
type Root=State&{__workspaceRecords?:{version:1;entries:Ref[]}};
const kinds=new Set(['job','application','draft','answer','archived_application','archived_draft']);
const bytes=(v:unknown)=>new TextEncoder().encode(JSON.stringify(v)).byteLength;
const key=(r:Ref)=>JSON.stringify([r.kind,r.id,r.version]);
function refs(root:Root):Ref[]{
 const manifest=root.__workspaceRecords;if(manifest===undefined)return [];
 if(manifest.version!==1||!Array.isArray(manifest.entries)||manifest.entries.length>4000)throw new DomainError('Stored record manifest is invalid. Your records have not been changed.',503);
 const seen=new Set<string>();for(const r of manifest.entries){const id=JSON.stringify([r.kind,r.id]);if(!kinds.has(r.kind)||typeof r.id!=='string'||!r.id||r.id.length>300||typeof r.version!=='string'||!/^[a-f0-9-]{36}$/.test(r.version)||seen.has(id))throw new DomainError('Stored record reference is invalid. Your records have not been changed.',503);seen.add(id);}
 return manifest.entries;
}
async function rows(db:D1Database,owner:string,references:Ref[]){
 if(!references.length)return new Map<string,Row>();
 // CROSS JOIN fixes the outer loop to the requested references. Otherwise
 // SQLite scans every historical version for the owner for every hot read.
 const result=await db.prepare("SELECT r.kind,r.id,r.version,r.payload FROM json_each(?) j CROSS JOIN cyber_workspace_records r WHERE r.owner_id=? AND r.kind=json_extract(j.value,'$.kind') AND r.id=json_extract(j.value,'$.id') AND r.version=json_extract(j.value,'$.version')").bind(JSON.stringify(references),owner).all<Row>();
 const found=new Map(result.results.map(row=>[key(row),row]));
 if(references.some(r=>!found.has(key(r))))throw new DomainError('A saved workspace record is unavailable. Reload; no application was restarted or changed.',503);
 return found;
}
function assemble(root:Root,found:Map<string,Row>):State{
 const references=refs(root);if(!root.__workspaceRecords)return root;
 const state=structuredClone(root);delete state.__workspaceRecords;
 // Empty containers live in the small root; their ordered members live in rows.
 state.jobs=[];state.applications=[];state.drafts=[];
 if(state.accountProfile)state.accountProfile.employerQuestions=[];
 if(state.applicationArchive){state.applicationArchive.applications=[];state.applicationArchive.drafts=[];}
 for(const r of references){const data=JSON.parse(found.get(key(r))!.payload);if(data?.id!==r.id)throw new DomainError('Saved record identity does not match its reference.',503);
  if(r.kind==='job')state.jobs.push(data);
  else if(r.kind==='application')state.applications.push(data);
  else if(r.kind==='draft')state.drafts.push(data);
  else if(r.kind==='answer'){if(!state.accountProfile)throw new DomainError('Saved answers have no Account Profile.',503);state.accountProfile.employerQuestions!.push(data);}
  else {if(!state.applicationArchive)throw new DomainError('Saved archive metadata is missing.',503);if(r.kind==='archived_application')state.applicationArchive.applications.push(data);else state.applicationArchive.drafts.push(data);}
 }
 return state;
}
/** Reads old single-row and new normalized revisions without changing either. */
export async function readWorkspaceRecordState(db:D1Database,owner:string,payload:string):Promise<State>{
 const root=JSON.parse(payload) as Root;return assemble(root,await rows(db,owner,refs(root)));
}
/** Read-only media authorization: hydrate only this application and vacancy.
 * References pin both reads to one revision. Never pass this partial state to save.
 */
export async function readWorkspaceMediaState(db:D1Database,owner:string,payload:string,id:string):Promise<State>{
 const root=JSON.parse(payload) as Root,all=refs(root);
 if(!root.__workspaceRecords)return expandWorkspaceStorage(root);
 const selected=all.filter(r=>['application','archived_application'].includes(r.kind)&&r.id===id),found=await rows(db,owner,selected);
 const jobIds=new Set([...found.values()].map(row=>JSON.parse(row.payload).jobId));
 const jobs=all.filter(r=>r.kind==='job'&&jobIds.has(r.id));
 for(const [key,row] of await rows(db,owner,jobs))found.set(key,row);
 return assemble({...root,__workspaceRecords:{version:1,entries:[...selected,...jobs]}},found);
}
/** One query for a page of history, retaining owner isolation and order. */
export async function readWorkspaceRecordPage(db:D1Database,owner:string,payloads:string[]){
 const roots=payloads.map(p=>JSON.parse(p) as Root),unique=new Map(roots.flatMap(refs).map(r=>[key(r),r]));
 const found=new Map<string,Row>();let batch:Ref[]=[],batchBytes=2;
 for(const r of unique.values()){const size=bytes(r)+1;if(batch.length&&batchBytes+size>900_000){for(const [k,v] of await rows(db,owner,batch))found.set(k,v);batch=[];batchBytes=2;}batch.push(r);batchBytes+=size;}
 for(const [k,v] of await rows(db,owner,batch))found.set(k,v);
 return roots.map(root=>assemble(root,found));
}
export async function prepareWorkspaceRecordWrite(db:D1Database,owner:string,state:State,_revision:number,previousPayload:string,token:string,at:string){
 const serialized=workspacePayload(state),{core,records}=workspaceStorageParts(state,serialized),previous=JSON.parse(previousPayload) as Root;
 const previousRefs=refs(previous),priorRows=await rows(db,owner,previousRefs),prior=new Map(previousRefs.map(r=>[JSON.stringify([r.kind,r.id]),r]));
 const entries:Ref[]=[],changed:(WorkspaceRecordData&{version:string})[]=[],seen=new Set<string>();
 for(const r of records){const id=JSON.stringify([r.kind,r.id]);if(!r.id||r.id==='undefined'||r.id.length>300||seen.has(id))throw new DomainError('A workspace record has an invalid or duplicate identifier. Nothing was saved.',409);seen.add(id);
  const old=prior.get(id),payload=JSON.stringify(r.data),same=old&&priorRows.get(key(old))!.payload===payload;
  const ref={kind:r.kind,id:r.id,version:same?old.version:crypto.randomUUID()};entries.push(ref);if(!same)changed.push({...r,version:ref.version});
 }
 const payload=JSON.stringify({...core,__workspaceRecords:{version:1,entries}});
 if(new TextEncoder().encode(payload).length>MAX_WORKSPACE_BYTES)throw new DomainError('Workspace record index is too large. Existing records are unchanged.',413);
 const statements:D1PreparedStatement[]=[];let batch:typeof changed=[],batchBytes=2;
 const flush=()=>{if(!batch.length)return;statements.push(db.prepare("INSERT INTO cyber_workspace_records(owner_id,kind,id,version,payload,created_at) SELECT ?,json_extract(value,'$.kind'),json_extract(value,'$.id'),json_extract(value,'$.version'),json_extract(value,'$.data'),? FROM json_each(?) WHERE EXISTS (SELECT 1 FROM cyber_workspaces WHERE owner_id=? AND write_token=?)").bind(owner,at,JSON.stringify(batch),owner,token));batch=[];batchBytes=2;};
 for(const r of changed){const size=bytes(r)+1;if(batch.length&&batchBytes+size>1_850_000)flush();batch.push(r);batchBytes+=size;if(batchBytes>1_900_000)throw new DomainError('A workspace record exceeds the safe write limit. Existing records are unchanged.',413);}flush();
 return {payload,statements};
}
/** Move an existing owner once, atomically, without changing its logical revision.
 * An already-open answer form can still save using the same revision. UUID
 * entity versions prevent collision with concurrent or later normal writes.
 */
export async function migrateWorkspaceRecords(db:D1Database,owner:string,row:{revision:number;payload:string;updated_at:string}){
 for(let attempt=0;attempt<3;attempt++){
  const root=JSON.parse(row.payload) as Root;
  if(root.__workspaceRecords||('__deleting' in root))return row;
  const token=crypto.randomUUID(),state=expandWorkspaceStorage(root);
  const plan=await prepareWorkspaceRecordWrite(db,owner,state,row.revision,row.payload,token,row.updated_at);
  const results=await db.batch([
   db.prepare("UPDATE cyber_workspaces SET payload=?,write_token=? WHERE owner_id=? AND revision=? AND payload=? AND json_extract(payload,'$.__deleting') IS NULL").bind(plan.payload,token,owner,row.revision,row.payload),...plan.statements,
  ]);
  if(results[0].meta.changes===1)return {...row,payload:plan.payload};
  const latest=await db.prepare('SELECT revision,payload,updated_at FROM cyber_workspaces WHERE owner_id=?').bind(owner).first<typeof row>();
  if(!latest)throw new DomainError('Workspace is unavailable. No records were removed by migration.',503);row=latest;
 }
 throw new DomainError('Workspace changed during storage migration. Please try again; your records are unchanged.',409);
}
/** Used only by explicitly confirmed permanent deletion, never by migration. */
export function deleteWorkspaceRecordStatements(db:D1Database,owner:string,token:string,ids:string[],draftIds:string[],legacy:boolean){
 const guard='EXISTS (SELECT 1 FROM cyber_workspaces WHERE owner_id=? AND write_token=?)';
 // Keep each lookup on the (owner,kind,id,version) key. A broad OR forced
 // scans of unrelated CV-bearing application/vacancy versions during deletion.
 const list=[
  db.prepare(`DELETE FROM cyber_workspace_records WHERE owner_id=? AND kind IN ('application','archived_application') AND id IN (SELECT value FROM json_each(?)) AND ${guard}`).bind(owner,JSON.stringify(ids),owner,token),
  db.prepare(`DELETE FROM cyber_workspace_records WHERE owner_id=? AND kind IN ('draft','archived_draft') AND id IN (SELECT value FROM json_each(?)) AND ${guard}`).bind(owner,JSON.stringify(draftIds),owner,token),
 ];
 if(legacy)list.push(db.prepare(`UPDATE cyber_workspace_records SET payload=json_remove(json_set(payload,'$.candidate.reviewed',json('false')),'$.candidate.currentSalary','$.candidate.totalExperienceYears','$.candidate.cybersecurityExperienceYears') WHERE owner_id=? AND kind IN ('application','archived_application') AND ${guard}`).bind(owner,owner,token));
 return list;
}
