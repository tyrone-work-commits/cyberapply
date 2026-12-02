import {applicationFormQuestions,canEditApplicationQuestions,applicationVerificationQuestions,canPrepareApplicationVerification} from './application-form-questions';
import {applicationQuestionChoices,checkboxAnswer} from './application-question-choices';
import { z } from 'zod';
import type { JobSource, JobSearch, DiscoveryReport } from './job-catalog';
import { extractCandidateFacts } from './candidate-facts';
import { coverLetter } from './cover-letter';
import { CANDIDATE_FACTS_ENABLED } from './features';
import {workspaceStorageJson,workspaceStorageParts,MAX_WORKSPACE_CONTENT_BYTES as WORKSPACE_CONTENT_LIMIT,expandWorkspaceStorage,parseMultipleAnswer,manualAnswerOnly,employerQuestionKey,answerControlGroup,draftEmployerProse,openEndedQuestion,rememberConfirmedEmployerAnswers,type EmployerQuestion} from './employer-questions';
export const MAX_WORKSPACE_CONTENT_BYTES=WORKSPACE_CONTENT_LIMIT;

// Legacy appearance metadata stays in saved records; the UI uses one fixed palette.
export type Theme = 'paper' | 'midnight' | 'ocean' | 'forest' | 'ember';
export type SalaryFacts = { amount:number; currency:'USD'|'NGN'|'GBP'|'EUR'|'CAD'|'AUD'|'GHS'|'KES'|'ZAR'|'AED'|'INR'|'SGD'; period:'year'|'month'|'hour' };
export type Profile = { fullName: string; email: string; skills: string[]; preferredRoles: string[]; resumeText: string; reviewed: boolean; githubRepositoryUrl?: string; linkedInUrl?: string; portfolioWebsiteUrl?: string; location?: string; totalExperienceYears?: number; cybersecurityExperienceYears?: number; currentSalary?:SalaryFacts };
export type Job = { id: string; title: string; company: string; department?:string; location: string; workMode: string; url: string; applyUrl?: string; source?: JobSource; description: string; skills: string[]; companySize?:string; industry?:string; sponsorshipOffered?:boolean; postedAt?:string; employmentType?:string; extracted?:import('./job-extraction').JobExtraction; salary?:{min?:number;max?:number;currency:string;period:'year'|'month'|'hour'}; sample: boolean; saved: boolean; disposition: 'open' | 'passed' | 'apply_requested'; previousDisposition?: Job['disposition']; decidedAt?: string; createdAt: string };
export type Draft = { id: string; jobId: string; text: string; status: 'draft' | 'ready'; version: number; createdAt: string; updatedAt: string };
export type Attachment = { id: string; key: string; name: string; type: string; size: number; createdAt: string; textExtracted: boolean; reviewSnapshot?:{score:number;at:string} };
export type Activity = { id: string; at: string; action: string; source: 'interface' | 'agent'; message: string };
export type ResumeCheck = { title: string; points: number; possible: number; evidence: string; suggestion: string };
export type ResumeReview = { score: number; words: number; at: string; checks: ResumeCheck[]; source?:{fileId:string;name:string;format:'PDF'|'DOCX'|'TXT';pages?:number;warnings:string[]} };
export function fileReviewScore(file:Attachment,review?:ResumeReview){
 if(review?.source?.fileId===file.id)return{score:review.score,at:review.at};
 return file.reviewSnapshot;
}
function saveFileReview(state:State){
 const review=state.resumeReview;
 if(!review?.source)return;
 const file=state.attachments.find(item=>item.id===review.source?.fileId);
 if(file)file.reviewSnapshot={score:review.score,at:review.at};
}
export type SelectedCv = { fileId:string; name:string; type:string; size:number };
export type NewApplicationAgent = { renewal?:import('./agent-connection-renewal').ConnectionRenewal; enabled:boolean; tokenHash:string; issuedAt:string; expiresAt?:string|null; lastSeenAt?:string };
export type ApplicationRequest = { agentStop?:import('./application-stop').AgentStop; preparationRecovery?:import('./preparation-recovery').PreparationRecovery; manualRetryHistory?:import('./manual-submission').ManualRetryAttempt[]; profileSync?:import('./application-profile-sync').ApplicationProfileSync; manualSubmission?:import('./manual-submission').ManualSubmission; verificationHandoff?:import('./verification-handoff').VerificationHandoff; id: string; jobId: string; draftId: string; draftVersion: number; text: string; candidate: Profile; applicantProfile?: ApplicantProfile; cv?: SelectedCv; employerConsent?:boolean; at: string; status: 'needs_action'|'queued'|'processing'|'applied'|'needs_attention'|'uncertain'|'failed'; reason: 'connection_required' | 'candidate_review_required' | 'cv_required' | 'materials_changed' | 'review_required' | 'authorization_required' | 'daily_limit' | 'below_minimum_match'; sourceUrl: string; agentAuthorizedAt?:string; reviewedForSubmissionAt?:string; agentVersion?:2; cvSha256?:string; coverLetter?:{letterId:string;version:number;text:string;key:string;name:string;type:string;sha256:string}; confirmedAnswers?:{question:string;value:string}[]; answerSave?:{at:string;count:number}; report?:Record<string,unknown>; receiptVerification?:{requestId:string;messageId:string;mailbox:string;sender:string;receivedAt:string;url:string;excerpt:string;policy:string} & {verifiedAt:string;previousResult?:ApplicationRequest['result']}; claim?:{renewalPauseVersion?:1;id:string;at:string;expiresAt:string;resultDelivery?:{id:string;hash:string}}; result?:{at:string;message:string;receipt?:string;evidence?:{url:string;text:string}} };
export type AccountDetails = { zipCode?:string; location?:string; address?:string; city?:string; state?:string; country?:string; phone?:string; expectedSalary?:SalaryFacts|null; ukVisaRequired?:boolean|null; usaVisaRequired?:boolean|null; canadaVisaRequired?:boolean|null; irelandVisaRequired?:boolean|null; ukRightToWork?:boolean|null; usaRightToWork?:boolean|null; canadaRightToWork?:boolean|null; irelandRightToWork?:boolean|null };
export type ApplicantProfile = {fullName:string;employerQuestions?:EmployerQuestion[]} & Pick<AccountDetails,'zipCode'|'location'|'address'|'city'|'state'|'country'|'phone'|'expectedSalary'|'ukVisaRequired'|'usaVisaRequired'|'canadaVisaRequired'|'irelandVisaRequired'|'ukRightToWork'|'usaRightToWork'|'canadaRightToWork'|'irelandRightToWork'>;
export function applicationProfile(state:State):ApplicantProfile{const p=state.accountProfile;return {employerQuestions:structuredClone(p?.employerQuestions||[]),fullName:p?.fullName||'',zipCode:p?.zipCode||'',location:p?.location||'',address:p?.address||'',city:p?.city||'',state:p?.state||'',country:p?.country||'',phone:p?.phone||'',expectedSalary:p?.expectedSalary?structuredClone(p.expectedSalary):null,ukVisaRequired:p?.ukVisaRequired??null,usaVisaRequired:p?.usaVisaRequired??null,canadaVisaRequired:p?.canadaVisaRequired??null,irelandVisaRequired:p?.irelandVisaRequired??null,ukRightToWork:p?.ukRightToWork??null,usaRightToWork:p?.usaRightToWork??null,canadaRightToWork:p?.canadaRightToWork??null,irelandRightToWork:p?.irelandRightToWork??null};}
export type AccountProfile = AccountDetails & { employerQuestions?:EmployerQuestion[]; fullName: string; headline: string; targetRole: string; completedAt: string };
export type ApplicationArchive = { applications:ApplicationRequest[]; drafts:Draft[]; at:string };
export type LastDecision = { jobId:string; decision:'pass'|'apply'|'save'; operationId:string; previousDisposition:Job['disposition']; previousSaved?:boolean; at:string; applicationId?:string; createdDraftId?:string };
export function savedJobListings(state:Pick<State,'jobs'|'applications'>){const requested=new Set(state.applications?.map(item=>item.jobId));return state.jobs.filter(job=>job.saved&&job.disposition==='open'&&!requested.has(job.id));}
export type State = { applicationSettings?:ApplySettings; applicationUsage?:{day:string;started:number}; profile: Profile; jobs: Job[]; drafts: Draft[]; attachments: Attachment[]; selectedCvId?:string; pendingFileDeletions?:Attachment[]; newApplicationAgent?:NewApplicationAgent; agentPairing?:{tokenHash:string;issuedAt:string;expiresAt:string}; theme: Theme; activity: Activity[]; resumeReview?: ResumeReview; applications?: ApplicationRequest[]; applicationArchive?:ApplicationArchive; applicationSafetyJobIds?:string[]; legacyCandidateFactsDeleted?:boolean; accountProfile?: AccountProfile; tutorialCompletedAt?: string; discovery?: { settings:JobSearch; lastSearch:DiscoveryReport }; lastDecision?:LastDecision; decisionOperations?:{id:string;signature:string}[] };
export class DomainError extends Error { constructor(message: string, public status = 400) { super(message); } }
// Legacy stored mode values are read as Automatic Apply; reads never requeue old requests.
export type ApplySettings={mode:'automatic';dailyLimit:number|null;minimumMatch:number;autoConsentAt?:string;tutorialSeen:boolean};
export function getApplySettings(state:State):ApplySettings{return{mode:'automatic',dailyLimit:null,minimumMatch:state.applicationSettings?.minimumMatch??0,autoConsentAt:state.applicationSettings?.autoConsentAt||(state.newApplicationAgent?.enabled?state.newApplicationAgent.issuedAt:undefined),tutorialSeen:state.applicationSettings?.tutorialSeen??false};}
export function applicationRunsToday(state:State,at=new Date().toISOString()){return state.applicationUsage?.day===at.slice(0,10)?state.applicationUsage.started:[...(state.applications||[]),...(state.applicationArchive?.applications||[])].filter(a=>a.claim?.at.slice(0,10)===at.slice(0,10)).length;}
export function applicationMatchScore(text:string,job:Job){if(!text.trim()||!job.skills.length)return null;const norm=(s:string)=>s.toLowerCase().replace(/[^a-z0-9+#.]+/g,' ').replace(/\.(?=\s|$)/g,' ').trim(),cv=' '+norm(text)+' ';return Math.round(100*job.skills.filter(s=>cv.includes(' '+norm(s)+' ')).length/job.skills.length);}
export function applicationPolicyIssue(state:State,job:Job,cvText:string,at:string,automatic=false){const settings=getApplySettings(state);if(automatic&&!settings.autoConsentAt)return 'authorization_required';const score=applicationMatchScore(cvText,job);if(settings.minimumMatch>0&&(score===null||score<settings.minimumMatch))return 'below_minimum_match';return '';}

// D1 caps a string/table row at 2,000,000 bytes. Leave room for row metadata.
// This is a per-record ceiling, not the combined workspace limit.
export const MAX_WORKSPACE_BYTES = 1_800_000;
export function workspacePayload(state:State):string {
  if(new TextEncoder().encode(JSON.stringify(state)).byteLength>MAX_WORKSPACE_CONTENT_BYTES)throw new DomainError('Your workspace storage is full. No new choice was saved. Your saved work is unchanged; storage maintenance is needed before another application can be added.',413);
  const payload=workspaceStorageJson(state);
  const {core,records}=workspaceStorageParts(state,payload);
  if(records.length>4000||[core,...records.map(r=>r.data)].some(row=>new TextEncoder().encode(JSON.stringify(row)).byteLength>MAX_WORKSPACE_BYTES))throw new DomainError('A workspace record is too large. No new choice was saved; your previous records are unchanged.',413);
  return payload;
}

const short = z.string().trim().max(200);
const skills = z.array(z.string().trim().min(1).max(100)).max(80);
const id = z.string().min(1).max(300);
const candidateLink = z.string().trim().max(2000).refine(value => { try { return !value || Boolean(safeJobUrl(value)); } catch { return false; } }, 'Use a public https:// link.').optional();
const accountDetails = {
  zipCode:z.string().trim().max(30).optional(), location:short.optional(), address:z.string().trim().max(500).optional(), city:short.optional(), state:short.optional(), country:short.optional(),
  phone:z.string().trim().transform(value=>value.replace(/[\s().-]/g,'')).refine(value=>!value||/^\+[1-9]\d{7,14}$/.test(value),'Use an international phone number, for example +2348012345678.').optional(),
  expectedSalary:z.object({amount:z.number().finite().positive().max(1_000_000_000_000),currency:z.enum(['USD','NGN','GBP','EUR','CAD','AUD','GHS','KES','ZAR','AED','INR','SGD']),period:z.enum(['year','month','hour'])}).strict().nullable().optional(),
  ukRightToWork:z.boolean().nullable().optional(), usaRightToWork:z.boolean().nullable().optional(), canadaRightToWork:z.boolean().nullable().optional(), irelandRightToWork:z.boolean().nullable().optional(),
  ukVisaRequired:z.boolean().nullable().optional(), usaVisaRequired:z.boolean().nullable().optional(), canadaVisaRequired:z.boolean().nullable().optional(), irelandVisaRequired:z.boolean().nullable().optional(),
};
const profile = z.object({ fullName: short, email: z.union([z.literal(''), z.string().email().max(254)]), skills, preferredRoles: z.array(short).max(20), resumeText: z.string().max(120000), reviewed: z.boolean(), githubRepositoryUrl: candidateLink, linkedInUrl: candidateLink, portfolioWebsiteUrl: candidateLink, location: short.optional(), totalExperienceYears: z.number().min(0).max(60).optional(), cybersecurityExperienceYears: z.number().min(0).max(60).optional(), currentSalary:z.object({amount:z.number().finite().positive().max(1_000_000_000_000),currency:z.enum(['USD','NGN','GBP','EUR','CAD','AUD','GHS','KES','ZAR','AED','INR','SGD']),period:z.enum(['year','month','hour'])}).strict().optional() }).strict().superRefine((value,ctx)=>{if(value.totalExperienceYears!==undefined&&value.cybersecurityExperienceYears!==undefined&&value.cybersecurityExperienceYears>value.totalExperienceYears)ctx.addIssue({code:z.ZodIssueCode.custom,message:'Cybersecurity experience cannot exceed total experience.'});});
export const actionSchema = z.discriminatedUnion('type', [
  z.object({type:z.literal('set_apply_settings'),mode:z.literal('automatic'),dailyLimit:z.number().int().positive().nullable().optional(),minimumMatch:z.number().int().min(0).max(100),authorizeAutomatic:z.boolean().optional(),tutorialSeen:z.boolean().optional()}).strict(),
  z.object({type:z.literal('delete_employer_answer'),questionId:id}).strict(),
  z.object({ type: z.literal('save_profile'), profile }).strict(),
  z.object({ type: z.literal('complete_onboarding'), fullName: short.min(1), headline: short, targetRole: short.min(1), ...accountDetails }).strict(),
  z.object({type:z.literal('draft_employer_answers'),questionId:id.optional()}).strict(),
  z.object({type:z.literal('save_employer_answer'),questionId:id,answer:z.string().trim().max(20000)}).strict(),
  z.object({ type: z.literal('complete_tutorial') }).strict(),
  z.object({ type:z.literal('clear_applications'), confirmation:z.literal('CLEAR_APPLICATIONS') }).strict(),
  z.object({ type:z.literal('restore_applications') }).strict(),
  z.object({ type: z.literal('add_job'), title: short.min(1), company: short.min(1), location: short, workMode: z.enum(['Remote', 'Hybrid', 'On-site', 'Unspecified']), url: z.string().max(2000), description: z.string().trim().min(20).max(20000), skills }).strict(),
  z.object({ type: z.literal('save_job'), jobId: id, saved: z.boolean(), operationId:z.string().uuid().optional() }).strict(),
  z.object({ type: z.literal('decide_job'), jobId: id, decision: z.enum(['pass', 'apply']), employerConsent:z.boolean().optional(), operationId:z.string().uuid().optional() }).strict(),
  z.object({type:z.literal('apply_jobs'),jobIds:z.array(id).min(5).max(10).refine(ids=>ids.length===5||ids.length===10,'Choose five or ten jobs.').refine(ids=>new Set(ids).size===ids.length,'Choose distinct jobs.'),cvId:id,operationId:z.string().uuid()}).strict(),
  z.object({ type: z.literal('undo_decision'), jobId: id, decisionId:z.string().uuid().optional(), operationId:z.string().uuid().optional() }).strict(),
  z.object({ type: z.literal('edit_draft'), draftId: id, text: z.string().max(20000), expectedVersion: z.number().int().positive() }).strict(),
  z.object({ type: z.literal('mark_ready'), draftId: id, expectedVersion: z.number().int().positive(), confirmation: z.literal('REVIEWED') }).strict(),
  z.object({ type: z.literal('refresh_application_materials'), applicationId: id }).strict(),
  z.object({ type: z.literal('queue_application_agent'), applicationId: id }).strict(),
  z.object({ type: z.literal('answer_application_questions'), applicationId:id, answers:z.array(z.object({question:z.string().trim().min(1).max(4000),value:z.string().trim().min(1).max(20000)}).strict()).min(1).max(200),confirmation:z.literal('CONFIRMED'),continueAgent:z.boolean().optional() }).strict(),
  z.object({ type: z.literal('review_resume') }).strict(),
]);
export type Action = z.infer<typeof actionSchema>;
export function decisionSignature(action:Extract<Action,{type:'decide_job'|'undo_decision'|'save_job'|'apply_jobs'}>){if(action.type==='apply_jobs')return JSON.stringify([action.type,action.jobIds,action.cvId]);return JSON.stringify([action.type,action.jobId,action.type==='save_job'?action.saved:action.type==='decide_job'?[action.decision,action.employerConsent===true]:action.decisionId||null]);}

export function emptyState(email = ''): State {
  return { profile: { fullName: '', email, skills: [], preferredRoles: [], resumeText: '', reviewed: false, githubRepositoryUrl: '', linkedInUrl: '', portfolioWebsiteUrl: '', location: '' }, jobs: [], drafts: [], attachments: [], theme: 'paper', activity: [] };
}
export function safeJobUrl(value: string) {
  if (!value) return '';
  let url: URL;
  try { url = new URL(value); } catch { throw new DomainError('Use a valid https:// employer listing URL.'); }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password || !host.includes('.') || /^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host) || host.endsWith('.local') || host.startsWith('[')) throw new DomainError('Use a public HTTPS employer listing URL without embedded credentials.');
  return url.href;
}
function unique(values: string[]) { return [...new Map(values.map(value => [value.toLowerCase(), value])).values()]; }
function normalize(value: string) { return value.toLowerCase().replace(/[^a-z0-9+#.]+/g, ' ').replace(/\.(?=\s|$)/g,' ').trim(); }
export function matchJob(state: State, job: Job) {
  const declared = state.profile.skills.map(normalize);
  const text = ` ${normalize(state.profile.resumeText)} `;
  const matched = job.skills.filter(skill => declared.includes(normalize(skill)) || text.includes(` ${normalize(skill)} `));
  const missing = job.skills.filter(skill => !matched.includes(skill));
  return { score: (CANDIDATE_FACTS_ENABLED ? state.profile.reviewed : state.profile.resumeText.trim().length >= 20) && job.skills.length ? Math.round(100 * matched.length / job.skills.length) : null, matched, missing, requirements: job.skills.length, basis: 'Coverage of supplied skills or recognized keywords mentioned in an imported description, compared with CV text and extracted skills. Mentions are not necessarily requirements. This is not an ATS score, a hiring probability, or verification of eligibility.' };
}
export function record(state: State, action: string, message: string, source: Activity['source'], at = new Date().toISOString()) {
  state.activity.unshift({ id: crypto.randomUUID(), at, action, message, source });
  state.activity = state.activity.slice(0, 200);
}
export function selectedCv(state:State):Attachment|undefined{return state.attachments.find(file=>file.id===state.selectedCvId);}
/** Keep Explore order while excluding vacancies already handled or protected against duplicates. */
export function bulkApplyCandidates(state:State,jobs:Job[]):Job[]{
  const blocked=new Set([...(state.applications||[]).flatMap(item=>[item.jobId,item.sourceUrl]),...(state.applicationArchive?.applications||[]).filter(item=>['applied','uncertain','processing'].includes(item.status)).flatMap(item=>[item.jobId,item.sourceUrl]),...(state.applicationSafetyJobIds||[]).flatMap(id=>[id,state.jobs.find(job=>job.id===id)?.url])]);
  const seen=new Set<string>();
  return jobs.filter(job=>{if(job.sample||job.saved||job.disposition!=='open'||job.source?.availability==='closed'||blocked.has(job.id)||blocked.has(job.url)||seen.has(job.url))return false;seen.add(job.url);return true;});
}
export function cvSnapshot(file:Attachment):SelectedCv{return {fileId:file.id,name:file.name,type:file.type,size:file.size};}
function invalidateUnsent(state:State,retainOriginalCv=false){state.applications?.forEach(item=>{if(retainOriginalCv&&item.agentVersion===2&&item.cv)return;if(['queued','needs_action','needs_attention','failed'].includes(item.status)){item.status='needs_action';item.reason='materials_changed';delete item.agentAuthorizedAt;delete item.confirmedAnswers;delete item.answerSave;}});}
export function activateCv(state:State,file:Attachment,extracted:{text:string;format:'PDF'|'DOCX'|'TXT';pages?:number;warnings:string[]},at=new Date().toISOString()){
  const facts=extractCandidateFacts(extracted.text);
  state.profile={...state.profile,fullName:facts.fullName||'',email:facts.email||'',skills:facts.skills||[],preferredRoles:facts.preferredRoles||[],githubRepositoryUrl:facts.githubRepositoryUrl||'',linkedInUrl:facts.linkedInUrl||'',portfolioWebsiteUrl:facts.portfolioWebsiteUrl||'',location:facts.location||'',resumeText:extracted.text,reviewed:false};
  state.selectedCvId=file.id;
  state.resumeReview=analyzeResume(state.profile,at);
  state.resumeReview.source={fileId:file.id,name:file.name,format:extracted.format,pages:extracted.pages,warnings:extracted.warnings};
  saveFileReview(state);
  invalidateUnsent(state,true);
  state.drafts.forEach(draft=>{if(draft.status==='ready'){draft.status='draft';draft.version++;draft.updatedAt=at;}});
  return facts;
}
function getJob(state: State, jobId: string) { const job = state.jobs.find(item => item.id === jobId); if (!job) throw new DomainError('That job is not in your workspace.', 404); return job; }
function getDraft(state: State, draftId: string) { const draft = state.drafts.find(item => item.id === draftId); if (!draft) throw new DomainError('That draft is not in your workspace.', 404); return draft; }

export function reduceAction(before: State, action: Action, source: Activity['source'], at = new Date().toISOString()): { state: State; message: string } {
  const state = liveState(before);
  const operationId='operationId' in action?action.operationId:undefined;
  const signature=action.type==='decide_job'||action.type==='undo_decision'||action.type==='save_job'||action.type==='apply_jobs'?decisionSignature(action):'';
  if(operationId){const previous=state.decisionOperations?.find(item=>item.id===operationId);if(previous){if(previous.signature!==signature)throw new DomainError('This choice identifier was already used for another action.',409);return {state,message:'This choice was already saved. No duplicate action was created.'};}}
  let message = '';
  if(action.type==='apply_jobs'){
    if(![5,10].includes(action.jobIds.length)||new Set(action.jobIds).size!==action.jobIds.length)throw new DomainError('Choose five or ten distinct jobs.');
    const cv=selectedCv(state);
    if(!cv||cv.id!==action.cvId||state.profile.resumeText.trim().length<20)throw new DomainError('Choose a readable uploaded CV in CV review before applying to these jobs.',409);
    const jobs=action.jobIds.map(id=>getJob(state,id));
    if(bulkApplyCandidates(state,jobs).length!==jobs.length)throw new DomainError('One of these vacancies changed or already has an application. Reload Explore before applying; no new requests were saved.',409);
    // Build the entire batch in memory; the existing owner-scoped revision write saves it once.
    // Individual Apply rules still enforce destination, authorization and duplicate safeguards.
    let batch=state;
    for(const job of [...jobs].reverse())batch=reduceAction(batch,{type:'decide_job',jobId:job.id,decision:'apply'},source,at).state;
    Object.assign(state,batch);delete state.lastDecision;
    const ids=new Set(jobs.map(job=>job.id)),queued=state.applications!.filter(item=>ids.has(item.jobId)&&item.status==='queued').length;
    message=`${jobs.length} Apply requests saved with ${cv.name}. ${queued} queued for your agent${queued<jobs.length?`; ${jobs.length-queued} need attention in Applications`:''}. Employer submission is not yet confirmed.`;
  } else if (action.type === 'complete_onboarding') {
    const {type:_,...details}=action;
    state.accountProfile = {...state.accountProfile,...details,completedAt:at};
    message = 'Your account profile is saved. Open your workspace to review your CV and explore jobs.';
  } else if(action.type==='draft_employer_answers'){
    const cv=selectedCv(state),questions=state.accountProfile?.employerQuestions||[];
    if(!cv||state.resumeReview?.source?.fileId!==cv.id||!state.profile.resumeText.trim())throw new DomainError('Select and review a readable CV before generating answers.',409);
    if(action.questionId&&!questions.some(q=>q.id===action.questionId))throw new DomainError('That saved question is no longer available.',404);
    let generated=0,needsYou=0,preserved=0;
    for(const item of questions){
      if(action.questionId&&item.id!==action.questionId||!openEndedQuestion(item.question,item.fieldType))continue;
      if(item.source==='user'&&!action.questionId){if(item.generationNote?.includes('not to use AI-written'))delete item.generationNote;preserved++;continue;}
      const job=state.jobs.find(job=>job.id===item.jobId);
      const context=job||{title:state.accountProfile?.targetRole||'advertised',company:'',description:'',skills:state.profile.skills};
      const drafted=draftEmployerProse(item.question,item.fieldType,state.profile.resumeText,context);
      item.generationNote=drafted.reason;item.updatedAt=at;
      if(!drafted.answer){needsYou++;if(item.source==='cv_and_job'){item.answer='';item.status='needs_details';item.source='missing';}continue;}
      item.answer=drafted.answer;item.evidence=drafted.evidence;item.source='cv_and_job';item.status='answered';item.aiDraft=true;item.jobSpecific=true;item.reusePolicy='job_only';generated++;
    }
    message=`Generated ${generated} CV-grounded draft${generated===1?'':'s'}. ${preserved} saved answer${preserved===1?' was':'s were'} kept. ${needsYou} question${needsYou===1?' needs':'s need'} your own wording or more CV evidence. No application was queued or submitted.`;
  } else if(action.type==='save_employer_answer'){
    const item=state.accountProfile?.employerQuestions?.find(q=>q.id===action.questionId);
    if(!item)throw new DomainError('That saved question is no longer available.',404);
    if(item.multiple&&action.answer&&parseMultipleAnswer(action.answer,item.options)===null)throw new DomainError('Choose captured employer options for this multi-select answer.',409);
    const matches=state.accountProfile!.employerQuestions!.filter(row=>employerQuestionKey(row.question)===employerQuestionKey(item.question)&&answerControlGroup(row.fieldType)===answerControlGroup(item.fieldType));
    const reference=manualAnswerOnly(item.question,[...matches.flatMap(row=>row.options),action.answer]);
    for(const row of matches){
      row.jobSpecific=false;row.reusePolicy=reference?'manual_only':'exact_question';
      row.aiDraft=row.aiDraft||row.source==='cv_and_job';row.answer=action.answer;row.source='user';row.status=action.answer?'answered':'needs_details';
      row.evidence=reference?'Personal reference supplied in Answers library; not automatic verification or employer consent.':'Answer supplied directly in Answers library for this question across employers.';
      row.updatedAt=at;delete row.originRequestId;delete row.generationNote;
    }
    message=reference?'Reference answer saved. The agent still pauses for employer verification or consent.':'Answer saved for all employers. The agent will reuse it wherever this question appears and the offered choices match.';
  } else if (action.type === 'complete_tutorial') {
    state.tutorialCompletedAt ||= at;
    message = 'Tutorial saved. You can replay it from Settings.';
  } else if (action.type === 'clear_applications') {
    if(state.applications?.some(item=>item.status==='processing'))throw new DomainError('Wait for the application in progress to finish or pause before clearing the list.',409);
    const applications=state.applications||[],drafts=state.drafts;
    if(!applications.length&&!drafts.length)return {state,message:'Your applications list is already empty.'};
    const archived=state.applicationArchive||{applications:[],drafts:[],at};
    const known=new Set(archived.applications.map(item=>item.id)),knownDrafts=new Set(archived.drafts.map(item=>item.id));
    for(const item of applications){
      const copy=structuredClone(item);delete copy.agentAuthorizedAt;
      if(copy.status==='queued'){copy.status='needs_action';delete copy.claim;}
      if(!known.has(copy.id))archived.applications.push(copy);
      const job=state.jobs.find(job=>job.id===item.jobId);
      if(job&&job.disposition==='apply_requested'&&!['applied','uncertain'].includes(item.status)){job.disposition='open';delete job.previousDisposition;delete job.decidedAt;}
    }
    for(const draft of drafts)if(!knownDrafts.has(draft.id))archived.drafts.push(structuredClone(draft));
    archived.at=at;state.applicationArchive=archived;state.applications=[];state.drafts=[];delete state.lastDecision;
    message=`Cleared ${applications.length} applications and ${drafts.length} drafts. Restore cleared applications can recover them; no employer application was withdrawn.`;
  } else if (action.type === 'restore_applications') {
    const archived=state.applicationArchive;
    if(!archived)throw new DomainError('There are no cleared applications to restore.',409);
    if(state.applications?.some(item=>item.status==='processing'))throw new DomainError('Wait for the application in progress before restoring cleared records.',409);
    const jobs=new Set(state.jobs.map(job=>job.id)),activeJobs=new Set(state.applications?.map(item=>item.jobId)||[]);
    const restored=archived.applications.filter(item=>jobs.has(item.jobId)&&!activeJobs.has(item.jobId));
    for(const item of restored){delete item.agentAuthorizedAt;if(item.status==='queued'){item.status='needs_action';delete item.claim;}const job=state.jobs.find(job=>job.id===item.jobId)!;job.disposition='apply_requested';}
    state.applications=[...(state.applications||[]),...restored];
    const activeDrafts=new Set(state.drafts.map(item=>item.jobId));
    state.drafts.push(...archived.drafts.filter(item=>jobs.has(item.jobId)&&!activeDrafts.has(item.jobId)));
    archived.applications=archived.applications.filter(item=>!restored.some(saved=>saved.id===item.id));
    archived.drafts=archived.drafts.filter(item=>!state.drafts.some(saved=>saved.id===item.id));
    if(!archived.applications.length&&!archived.drafts.length)delete state.applicationArchive;
    delete state.lastDecision;
    message=`Restored ${restored.length} application records. Nothing was queued or sent.`;
  } else if(action.type==='set_apply_settings'){
    if(action.mode!=='automatic')throw new DomainError('Only Automatic Apply is supported.',400);
    const previous=getApplySettings(state),consent=action.authorizeAutomatic?at:previous.autoConsentAt;
    if(!consent)throw new DomainError('Read and authorize automatic applications before enabling automatic mode.',409);
    state.applicationSettings={mode:action.mode,dailyLimit:null,minimumMatch:action.minimumMatch,...(consent?{autoConsentAt:consent}:{}),tutorialSeen:action.tutorialSeen??previous.tutorialSeen};
    message='Automatic Apply settings saved. Application runs have no daily limit.';
  } else if(action.type==='delete_employer_answer'){
    const bank=state.accountProfile?.employerQuestions;if(!bank?.some(q=>q.id===action.questionId))throw new DomainError('This saved answer no longer exists.',404);state.accountProfile!.employerQuestions=bank.filter(q=>q.id!==action.questionId);invalidateUnsent(state,true);message='Saved answer removed from your reusable library. Existing application records remain.';
  } else if (action.type === 'save_profile') {
    if (action.profile.reviewed && (!action.profile.fullName || !action.profile.email || action.profile.resumeText.trim().length < 20)) throw new DomainError('Add your name, email and résumé text before confirming the facts.');
    state.profile = {...state.profile, ...action.profile, skills: unique(action.profile.skills), preferredRoles: unique(action.profile.preferredRoles)};
    if (JSON.stringify(state.profile) !== JSON.stringify(before.profile)) {
      if(state.profile.resumeText!==before.profile.resumeText)delete state.selectedCvId;
      state.resumeReview=state.profile.resumeText.trim().length>=20?analyzeResume(state.profile,at):undefined;
      if(state.resumeReview&&state.profile.resumeText===before.profile.resumeText&&before.resumeReview?.source)state.resumeReview.source=structuredClone(before.resumeReview.source);
      saveFileReview(state);
    }
    if (JSON.stringify(state.profile) !== JSON.stringify(before.profile)) invalidateUnsent(state);
    // A changed candidate profile invalidates readiness of previously reviewed drafts.
    if (JSON.stringify(state.profile) !== JSON.stringify(before.profile)) state.drafts.forEach(draft => { if (draft.status === 'ready') { draft.status = 'draft'; draft.version++; draft.updatedAt = at; } });
    message = state.profile.reviewed ? 'Candidate facts reviewed and saved.' : 'Profile saved. Review the facts before using application materials.';
  } else if (action.type === 'add_job') {
    if (state.jobs.length >= 200) throw new DomainError('This pilot supports 200 saved listings. Export your workspace before adding more.', 409);
    const url = safeJobUrl(action.url);
    if (!url) throw new DomainError('Add the original public HTTPS job listing URL.');
    if (url && state.jobs.some(job => job.url === url)) throw new DomainError('That listing URL is already in your workspace.', 409);
    state.jobs.unshift({ id: crypto.randomUUID(), title: action.title, company: action.company, location: action.location, workMode: action.workMode, url, description: action.description, skills: unique(action.skills), sample: false, saved: false, disposition: 'open', createdAt: at });
    message = 'Listing saved with its source. Availability has not been independently verified.';
  } else if (action.type === 'save_job') {
    const job=getJob(state,action.jobId);
    if(action.saved&&!job.saved)state.lastDecision={jobId:job.id,decision:'save',operationId:operationId||crypto.randomUUID(),previousDisposition:job.disposition,previousSaved:job.saved,at};
    if(!action.saved&&state.lastDecision?.jobId===job.id&&state.lastDecision.decision==='save')delete state.lastDecision;
    job.saved = action.saved;
    message = action.saved ? 'Job saved for later.' : 'Job removed from saved listings.';
  } else if (action.type === 'decide_job') {
    const job = getJob(state, action.jobId);
    const previousDisposition=job.disposition,previousSaved=job.saved;
    const decisionId=operationId||crypto.randomUUID();
    if (action.decision === 'apply') {
      if(state.applicationSafetyJobIds?.some(id=>id===job.id||state.jobs.find(item=>item.id===id)?.url===job.url))throw new DomainError('A previous application to this vacancy was submitted or had an uncertain outcome. Deleting its tracker record does not make it safe to submit again. Check with the employer.',409);
      if(state.applicationArchive?.applications.some(item=>['applied','uncertain','processing'].includes(item.status)&&(item.jobId===job.id||item.sourceUrl===job.url)))throw new DomainError('A cleared record shows this vacancy may already have received your application. Restore cleared applications and check its outcome before applying again.',409);
      if (job.source?.availability === 'closed') throw new DomainError('This vacancy is no longer listed on its employer board. Choose another role.', 409);
      if (!safeJobUrl(job.url)) throw new DomainError('Add the original job listing URL before applying.', 409);
      const existing = state.applications?.find(item => item.jobId === job.id);
      if (existing) return {state, message: 'This application already needs action in Applications. No duplicate request was created; nothing has been submitted.'};
      let draft = state.drafts.find(item => item.jobId === job.id);
      let createdDraftId:string|undefined;
      if (!draft) {
        draft = { id: `draft-${decisionId}`, jobId: job.id, text: coverLetter(job,state.profile), status: 'draft', version: 1, createdAt: at, updatedAt: at };
        createdDraftId=draft.id;
        state.drafts.unshift(draft);
      }
      const cv=selectedCv(state);
      const request: ApplicationRequest = { id: `request-${decisionId}`, jobId: job.id, draftId: draft.id, draftVersion: draft.version, text: draft.text, candidate: structuredClone(state.profile), ...(cv?{cv:cvSnapshot(cv)}:{}), at, status:'needs_action', reason: !cv?'cv_required':CANDIDATE_FACTS_ENABLED&&!state.profile.reviewed?'candidate_review_required':'connection_required', sourceUrl: job.url };
      if(cv&&!!state.newApplicationAgent?.enabled){
        const policy=applicationPolicyIssue(state,job,request.candidate.resumeText,at,true);if(policy){request.reason=policy;}else{request.status='queued';request.agentVersion=2;request.agentAuthorizedAt=at;}
      }
      state.applications = [request, ...(state.applications || [])];
      job.disposition = 'apply_requested';
      job.saved=false;
      state.lastDecision={jobId:job.id,decision:'apply',operationId:decisionId,previousDisposition,previousSaved,at,applicationId:request.id,createdDraftId};
      message = !cv?'Apply request saved without a CV. Choose an uploaded CV in CV review and attach it in Applications; nothing has been sent.':CANDIDATE_FACTS_ENABLED&&!state.profile.reviewed?'Apply request saved with your chosen CV. Review candidate facts before using the materials; nothing has been sent.':'Apply request saved with your chosen CV. Review the CV and draft before using them; nothing has been sent.';
      if(request.status==='queued')message='Queued for your application agent with the chosen CV. Stay in Explore; progress and any questions appear in Applications.';
    } else {
      if (state.applications?.some(item => item.jobId === job.id)) throw new DomainError('An Apply request already exists for this job. Open Applications.', 409);
      job.previousDisposition = job.disposition; job.decidedAt = at; job.disposition = 'passed';
      job.saved=false;
      state.lastDecision={jobId:job.id,decision:'pass',operationId:decisionId,previousDisposition,previousSaved,at};
      message = 'Job rejected. Undo can restore your latest choice.';
    }
  } else if (action.type === 'undo_decision') {
    const job = getJob(state, action.jobId);
    const last=state.lastDecision;
    if(!last||last.jobId!==job.id||(action.decisionId&&action.decisionId!==last.operationId))throw new DomainError('Only your latest job choice can be undone. Reload your saved workspace.',409);
    if(last.decision==='apply'){
      const request=state.applications?.find(item=>item.id===last.applicationId&&item.jobId===job.id);
      if(!request||!['needs_action','queued'].includes(request.status))throw new DomainError('Only an unsent, unclaimed Apply request can be undone.',409);
      state.applications=state.applications!.filter(item=>item.id!==request.id);
      // Preserve pre-existing or edited drafts; undo never erases the user's work.
      state.drafts=state.drafts.filter(draft=>!(draft.id===last.createdDraftId&&draft.version===1&&draft.status==='draft'&&draft.text===request.text));
    }else if(last.decision==='save'){
      if(!job.saved||job.disposition!==last.previousDisposition)throw new DomainError('This saved choice changed and can no longer be undone.',409);
      job.saved=last.previousSaved??false;
    }else if(job.disposition!=='passed'||state.applications?.some(item=>item.jobId===job.id))throw new DomainError('This choice changed and can no longer be undone.',409);
    if(last.decision!=='save'){job.disposition=last.previousDisposition;if(last.previousSaved!==undefined)job.saved=last.previousSaved;delete job.previousDisposition;delete job.decidedAt;}
    delete state.lastDecision;
    message = 'Last job choice undone.';
  } else if (action.type === 'edit_draft') {
    const draft = getDraft(state, action.draftId);
    if (draft.version !== action.expectedVersion) throw new DomainError('This draft changed. Reload it before saving.', 409);
    draft.text = action.text; draft.status = 'draft'; draft.version++; draft.updatedAt = at;
    state.applications?.filter(item => item.draftId === draft.id&&['queued','needs_action','needs_attention','failed'].includes(item.status)).forEach(item => { item.reason = 'materials_changed';item.status='needs_action';delete item.agentAuthorizedAt; });
    message = 'Draft edited and saved. Earlier versions remain in server history; review is required again.';
  } else if (action.type === 'mark_ready') {
    const draft = getDraft(state, action.draftId);
    if (draft.version !== action.expectedVersion) throw new DomainError('This draft changed. Reload it before reviewing.', 409);
    if ((CANDIDATE_FACTS_ENABLED && !state.profile.reviewed) || (!CANDIDATE_FACTS_ENABLED && !state.profile.reviewed && !selectedCv(state)) || draft.text.trim().length < 20) throw new DomainError(CANDIDATE_FACTS_ENABLED?'Review your profile and complete the draft first.':'Choose a saved CV and complete the draft before marking it reviewed.', 409);
    draft.status = 'ready'; draft.version++; draft.updatedAt = at;
    message = 'Draft marked ready for manual application. It has not been submitted.';
  } else if (action.type === 'refresh_application_materials') {
    const request=state.applications?.find(item=>item.id===action.applicationId);
    if(!request)throw new DomainError('Apply request not found.',404);
    if(!['needs_action','queued','needs_attention','failed'].includes(request.status))throw new DomainError('This application cannot be changed while being sent or after submission.',409);
    const cv=selectedCv(state);
    if(!cv)throw new DomainError('Choose an uploaded CV in CV review before attaching it to this request.',409);
    const draft=getDraft(state,request.draftId);
    const cvChanged=request.cv?.fileId!==cv.id;
    request.cv=cvSnapshot(cv);
    if(cvChanged)delete request.coverLetter;
    request.candidate=structuredClone(state.profile);
    request.text=draft.text;
    request.draftVersion=draft.version;
    request.reason=CANDIDATE_FACTS_ENABLED&&!state.profile.reviewed?'candidate_review_required':'connection_required';
    request.status='needs_action';delete request.agentAuthorizedAt;delete request.claim;delete request.result;delete request.confirmedAnswers;delete request.answerSave;
    message=CANDIDATE_FACTS_ENABLED?`${cv.name} and current candidate facts attached to the unsent Apply request. No employer has received it.`:`${cv.name} attached to the unsent Apply request. Review its draft before using it. No employer has received it.`;
  } else if (action.type === 'answer_application_questions') {
    const request=state.applications?.find(item=>item.id===action.applicationId);
    if(!request||!canEditApplicationQuestions(request))throw new DomainError('Answers can be saved only before a known unsent application.',409);
    const questions=applicationFormQuestions(request,state.accountProfile?.employerQuestions||[]);
    if(!state.accountProfile)throw new DomainError('Save your Account Profile before saving reusable employer answers.',409);
    if(action.answers.some(answer=>!questions.some(item=>item.question===answer.question)))throw new DomainError('Answer only the questions recorded for this application.',409);
    const supplied=action.answers.map(answer=>{const entry=questions.find(q=>q.question===answer.question)!,choices=applicationQuestionChoices(request,entry,state.accountProfile?.employerQuestions||[]);if(choices.isDropdown&&(!choices.options.length||(choices.multiple?parseMultipleAnswer(answer.value,choices.options)===null:!choices.options.includes(answer.value))))throw new DomainError('Choose an option captured from this employer dropdown before saving.',409);if(choices.isCheckbox&&!checkboxAnswer(answer.value))throw new DomainError('Select or clear the captured employer checkbox before saving.',409);return {...answer,value:choices.isCheckbox?checkboxAnswer(answer.value):choices.multiple?JSON.stringify(parseMultipleAnswer(answer.value,choices.options)):answer.value};});
    const combined=new Map((request.confirmedAnswers||[]).map(answer=>[answer.question,answer]));supplied.forEach(answer=>combined.set(answer.question,answer));
    request.confirmedAnswers=[...combined.values()].slice(-200);request.status='needs_action';delete request.agentAuthorizedAt;
    const remembered=supplied.map(answer=>{const entry=questions.find(q=>q.question===answer.question)!,choices=applicationQuestionChoices(request,entry,state.accountProfile?.employerQuestions||[]);return {...answer,fieldType:choices.isCheckbox?'checkbox':choices.isDropdown?(entry.field_type==='select'?'select':'combobox'):String(entry.field_type||'text'),options:choices.options,multiple:choices.multiple,optionsTruncated:choices.truncated};});
    request.answerSave={at,count:action.answers.length};
    if(!rememberConfirmedEmployerAnswers(state,request,remembered,at))throw new DomainError('Your workspace has reached its safe storage size limit. No answers were saved; your CV, answers library and applications are unchanged. Storage maintenance is required.',409);
    message='Answers saved to this application and Answers library. Future matching questions can reuse them; verification and employer consent remain reference-only. No application was queued or submitted.';
    if(action.continueAgent){
      if(applicationVerificationQuestions(request,state.accountProfile.employerQuestions||[]).length&&!canPrepareApplicationVerification(request,state.accountProfile.employerQuestions||[])){
        request.status='needs_attention';
        message='Your answers are saved. This employer requires verification on its original website. Saving an answer here cannot complete that check, so the application was not restarted.';
        request.result={...request.result,at,message};
      }else try{
        const preparingVerification=canPrepareApplicationVerification(request,state.accountProfile.employerQuestions||[]);
        const queued=reduceAction(state,{type:'queue_application_agent',applicationId:request.id},source,at);
        Object.assign(state,queued.state);
        message=preparingVerification?'Answers saved to this application and Answers library. The agent will prepare this unsent form, then wait for you to answer the human or AI dropdown in its exact browser.':'Answers saved to this application and Answers library. Your application agent will continue automatically with these answers.';
      }catch(error){
        if(!(error instanceof DomainError))throw error;
        message='Answers saved to this application and Answers library. The agent could not continue yet: '+error.message;
      }
    }
  } else if (action.type === 'queue_application_agent') {
    const request=state.applications?.find(item=>item.id===action.applicationId);
    if(request?.agentStop)throw new DomainError('You stopped this application’s agent. It will not restart automatically.',409);
    if(request?.report?.journey&&typeof request.report.journey==='object'&&(request.report.journey as Record<string,unknown>).possible_delivery===true)throw new DomainError('The previous run may have delivered this application. Verify the employer outcome before any retry.',409);
    if(!request||!['needs_action','needs_attention','failed'].includes(request.status))throw new DomainError('Only an unsent request with a known outcome can be queued.',409);
    if(!state.newApplicationAgent?.enabled)throw new DomainError('Connect the new application agent in Settings first.',409);
    if(!request.cv||!state.attachments.some(file=>file.id===request.cv?.fileId))throw new DomainError('Attach an available CV to this request first.',409);
    if(request.reason==='materials_changed')throw new DomainError('Update this request with the chosen CV before queuing it.',409);
    const job=getJob(state,request.jobId),policy=applicationPolicyIssue(state,job,request.candidate.resumeText,at);if(policy)throw new DomainError('This request does not meet your minimum match setting. Review your CV or application settings.',409);
    request.reviewedForSubmissionAt=at;request.reason='connection_required';request.status='queued';request.agentVersion=2;request.agentAuthorizedAt=at;delete request.claim;delete request.result;delete request.report;
    message='Request queued for the application agent. It will pause if information or employer confirmation is missing.';
  } else if (action.type === 'review_resume') {
    if (state.profile.resumeText.trim().length < 20) throw new DomainError('Paste or import your CV text and save it before reviewing.');
    const reviewSource=state.resumeReview?.source;
    const facts=extractCandidateFacts(state.profile.resumeText);
    const previousProfile=structuredClone(state.profile);
    state.profile={...state.profile,...facts};
    const factsChanged=JSON.stringify(state.profile)!==JSON.stringify(previousProfile);
    if(factsChanged){
      state.profile.reviewed=false;
      invalidateUnsent(state);
      state.drafts.forEach(draft=>{if(draft.status==='ready'){draft.status='draft';draft.version++;draft.updatedAt=at;}});
    }
    state.resumeReview = analyzeResume(state.profile, at);
    if(reviewSource)state.resumeReview.source=reviewSource;
    saveFileReview(state);
    const fields=Object.keys(facts).map(key=>({fullName:'name',email:'email',skills:'skills',preferredRoles:'preferred roles',githubRepositoryUrl:'GitHub repository',linkedInUrl:'LinkedIn link',portfolioWebsiteUrl:'portfolio website',location:'location'}[key as keyof typeof facts]));
    message = CANDIDATE_FACTS_ENABLED?`CV rechecked: ${state.resumeReview.score}/100. ${fields.length?`Candidate facts refreshed from saved CV: ${fields.join(', ')}. ${factsChanged?'Review the changed facts and confirm accuracy.':'No values changed.'}`:'No candidate details were clear enough to refill.'} Employer ATS scores can differ.`:`CV rechecked: ${state.resumeReview.score}/100. Check the score, recommendations and application drafts before using them. Employer ATS scores can differ.`;
  }
  if(operationId)state.decisionOperations=[...(state.decisionOperations||[]),{id:operationId,signature}].slice(-100);
  record(state, action.type, message, source, at);
  workspacePayload(state);
  return {state, message};
}

export function analyzeResume(profile: Profile, at = new Date().toISOString()): ResumeReview {
  const text=profile.resumeText.trim(),lines=text.split(/\n/).map(line=>line.trim()).filter(Boolean),words=text?text.split(/\s+/).length:0;
  const email=/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(text);
  const phone=lines.slice(0,8).some(line=>(line.match(/\+?\(?\d[\d ()\-.]{5,}\d/g)||[]).some(value=>{const count=value.replace(/\D/g,'').length;return count>=7&&count<=15&&!/^\d{4}\s*[-–]\s*\d{4}$/.test(value.trim());}));
  const groups:[string,string][]=[['Summary','summary|professional summary|profile|professional profile|objective'],['Experience','experience|work experience|professional experience|employment history|work history|projects|project experience'],['Skills','skills|technical skills|core skills|core competencies|technologies'],['Education','education|qualifications|education and certifications|education & certifications']];
  const found=groups.filter(([,names])=>new RegExp(`^\\s*(?:${names})\\s*(?::.*)?$`,'im').test(text));
  const missing=groups.filter(group=>!found.includes(group)).map(([name])=>name);
  const bullets=lines.filter(line=>/^(?:[-•*●▪◦‣–—]|\d+[.)])\s+/.test(line));
  const actionPattern=/\b(investigated|built|reduced|improved|automated|documented|triaged|reviewed|monitored|implemented|led|analyzed|analysed|developed|supported|configured|secured|detected|resolved|responded|assessed|managed|tested|remediated)\b/i;
  const actionLines=bullets.filter(line=>actionPattern.test(line));
  const measured=bullets.filter(line=>/\b\d+[\d,.]*\s*(%|hours?|minutes?|alerts?|incidents?|users?|systems?|reports?|controls?|endpoints?|vulnerabilities|per\b)/i.test(line));
  const keywords=['SIEM','Splunk','Python','Linux','AWS','Azure','Incident response','Threat hunting','Vulnerability management','Penetration testing','IAM','NIST','ISO 27001','Security monitoring','EDR','SQL','Networking','Firewalls','SOC'];
  const has=(value:string,where:string)=>new RegExp(`(^|[^a-z0-9])${value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}([^a-z0-9]|$)`,'i').test(where);
  const declared=profile.skills.length?unique(profile.skills):keywords.filter(skill=>has(skill,text));
  const covered=declared.filter(skill=>has(skill,text));
  const context=covered.filter(skill=>lines.some(line=>actionPattern.test(line)&&has(skill,line)));
  const coverage=profile.skills.length?covered.length/profile.skills.length:Math.min(1,covered.length/4);
  const checks:ResumeCheck[]=[
    {title:'Contact details',points:(email?10:0)+(phone?5:0),possible:15,evidence:`Email address: ${email?'found':'not found'}. Phone-like number: ${phone?'found':'not found'}.`,suggestion:`Add ${!email&&!phone?'a contact email and phone number':!email?'a contact email':'a contact phone number'} as readable text in your CV header. Check that the details are current.`},
    {title:'Clear sections',points:Math.round(15*found.length/4),possible:15,evidence:`${found.length}/4 section types found: ${found.map(([name])=>name).join(', ')||'none'}.`,suggestion:`Add clear ${missing.join(', ')} headings where relevant. Use projects to demonstrate experience if you are early in your career.`},
    {title:'Evidence of impact',points:Math.min(20,measured.length*10),possible:20,evidence:`${measured.length} bullet(s) include a number with a recognized measure.`,suggestion:'Add truthful scope or outcomes to relevant experience bullets: alerts reviewed, systems supported, time saved or incidents handled. Use numbers only when you can support them.'},
    {title:'Specific action bullets',points:Math.min(20,actionLines.length*5),possible:20,evidence:`${actionLines.length} bullet(s) describe a recognized action.`,suggestion:'Start experience or project bullets with a specific action and explain what you did. For example: Investigated [type of incident] using [tool], then documented [your actual findings]. Replace brackets only with facts.'},
    {title:'Skills with evidence',points:Math.round(8*coverage)+Math.min(7,context.length*4),possible:15,evidence:`${covered.length} ${profile.skills.length?'of '+profile.skills.length+' declared skills':'recognized cybersecurity skills'} found; ${context.length} appear in action-oriented lines.`,suggestion:'List relevant tools and skills that you actually have, then show where you used them in experience or projects. Avoid repeating keywords without evidence.'},
    {title:'Length and readability',points:(words>=180&&words<=900?10:words>=80&&words<=1200?5:0)+(bullets.length>=3?5:0),possible:15,evidence:`${words} words; ${bullets.length} readable bullet(s). Graphics and visual layout are not scored.`,suggestion:[words<180?'Add concise, relevant experience or project detail. CV length depends on experience; avoid padding.':words>900?'Keep the strongest relevant content and remove repetition. CV length depends on experience.':'Keep your content concise and relevant.',bullets.length<3?'Use at least three readable bullets for experience or projects.':'Your bullet structure is readable; check that a plain-text copy reads in the right order.'].join(' ')},
  ];
  return {score:checks.reduce((sum,check)=>sum+check.points,0),words,at,checks};
}


export const connectionStatus = { jobDiscovery: {greenhouse:'available',lever:'available',method:'public_employer_boards',refresh:'on_request'}, applicationSubmission: 'browser_runner_required', automaticApplications: false, message: 'Connect the new CV application agent in Settings and keep its browser runner open. Requests become Applied only after a confirmation is reported.' } as const;

export function liveState(input: State): State {
  const state = expandWorkspaceStorage(input) as State & {demo?: boolean; submissions?: unknown};
  delete state.demo; delete state.submissions;
  if(state.accountProfile)delete (state.accountProfile as AccountProfile & {yearsExperience?:unknown}).yearsExperience;
  delete (state as State & {receiptChecksEnabled?:boolean}).receiptChecksEnabled;
  if(state.applicationSettings){state.applicationSettings.mode='automatic';state.applicationSettings.dailyLimit=null;}
  state.jobs = state.jobs.filter(job => !job.sample);
  const jobs = new Set(state.jobs.map(job => job.id));
  state.drafts = state.drafts.filter(draft => jobs.has(draft.jobId));
  state.applications = (state.applications || []).filter(item => jobs.has(item.jobId));
  if(state.selectedCvId&&!state.attachments.some(file=>file.id===state.selectedCvId))delete state.selectedCvId;
  for (const job of state.jobs) if ((job.disposition as string) === 'prepared') {
    job.disposition = 'open'; delete job.previousDisposition; delete job.decidedAt;
  }
  state.activity = state.activity.filter(item => (item.source as string) !== 'example' && !['load_examples','simulate_apply'].includes(item.action));
  return state;
}

export function retireLocalAgent(input: State): State {
  const state=liveState(input);
  // Old pairing hashes remain in immutable history, but are not exposed or
  // carried into current writes. The retired endpoints reject every token.
  delete state.agentPairing;
  for(const request of state.applications||[]){
    if(request.agentVersion===2)continue;
    if(request.status==='queued'){
      request.status='needs_action';
      delete request.agentAuthorizedAt;
      delete request.claim;
    }else if(request.status==='processing'){
      request.status='uncertain';
      request.result||={at:request.claim?.at||request.at,message:'The previous local agent was retired while this request was in progress. Check with the employer before trying again.'};
      delete request.claim;
      delete request.agentAuthorizedAt;
    }
  }
  return state;
}
