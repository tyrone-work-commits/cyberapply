import {employerChoiceCatalog} from './employer-location-choices';
import type {ApplicationRequest} from './cyber-domain';
import {employerQuestionKey,type EmployerQuestion} from './employer-questions';

/** Booleans stored by older runners and current user selections share one representation. */
export function checkboxAnswer(value:string){
 const normalized=value.trim().toLowerCase();
 return ['yes','true','i agree'].includes(normalized)?'Yes':['no','false'].includes(normalized)?'No':'';
}

/** Choices belong to an exact question and vacancy, not every employer's version. */
export function applicationQuestionChoices(application:ApplicationRequest,entry:Record<string,unknown>,memory:EmployerQuestion[]=[]){
 const key=employerQuestionKey(String(entry.question||''));
 const recorded=Array.isArray(application.report?.questions)?application.report.questions.filter((row):row is Record<string,unknown>=>!!row&&typeof row==='object'):[];
 const matching=recorded.filter(row=>employerQuestionKey(String(row.question||''))===key);
 const field=matching.find(row=>['select','combobox','checkbox'].includes(String(row.field_type)))||matching[0];
 const profile=memory.find(row=>employerQuestionKey(row.question)===key&&(row.optionsJobId||row.jobId)===application.jobId&&row.options.length>0);
 const choices=(value:unknown,truncated=false)=>employerChoiceCatalog(String(entry.question||''),value,truncated);
 const direct=choices(entry.options,!!entry.optionsTruncated),reported=choices(field?.options,!!field?.optionsTruncated);
 const newerProfile=profile?.optionsCheckedAt&&Date.parse(profile.optionsCheckedAt)>Date.parse(application.result?.at||'');
 const catalog=newerProfile?choices(profile.options,!!profile.optionsTruncated):direct.options.length||direct.truncated?direct:reported.options.length||reported.truncated?reported:choices(profile?.options,!!profile?.optionsTruncated),options=catalog.options;
 const kind=String(['select','combobox','checkbox'].includes(String(field?.field_type))?field?.field_type:entry.field_type||field?.field_type||profile?.fieldType||'text');
 const multiple=kind!=='checkbox'&&(field?.optionsSource==='browser_form'&&typeof field.multiple==='boolean'?field.multiple:newerProfile?profile?.multiple===true:field?.multiple===true||entry.multiple===true||profile?.multiple===true);
 return {multiple,isDropdown:['select','combobox'].includes(kind),isCheckbox:kind==='checkbox',options,truncated:catalog.truncated};
}
