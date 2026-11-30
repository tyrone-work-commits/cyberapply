/** Location menus can contain the complete international calling-country list. */
export const isLocationMenu=(question:string)=>/^(?:country|(?:location\s*\(?\s*)?city\)?|location)\s*\*?$/i.test(question.trim());
export const employerChoiceLimit=(question:string)=>isLocationMenu(question)?400:100;
export const MAX_EMPLOYER_OPTION_LENGTH=4000;
const MAX_CHOICE_CATALOG_BYTES=24000;
/** Keep whole labels. An oversized/over-budget option is omitted and flagged. */
export function employerChoiceCatalog(question:string,values:unknown,alreadyTruncated=false){
 const options:string[]=[];let truncated=alreadyTruncated,size=2;const encoder=new TextEncoder();
 for(const value of Array.isArray(values)?values:[]){
  if(typeof value!=='string'){truncated=true;continue;}
  const label=value.replace(/\s+/g,' ').trim();if(!label)continue;
  const bytes=encoder.encode(JSON.stringify(label)).length+1;
  if(label.length>MAX_EMPLOYER_OPTION_LENGTH||options.length>=employerChoiceLimit(question)||size+bytes>MAX_CHOICE_CATALOG_BYTES){truncated=true;continue;}
  options.push(label);size+=bytes;
 }
 return {options,truncated};
}
export type LocationChoiceCapture={id:string;state:'queued'|'reading'|'ready'|'failed';at:string;expiresAt:string;cityQuery:string;requestedQuestions?:string[];message?:string;completedAt?:string};
export function locationCapture(report?:Record<string,unknown>){return report?.locationCapture as LocationChoiceCapture|undefined;}
