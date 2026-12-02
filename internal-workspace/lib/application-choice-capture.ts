import {DomainError,record,type State} from './cyber-domain';
import {employerQuestionKey} from './employer-questions';
import {isLocationMenu,employerChoiceLimit,locationCapture,locationCaptureDeadline,MENU_QUEUE_WAIT_MS,MENU_READ_MS,type LocationChoiceCapture as Capture} from './employer-location-choices';
import {mergeApplicationQuestionChoices} from './employer-question-options';
import {applicationQuestionChoices} from './application-question-choices';
import {isHumanAgentQuestion} from './verification-question';

const pending=(c?:Capture)=>c&&['queued','reading'].includes(c.state);
const readable=(q:Record<string,unknown>)=>String(q.question||'').length<=1000&&['combobox','select'].includes(String(q.field_type))&&!isHumanAgentQuestion(String(q.question||''))&&!/captcha|password|verification|security code|one.time code/i.test(String(q.question||''));
/** One metadata-only recovery per paused run; never requeue the application. */
export function queueMissingLocationChoices(state:State,id:string,at=new Date().toISOString(),manualRefresh=false){
 const request=owned(state,id);
 const previous=locationCapture(request.report);
 if(request.status!=='needs_attention'||pending(previous)&&locationCaptureDeadline(previous!)>Date.parse(at))return false;
 const rows=Array.isArray(request.report?.questions)?request.report.questions as Record<string,unknown>[]:[];
 const attempted=new Set((previous?.attemptedQuestions||previous?.requestedQuestions||[]).map(employerQuestionKey));
 const missing=rows.filter(q=>readable(q)&&!applicationQuestionChoices(request,q,state.accountProfile?.employerQuestions||[]).options.length&&(manualRefresh||!previous||!attempted.has(employerQuestionKey(String(q.question)))));
 if(!missing.length)return false;
 const query=missing.some(q=>/city|^location\s*\*?$/i.test(String(q.question)))?state.accountProfile?.city||'':'';
 try{queueLocationCapture(state,id,query,at,missing.map(q=>String(q.question)).slice(0,12));return true;}catch(error){if(error instanceof DomainError)return false;throw error;}
}
function owned(state:State,id:string){const request=state.applications?.find(a=>a.id===id);if(!request)throw new DomainError('This application is no longer available.',404);return request;}
function source(state:State,id:string){const request=owned(state,id),job=state.jobs.find(j=>j.id===request.jobId),s=job?.source;if(!job||s?.provider!=='greenhouse'||!/^\w[\w-]{0,79}$/.test(s.board)||!/^\d{1,30}$/.test(s.externalId)||s.region==='eu')throw new DomainError('Read-only location capture is currently available for these Greenhouse forms only.',409);return job;}
function idle(request:ReturnType<typeof owned>){if(request.agentStop)throw new DomainError('Agent work is stopped for this application.',409);if(['processing','queued'].includes(request.status))throw new DomainError('Wait for the active application run to finish before reading its menus.',409);}
export function queueLocationCapture(state:State,id:string,cityQuery:string,at=new Date().toISOString(),requestedQuestions?:string[]){
 const request=owned(state,id);idle(request);source(state,id);
 const config=state.newApplicationAgent;if(!config?.enabled)throw new DomainError('Reconnect your background agent in Settings before reading live menus.',409);
 const previous=locationCapture(request.report);if(pending(previous)&&locationCaptureDeadline(previous!)>Date.parse(at))throw new DomainError('This read-only menu capture is already waiting or running.',409);
 if(previous?.completedAt&&Date.parse(at)-Date.parse(previous.completedAt)<15000)throw new DomainError('Wait a few seconds before reading these menus again.',429);
 if(cityQuery.length>120||! /^[\p{L}\p{N} .,'’()\-]*$/u.test(cityQuery))throw new DomainError('Enter a city name of up to 120 characters.');
 const fields=Array.isArray(request.report?.questions)?request.report.questions as Record<string,unknown>[]:[];
 if(!requestedQuestions&&!fields.some(q=>isLocationMenu(String(q.question||''))&&['select','combobox'].includes(String(q.field_type))))throw new DomainError('This application has no captured country or city dropdown to refresh.',409);
 if(requestedQuestions&&(!requestedQuestions.length||requestedQuestions.length>12||requestedQuestions.some(label=>!fields.some(q=>readable(q)&&employerQuestionKey(String(q.question))===employerQuestionKey(label)))))throw new DomainError('Only captured ordinary employer menus can be read.',409);
 const attemptedQuestions=[...new Set([...(previous?.attemptedQuestions||previous?.requestedQuestions||[]),...(requestedQuestions||[])])].slice(0,200);
 const capture:Capture={id:crypto.randomUUID(),state:'queued',at,expiresAt:new Date(Date.parse(at)+MENU_QUEUE_WAIT_MS).toISOString(),cityQuery:cityQuery.trim(),...(requestedQuestions?{requestedQuestions,attemptedQuestions}:{}),...(previous?.timeoutRecoveryCount?{timeoutRecoveryCount:previous.timeoutRecoveryCount}:{})};
 request.report={...request.report,locationCapture:capture};
 record(state,'queue_location_choice_capture','Requested a read-only employer menu inspection. No application was queued.','interface',at);
 return capture;
}
export function claimLocationCapture(state:State,at=new Date().toISOString()){
 // Recover one timed-out metadata read, never an application run. Keep a
 // durable limit so a slow/unavailable employer cannot cause an endless loop.
 for(const request of state.applications||[]){const previous=locationCapture(request.report);
  if(previous?.state==='failed'&&previous.message==='The menu reader timed out. The application was not restarted.'&&(previous.timeoutRecoveryCount||0)<1){
   if(queueMissingLocationChoices(state,request.id,at,true))locationCapture(request.report)!.timeoutRecoveryCount=1;
  }else if(previous?.state==='ready')queueMissingLocationChoices(state,request.id,at);
 }
 // Retire expired readers even when a different application is still working.
 for(const request of state.applications||[]){const capture=locationCapture(request.report);if(pending(capture)&&locationCaptureDeadline(capture!)<=Date.parse(at)){capture!.state='failed';capture!.message='The menu reader timed out. The application was not restarted.';capture!.completedAt=at;}}
 if(state.applications?.some(a=>a.status==='processing'||locationCapture(a.report)?.state==='reading'))return null;
 for(const request of state.applications||[]){const capture=locationCapture(request.report);if(request.agentStop||!pending(capture))continue;
  if(capture!.state!=='queued')continue;
  try{idle(request);const job=source(state,request.id);capture!.state='reading';capture!.expiresAt=new Date(Date.parse(at)+MENU_READ_MS).toISOString();
   return {applicationId:request.id,captureId:capture!.id,expiresAt:capture!.expiresAt,cityQuery:capture!.cityQuery,...(capture!.requestedQuestions?{requestedQuestions:capture!.requestedQuestions}:{}),job:{id:job.id,url:job.url,applyUrl:job.applyUrl,source:job.source}};
  }catch{capture!.state='failed';capture!.message='This form is unavailable for read-only capture right now.';capture!.completedAt=at;}
 }
 return null;
}
export function completeLocationCapture(state:State,id:string,captureId:string,rows:Record<string,unknown>[],code:string,at=new Date().toISOString()){
 const request=owned(state,id);idle(request);source(state,id);const capture=locationCapture(request.report);
 if(!capture||capture.id!==captureId||capture.state!=='reading'||Date.parse(capture.expiresAt)<=Date.parse(at))throw new DomainError('This read-only capture is no longer active.',409);
 const recorded=Array.isArray(request.report?.questions)?request.report.questions as Record<string,unknown>[]:[];
 const requested=new Set(capture.requestedQuestions?.map(employerQuestionKey)||[]);
 const questions=rows.slice(0,12).filter(q=>readable(q)&&(requested.size?requested.has(employerQuestionKey(String(q.question))):isLocationMenu(String(q.question||'')))&&recorded.some(old=>employerQuestionKey(String(old.question||''))===employerQuestionKey(String(q.question||''))&&['combobox','select'].includes(String(old.field_type)))).map(q=>({question:q.question,field_type:q.field_type,options:Array.isArray(q.options)?q.options.slice(0,employerChoiceLimit(String(q.question))):[],optionsTruncated:!!q.optionsTruncated,...(q.lookupQuery?{lookupQuery:String(q.lookupQuery).slice(0,120)}:{}),phoneCountry:q.phoneCountry===true}));
 const populated=questions.filter(q=>q.options.length);mergeApplicationQuestionChoices(state,id,populated,at,'browser_read_only');
 const current=locationCapture(request.report)!;current.state=populated.length?'ready':'failed';current.completedAt=at;
 current.message=populated.length?`Captured ${populated.length} employer menus. ${questions.some(q=>!q.options.length)?'Some menus returned no choices for this search. ':''}Your answers and application status are unchanged.`:code==='verification'?'The employer requires verification before its menus can be read. No application was restarted.':code==='no_results'?'No location choices were returned. Try a different city search; no application was restarted.':'The employer menus could not be read. Your application and saved answers are unchanged.';
 return current.message;
}
