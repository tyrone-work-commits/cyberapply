import {employerChoiceCatalog} from './employer-location-choices';
import {gzipSync,gunzipSync,strToU8,strFromU8} from 'fflate';
import type {State,ApplicationRequest} from './cyber-domain';
// The persisted JSON row stays below D1's row limit. Compress only large,
// self-contained duplicate/source material; live state and exports stay expanded.
// Keep the editable library and application IDs/status/answers as ordinary JSON
// so owner-scoped SQL deletion and history redaction retain their existing paths.
const STORAGE_TAG='cyberapply-gzip-v1';
export const MAX_WORKSPACE_CONTENT_BYTES=8_000_000;
const MAX_EXPANDED_BYTES=MAX_WORKSPACE_CONTENT_BYTES;
const jsonBytes=(value:unknown)=>strToU8(JSON.stringify(value)).length;
function compactValue(value:unknown){
 const text=JSON.stringify(value),bytes=strToU8(text);if(bytes.length<4096)return value;
 const compressed=gzipSync(bytes,{mtime:0}),data=Array.from(compressed,byte=>String.fromCharCode(byte)).join('');
 const packed={format:STORAGE_TAG,bytes:bytes.length,data:btoa(data)};
 return jsonBytes(packed)<bytes.length?packed:value;
}
export function workspaceStorageJson(state:State){
 if(jsonBytes(state)>MAX_EXPANDED_BYTES)throw new Error('Workspace content exceeds its bounded storage capacity. Existing records are unchanged.');
 const application=(item:ApplicationRequest)=>item.applicantProfile?.employerQuestions?{...item,applicantProfile:{...item.applicantProfile,employerQuestions:compactValue(item.applicantProfile.employerQuestions)}}:item;
 return JSON.stringify({...state,jobs:state.jobs.map(job=>({...job,description:compactValue(job.description)})),applications:state.applications?.map(application),...(state.applicationArchive?{applicationArchive:{...state.applicationArchive,applications:state.applicationArchive.applications.map(application)}}:{})});
}
export type WorkspaceRecordKind='job'|'application'|'answer'|'draft'|'archived_application'|'archived_draft';
export type WorkspaceRecordData={kind:WorkspaceRecordKind;id:string;data:Record<string,unknown>};
/** Split persistence only. UI/domain/runner keep the same expanded state shape. */
export function workspaceStorageParts(state:State,serialized=workspaceStorageJson(state)){
 const core=JSON.parse(serialized),records:WorkspaceRecordData[]=[];
 const take=(kind:WorkspaceRecordKind,items:Record<string,unknown>[]|undefined)=>{for(const data of items||[])records.push({kind,id:String(data.id),data});};
 take('job',core.jobs);take('application',core.applications);take('draft',core.drafts);take('answer',core.accountProfile?.employerQuestions);
 take('archived_application',core.applicationArchive?.applications);take('archived_draft',core.applicationArchive?.drafts);
 core.jobs=[];core.applications=[];core.drafts=[];
 if(core.accountProfile)core.accountProfile.employerQuestions=[];
 if(core.applicationArchive){core.applicationArchive.applications=[];core.applicationArchive.drafts=[];}
 return {core,records};
}
/** Decode only known persistence fields. Never treat applicant text as metadata. */
export function expandWorkspaceStorage<T extends State>(input:T):T{
 const state=structuredClone(input);let expanded=0;
 function expand(value:unknown){
  if(!value||typeof value!=='object'||Array.isArray(value)||(value as {format?:unknown}).format!==STORAGE_TAG)return value;
  const p=value as {bytes:number;data:string};
  if(!Number.isSafeInteger(p.bytes)||p.bytes<0||(expanded+=p.bytes)>MAX_EXPANDED_BYTES||typeof p.data!=='string'||p.data.length>2_400_000||!/^[A-Za-z0-9+/]*={0,2}$/.test(p.data))throw new Error('Invalid compact workspace record. Existing records are unchanged.');
  const bytes=Uint8Array.from(atob(p.data),c=>c.charCodeAt(0));
  if(bytes.length<18||new DataView(bytes.buffer).getUint32(bytes.length-4,true)!==p.bytes)throw new Error('Invalid compact workspace size.');
  const decoded=gunzipSync(bytes,{out:new Uint8Array(p.bytes)});if(decoded.length!==p.bytes)throw new Error('Invalid compact workspace content.');
  return JSON.parse(strFromU8(decoded));
 }
 for(const job of state.jobs){const description=expand(job.description);if(typeof description!=='string')throw new Error('Invalid stored vacancy description.');job.description=description;}
 for(const app of [...(state.applications||[]),...(state.applicationArchive?.applications||[])])if(app.applicantProfile?.employerQuestions){const questions=expand(app.applicantProfile.employerQuestions);if(!Array.isArray(questions))throw new Error('Invalid stored answer snapshot.');app.applicantProfile.employerQuestions=questions;}
 return state;
}
export type EmployerQuestion={id:string;question:string;fieldType:string;answer:string;source:'cv'|'cv_and_job'|'edit_profile'|'user'|'missing';evidence:string;status:'answered'|'needs_details';jobSpecific:boolean;jobId:string;originRequestId?:string;cvSha256?:string;updatedAt:string;lastUsedAt?:string;options:string[];multiple?:boolean;optionsTruncated?:boolean;optionsCompany?:string;optionsJobId?:string;optionsCheckedAt?:string;jobTitle?:string;company?:string;aiDraft?:boolean;generationNote?:string;reusePolicy?:'exact_question'|'job_only'|'manual_only'};
export const isAutomationCheck=(question:string,choices:string[]=[])=>[question,...choices].some(text=>/\b(?:are you (?:a |an )?(?:human|robot|bot)|i am (?:a |an )?(?:human|ai|robot|bot|automated program)|(?:verify|confirm|prove) (?:that )?you(?: are|'re) (?:a )?human|captcha)\b/i.test(text));
export const questionNeedsDirectFacts=(q:string)=>/\b(?:consent|agree|accept|acknowledg|attest|certify|privacy|terms|permission|authori[sz]|visa|sponsor|citizen|nationality|right to work|salary|compensation|wage|clearance|criminal|convict|gender|race|ethnic|religion|disabil|veteran|birth|age|password|captcha|verification|security code)\w*\b/i.test(q);
export const authorshipCheck=(question:string)=>{const text=question.replace(/\s+/g,' ');return /\b(?:confirm|certify|attest|declare|acknowledge)\b.{0,100}\b(?:AI|ChatGPT|own words|original work|independently written)\b/i.test(text)||/^(?:(?:did|have) you (?:ever )?(?:use|used)\b|(?:was|were|is|are) (?:any of )?(?:your|this|the|these|all) (?:application|answers?|responses?|submission|cover.?letter)\b)/i.test(text)&&/\b(?:AI|ChatGPT)\b/i.test(text)&&/\b(?:application|answers?|responses?|submission|cover.?letter)\b/i.test(text);};
export const manualAnswerOnly=(question:string,choices:string[]=[])=>authorshipCheck(question)||isAutomationCheck(question,choices)||/\b(?:consent|agree|accept|acknowledg|attest|certify|privacy|terms|permission|password|captcha|verification|security code)\w*\b/i.test(question)||/\bauthori[sz]\w*\b.*\b(?:process|store|share|collect|retain|contact|personal data)\b/i.test(question);
export const jobBoundAnswer=(question:string)=>/\b(?:salary|compensation|remuneration|wage|pay|this (?:role|position|job|company|country)|country (?:in )?which|country.*(?:applying|posted))\b/i.test(question);
export const employerQuestionKey=(q:string)=>q.replace(/\s+/g,' ').trim().replace(/[\s*]+$/,'').toLowerCase();
/** Experience duration is a user answer, not a profile total or a CV estimate. */
export const experienceDurationQuestion=(question:string)=>/\b(?:years?|months?)\b/i.test(question)&&/\b(?:experience|work|worked|working|used|using|professional|cybersecurity|security)\b/i.test(question);
/** Exact offered labels only; JSON arrays preserve multiple selections without delimiter ambiguity. */
export function parseMultipleAnswer(value:string,options:string[]):string[]|null{
 let parsed:unknown;try{parsed=JSON.parse(value);}catch{parsed=options.includes(value)?[value]:null;}
 if(!Array.isArray(parsed)||parsed.length>100||parsed.some(v=>typeof v!=='string'||options.filter(o=>o===v).length!==1)||new Set(parsed).size!==parsed.length)return null;
 return options.filter(option=>parsed.includes(option));
}
export const answerControlGroup=(kind:string)=>['select','radio','combobox','checkbox'].includes(kind)?'choice':['text','textarea'].includes(kind)?'text':kind;
export type ConfirmedEmployerAnswer={question:string;value:string;fieldType:string;options:string[];multiple?:boolean;optionsTruncated?:boolean};
/** Save the same explicitly confirmed answer in the application and owned library. */
export function rememberConfirmedEmployerAnswers(state:State,request:ApplicationRequest,answers:ConfirmedEmployerAnswer[],at:string){
 if(!state.accountProfile)return false;
 const prior=state.accountProfile.employerQuestions||[];let bank=structuredClone(prior);
 const job=state.jobs.find(item=>item.id===request.jobId);
 for(const answer of answers){
  const matches=bank.filter(row=>employerQuestionKey(row.question)===employerQuestionKey(answer.question)&&answerControlGroup(row.fieldType)===answerControlGroup(answer.fieldType));
  const old=[...matches].sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt))[0];
  const generated=['answers','unresolved'].some(part=>Array.isArray(request.report?.[part])&&(request.report![part] as Record<string,unknown>[]).some(row=>row&&typeof row==='object'&&employerQuestionKey(String(row.question||''))===employerQuestionKey(answer.question)&&['generated','cv_and_job'].includes(String(row.source))));
  const reference=manualAnswerOnly(answer.question,[...matches.flatMap(row=>row.options),...answer.options,answer.value]);
  const item:EmployerQuestion={...old,id:old?.id||crypto.randomUUID(),question:answer.question,fieldType:answer.fieldType,answer:answer.value,source:'user',status:'answered',aiDraft:!!old?.aiDraft||old?.source==='cv_and_job'||generated,jobSpecific:false,reusePolicy:reference?'manual_only':'exact_question',evidence:reference?'Personal reference confirmed in Applications; not automatic verification or employer consent.':'Answer explicitly confirmed in Applications and saved to Answers library for matching questions.',jobId:request.jobId,originRequestId:request.id,jobTitle:job?.title,company:job?.company,updatedAt:at,options:answer.options,multiple:!!answer.multiple,optionsTruncated:!!answer.optionsTruncated,optionsJobId:request.jobId,optionsCompany:job?.company,optionsCheckedAt:at};
  delete item.generationNote;
  bank=[item,...bank.filter(row=>!matches.includes(row))];
 }
 // Judge the actual persisted representation, not repeated expanded snapshots.
 // The final domain serializer independently enforces D1's 1.8 MB row ceiling.
 const next={...state,accountProfile:{...state.accountProfile,employerQuestions:bank}};
 if(jsonBytes(next)>MAX_WORKSPACE_CONTENT_BYTES-20_000)return false;
 state.accountProfile.employerQuestions=bank;return true;
}
const key=employerQuestionKey;
export function rememberEmployerQuestions(state:State,request:ApplicationRequest,report:Record<string,unknown>,at:string,metadataOnly=false){
 if(!state.accountProfile)return;
 const prior=state.accountProfile.employerQuestions||[],bank=structuredClone(prior);
 const answers=(Array.isArray(report.answers)?report.answers:[]) as Record<string,unknown>[];
 const unresolved=(Array.isArray(report.unresolved)?report.unresolved:[]) as Record<string,unknown>[];
 const questions=(Array.isArray(report.questions)?report.questions:[...answers,...unresolved]) as Record<string,unknown>[];
 const bytes=(value:unknown)=>new TextEncoder().encode(JSON.stringify(value)).length;
 const budget=MAX_WORKSPACE_CONTENT_BYTES-150_000-bytes(state)+bytes(prior);let used=bytes(bank),saved=0,omitted=0;
 const job=state.jobs.find(job=>job.id===request.jobId);
 for(const row of questions){
  const question=String(row.question||'').trim(),fieldType=String(row.field_type||'text');
  if(!question||question.length>4000||/unlabelled field/i.test(question)||['file','password','hidden'].includes(fieldType)||/password|captcha|verification code|security code/i.test(question))continue;
  const scoped=jobBoundAnswer(question)||/why|this role|this position|company|cover.?letter|contribut|motivat/i.test(question);
  const old=bank.find(item=>item.source==='user'&&key(item.question)===key(question)&&answerControlGroup(item.fieldType)===answerControlGroup(fieldType))||bank.find(item=>key(item.question)===key(question)&&answerControlGroup(item.fieldType)===answerControlGroup(fieldType)&&(!scoped||item.jobId===request.jobId));
  const catalog=employerChoiceCatalog(question,row.options,!!row.optionsTruncated),options=[...new Set(catalog.options)];
  const choiceMetadata=options.length||catalog.truncated?{options,multiple:row.multiple===true,optionsTruncated:catalog.truncated,optionsCompany:job?.company,optionsJobId:request.jobId,optionsCheckedAt:at}:{};
  if(old&&(old.source==='user'||metadataOnly)){
   const reused=answers.some(a=>a.source==='saved_profile'&&key(String(a.question||''))===key(question));if(!options.length&&!catalog.truncated&&!reused)continue;
   const refreshed={...old,...choiceMetadata,...(reused?{lastUsedAt:at}:{})};
   if(manualAnswerOnly(question,options))refreshed.reusePolicy='manual_only';
   const size=used-bytes(old)+bytes(refreshed);if(size>budget){omitted++;continue;}
   bank[bank.indexOf(old)]=refreshed;used=size;saved++;continue;
  }
  const answer=answers.find(a=>key(String(a.question||''))===key(question));
  const userDuration=experienceDurationQuestion(question);
  const source=!userDuration&&answer&&['cv','cv_and_job','edit_profile'].includes(String(answer.source))?answer.source as EmployerQuestion['source']:'missing';
  const value=!userDuration&&answer&&typeof answer.value==='string'&&answer.value.length<=20000?answer.value:'';
  const item:EmployerQuestion={id:old?.id||crypto.randomUUID(),question,fieldType,answer:value,source,evidence:answer?String(answer.evidence||'').slice(0,600):'Not established by the chosen CV or Account Profile.',status:value?'answered':'needs_details',aiDraft:source==='cv_and_job',jobSpecific:scoped,jobId:request.jobId,jobTitle:job?.title,company:job?.company,originRequestId:request.id,cvSha256:request.cvSha256,updatedAt:at,options:old?.options||[],...choiceMetadata};
  if(manualAnswerOnly(question,item.options))item.reusePolicy='manual_only';
  const size=used-(old?bytes(old):0)+bytes(item)+(!old&&bank.length?1:0);
  if(size>budget){omitted++;continue;}
  if(old)bank.splice(bank.indexOf(old),1);
  bank.unshift(item);used=size;saved++;
 }
 state.accountProfile.employerQuestions=bank;
 report.answerMemory={saved,omitted};
}

export function openEndedQuestion(question:string,kind:string){
 if(!['text','textarea'].includes(kind)||manualAnswerOnly(question)||questionNeedsDirectFacts(question)||/\b(?:email|phone|address|location|city|country|postal|zip|salary|compensation|github|linkedin|portfolio|date|years?|months?|how many|referr(?:al|ed)|hear about|heard about|favo(?:u)?rite|hobb(?:y|ies))\b/i.test(question))return false;
 return /\b(?:why|describe|explain|tell|summari[sz]e|outline|approach|contribut|interested|interest|strength|challenge|motivat|anything else|work experience|relevant experience|professional summary|about (?:you|yourself)|personal statement|additional (?:information|info)|what|how)\w*\b/i.test(question);
}
// PDF text wraps inside bullets and paragraphs. Reassemble each evidence statement
// before ranking it; a physical line is not necessarily a complete claim.
function cvEvidenceStatements(cv:string){
 const action=/\b(?:built|developed|configured|monitored|investigated|analy[sz]ed|managed|deployed|used|performed|conducted|secured|audited|supported|responded|triaged|tested|implemented|automated|assessed|designed|documented)\b/i;
 const statements:string[]=[];let pending='';
 const flush=()=>{if(pending)statements.push(pending);pending='';};
 for(const raw of cv.split(/\r?\n/)){
  const line=raw.replace(/\s+/g,' ').trim(),bullet=/^[-•*]\s+/.test(line),text=line.replace(/^[-•*]\s+/,'');
  if(!text||/^[A-Z\s&/()-]+$/.test(text)||(!bullet&&/^[^:.!?]{1,70}:\s/.test(text))){flush();continue;}
  if(bullet||(!pending&&action.test(text))||action.exec(text)?.index===0){flush();pending=text;}
  else if(pending)pending+=(pending.endsWith('-')?'':' ')+text;
  if(/[.!?]$/.test(pending))flush();
 }
 flush();
 return statements.filter(line=>line.length>=20&&line.length<=500&&action.test(line)&&!/\b(?:no experience|never used|wish to|want to|learning to)\b/i.test(line)&&!/\b(?:and|or|with|using|to|for|of|the|a|an)\s*$/i.test(line));
}
export function draftEmployerProse(question:string,kind:string,cv:string,job:{title:string;company:string;description:string;skills:string[]}){
 if(!openEndedQuestion(question,kind))return {answer:'',evidence:'',reason:'Use your saved personal facts or your own factual answer for this question.'};
 const evidence=cvEvidenceStatements(cv);
 if(!evidence.length)return {answer:'',evidence:'',reason:'The selected CV does not contain enough work evidence to draft a reliable answer.'};
 const topic=/\bexperience\s+(?:with|in|using|as)\s+(.+?)[?.!]*$/i.exec(question)?.[1]?.trim();
 if(topic&&!evidence.some(line=>line.toLowerCase().includes(topic.toLowerCase())))return {answer:'',evidence:'',reason:'The selected CV does not establish the specific experience this question asks about. Add your own accurate answer.'};
 const words=new Set((question+' '+job.description).toLowerCase().match(/[a-z]{4,}/g)||[]);
 const ranked=[...evidence].sort((a,b)=>(b.toLowerCase().match(/[a-z]{4,}/g)||[]).filter(w=>words.has(w)).length-(a.toLowerCase().match(/[a-z]{4,}/g)||[]).filter(w=>words.has(w)).length).slice(0,2);
 const title=job.title.replace(/\s+/g,' ').slice(0,180),company=job.company.replace(/\s+/g,' ').slice(0,150);
 const normalizedCv=' '+cv.toLowerCase().replace(/[^a-z0-9#+.]+/g,' ')+' ';
 const skills=job.skills.filter(skill=>normalizedCv.includes(' '+skill.toLowerCase().replace(/[^a-z0-9#+.]+/g,' ').trim()+' ')).slice(0,4);
 const focus=skills.length>1?skills.slice(0,-1).join(', ')+' and '+skills.at(-1):skills[0]||'the responsibilities in the job posting';
 const why=/\b(?:why|interest|motivat)\w*\b/i.test(question);
 const intro=why?`I am interested in the ${title} role${company?' at '+company:''} because it connects my documented background with ${focus}.`:/\bhow (?:would|could|will)\b/i.test(question)?`For the ${title} role, I would start by understanding the team's priorities, reviewing the available evidence and agreeing on practical next steps.`:`A relevant part of my background for the ${title} role is the work described in my CV.`;
 const ending=why?'I would bring that experience to the team, learn its operating procedures and use the role’s priorities to guide where I can contribute.':'I would use that documented experience to guide my approach, validate assumptions with the team and communicate the work clearly.';
 const examples=ranked.map(line=>{
  const sentence=/^(?:built|developed|configured|monitored|investigated|analy[sz]ed|managed|deployed|used|performed|conducted|secured|audited|supported|responded|triaged|tested|implemented|automated|assessed|designed|documented)\b/i.test(line)?'I '+line[0].toLowerCase()+line.slice(1):'My CV describes this work: '+line;
  return /[.!?]$/.test(sentence)?sentence:sentence+'.';
 }).join(' ');
 return {answer:intro+'\n\n'+examples+'\n\n'+ending,evidence:ranked.join('; ').slice(0,600),reason:''};
}
