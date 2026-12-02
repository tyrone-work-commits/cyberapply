"use client";
import {IconTip} from "./icon-tip";
import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, X } from 'lucide-react';

export type TourArea = 'search'|'explore'|'saved'|'applications'|'workspace'|'activity'|'account';
const areaLabel:Record<TourArea,string>={search:'Search',explore:'Explore',saved:'Saved',applications:'Applications',workspace:'CV review',activity:'Activity',account:'Settings'};
type Step={area:TourArea;title:string;description:string;target:string;mobileTarget?:string;fallback?:string};
export const tourSteps:ReadonlyArray<Step>=[
 {area:'explore',title:'Explore: available jobs',description:'Explore shows cybersecurity vacancies from your saved employer sources. Refresh loads more vacancies. The sliders open application settings and Cards or Grid layout; the gear opens Settings. This guide only explains controls and never applies for a job.',target:'button[aria-label="Explore settings"]'},
 {area:'explore',title:'Reject, undo, apply or save',description:'Read the job and its original source. Swipe left to reject, right to Apply, or up on the card header to save. The buttons below offer the same actions, with Undo in the middle. Apply creates a request and keeps you in Explore.',target:'.swipe-actions, .explore-grid-decisions',fallback:'.explore-empty'},
 {area:'explore',title:'Apply to 5 or 10 jobs',description:'Compare CV matches, open job details and select exactly 5 or 10 vacancies. Choose random can make the selection; review it before applying. The runner supports 10 concurrent applications in total. Forms waiting for your input or submission occupy slots; extra requests wait.',target:'.explore-batch-apply',fallback:'.explore-empty'},
 {area:'search',title:'Search: find a specific vacancy',description:'Search by role, company or industry. Suggested titles come from available vacancies. Type for suggestions, then choose one or press Search. Companies to follow appear below; results have Jobs and Companies tabs.',target:'.reference-search-bar'},
 {area:'search',title:'Filter and open results',description:'Use location, Remote and search options to narrow results. Open a job in a popup, then swipe left to reject or right to Apply. Search options hold Last Search and saved searches. Edit Profile manages employer sources. Live refresh has a cooldown.',target:'.reference-filter-chips, .reference-search-tools > summary',fallback:'.reference-search-bar'},
 {area:'saved',title:'Saved: decide when ready',description:'Saved keeps bookmarked vacancies for later. Open the details and original source, then swipe left or choose Pass to reject, or swipe right or choose Apply. Either decision removes the job from Saved. Bookmark a job in Explore first if this page is empty.',target:'.saved-swipe-item .row-actions',fallback:'.page-heading'},
 {area:'applications',title:'Applications: follow progress',description:'Track requests, filter by status and search by role, company or source. Requested and Agent working do not prove delivery. Agent Submit clicks and your observed manual Submit clicks are separate. Applied requires employer confirmation; check an uncertain outcome before trying again.',target:'.application-filters'},
 {area:'applications',title:'Answer questions inside CyberApply',description:'Use the captured dropdowns, checkboxes and text fields here. Check prefills from your CV, profile and Answers library. Approve and save answers saves them to the library, continues an eligible request and minimizes this section. Employer text limits are shown; shorten any highlighted overlong answer.',target:'.application-question-answers',fallback:'.application-overview-card .application-next-step, .application-overview-empty'},
 {area:'applications',title:'Verification and final Submit',description:'Human/AI checks, CAPTCHA and private verification need you in the exact agent browser. At Ready – submit it yourself, tick the acknowledgement and press Open CyberApply browser window. It stays hidden until then. Review the filled form and press final Submit yourself; the agent never retries it.',target:'[aria-label="Submit this application yourself"], [aria-label="Answer the human or AI dropdown in the agent browser"]',fallback:'.application-overview-card .application-next-step, .application-overview-empty'},
 {area:'applications',title:'Watch, rewind and manage',description:'Watch live opens a video tab. Rewind to the beginning of captured footage; Go live returns to the newest upload. Watch recording offers a finished video and download; deleting the application deletes its videos. Sliders hold agent controls. Stop agent keeps the record; recovery checks never submit.',target:'.application-video-actions',fallback:'button[aria-label="Applications settings"]'},
 {area:'workspace',title:'CV review: files and feedback',description:'Upload a searchable PDF, DOCX or TXT CV for a quality score out of 100 and recommendations. Check the original file and keep changes accurate. The score is guidance, not an employer ATS decision or a hiring guarantee.',target:'.cv-upload',fallback:'.cv-review-sections'},
 {area:'workspace',title:'Choose a CV for new requests',description:'Your saved CV files let you view, download, choose or delete a file. New applications use the selected CV. Existing requests keep their originally chosen CV. Profile and Answers library updates synchronize automatically where safe; Synchronize prepared answers remains an optional backup.',target:'#saved-cv-files'},
 {area:'activity',title:'Activity: actions and evidence',description:'Activity records workspace actions and earlier saved versions. Inspect a version without replacing current work, or export your records. Find Activity in Settings, above Export my records.',target:'.evidence-strip > a',fallback:'.activity-grid'},
 {area:'account',title:'Settings: your profile and records',description:'The gear opens Settings. Edit account profile holds contact details, city, state, country, expected salary and work permissions. Settings also contains Answers library, Companies you follow, Activity and Export my records. Your saved records belong to your signed-in account.',target:'.account-main .account-intro'},
 {area:'account',title:'Keep reusable answers accurate',description:'Answers library keeps editable answers for matching questions and choices. Current Profile facts and the selected CV take priority over older library answers; exact application approvals are retained. Answer experience-duration questions in Applications; they are saved here. Missing personal facts are never invented.',target:'#account-answers-button'},
 {area:'account',title:'Check your background agent',description:'Check whether the runner is online and use Open agent setup when needed. Keep its computer awake and connected. A saved connection token does not mean the runner is online. Tokens stay valid until disconnected or replaced. Preserve the exact browser during verification or final submission.',target:'#application-agent-heading'},
 {area:'account',title:'Help and replay this guide',description:'Help contains Help centre, Privacy and Internal terms. Use Replay tutorial under App tutorial to return to this guide. Settings also offers cache reset, Sign out and confirmed account deletion. Finish returns to Explore; this guide has not sent any applications.',target:'.account-help-section'},
];
type Box={top:number;left:number;width:number;height:number};
function visible(selector:string):HTMLElement|null{
 if(!selector)return null;
 for(const el of document.querySelectorAll<HTMLElement>(selector)){const r=el.getBoundingClientRect();if(r.width>0&&r.height>0&&getComputedStyle(el).visibility!=='hidden')return el;}
 return null;
}
export function GuidedTour({step,busy,error,onBack,onNext,onExit}:{step:number;busy:boolean;error:string;onBack:()=>void;onNext:()=>void;onExit:()=>void}){
 const current=tourSteps[step];
 const panel=useRef<HTMLElement>(null);
 const heading=useRef<HTMLHeadingElement>(null);
 const [box,setBox]=useState<Box|null>(null);
 const [popup,setPopup]=useState<{top:number;left:number;width:number;above:boolean}|null>(null);
 useEffect(()=>{
  let target:HTMLElement|null=null;let timer:ReturnType<typeof setTimeout>|undefined;
  const place=()=>{
   if(!target?.isConnected)return;
   const viewportWidth=document.documentElement.clientWidth||window.innerWidth,viewportHeight=document.documentElement.clientHeight||window.innerHeight;
   const r=target.getBoundingClientRect(),pad=6,width=Math.min(360,viewportWidth-24),height=panel.current?.getBoundingClientRect().height||250;
   const top=Math.max(5,r.top-pad),left=Math.max(5,r.left-pad);
   setBox({top,left,width:Math.max(0,Math.min(viewportWidth-5,r.right+pad)-left),height:Math.max(0,Math.min(viewportHeight-5,r.bottom+pad)-top)});
   const below=viewportHeight-r.bottom>=height+18;
   const preferredTop=below?r.bottom+18:r.top-height-18;
   setPopup({top:Math.max(12,Math.min(viewportHeight-height-12,preferredTop)),left:Math.max(12,Math.min(viewportWidth-width-12,r.left+r.width/2-width/2)),width,above:!below});
  };
  const pickTarget=()=>{const mobile=window.matchMedia('(max-width: 950px)').matches;return visible(mobile&&current.mobileTarget?current.mobileTarget:current.target)||visible(current.fallback||'')||visible('.page-heading');};
  const find=()=>{
   target=pickTarget();
   if(!target)return;
   const r=target.getBoundingClientRect();
   clearTimeout(timer);
   if(r.top<70||r.bottom>window.innerHeight-80){target.scrollIntoView({block:'center',behavior:'smooth'});timer=setTimeout(place,420);}
   place();
  };
  setBox(null);setPopup(null);
  const frame=requestAnimationFrame(find);
  const observer=new MutationObserver(()=>{if(pickTarget()!==target)find();});
  observer.observe(document.body,{childList:true,subtree:true});
  const panelObserver=new ResizeObserver(place);
  if(panel.current)panelObserver.observe(panel.current);
  window.addEventListener('resize',find);window.addEventListener('scroll',place,true);
  return()=>{cancelAnimationFrame(frame);clearTimeout(timer);observer.disconnect();panelObserver.disconnect();window.removeEventListener('resize',find);window.removeEventListener('scroll',place,true);};
 },[step,current]);
 useEffect(()=>{if(panel.current)panel.current.scrollTop=0;heading.current?.focus({preventScroll:true});},[step]);
 useEffect(()=>{
  const key=(e:KeyboardEvent)=>{
   if(e.key==='Tab'){
    const controls=[...(panel.current?.querySelectorAll<HTMLButtonElement>('button:not([disabled])')||[])];
    if(!controls.length)return;
    const first=controls[0],last=controls[controls.length-1];
    if(e.shiftKey&&(document.activeElement===first||!panel.current?.contains(document.activeElement))){e.preventDefault();last.focus();}
    else if(!e.shiftKey&&(document.activeElement===last||!panel.current?.contains(document.activeElement))){e.preventDefault();first.focus();}
    return;
   }
   if(busy)return;
   if(e.key==='Escape'){e.preventDefault();onExit();}
   else if(e.key==='ArrowRight'){e.preventDefault();onNext();}
   else if(e.key==='ArrowLeft'&&step>0){e.preventDefault();onBack();}
  };
  window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key);
 },[busy,onBack,onNext,onExit,step]);
 return <div className="guided-tour-layer" role="dialog" aria-modal="true" aria-labelledby="tour-title" aria-describedby="tour-description">
  <div className="tour-shield" aria-hidden="true"/>
  {box&&<><div className="tour-spotlight" style={box} aria-hidden="true"/><span className="tour-pointer" style={{top:box.top+Math.min(box.height/2,28),left:box.left+Math.min(box.width/2,28)}} aria-hidden="true"/></>}
  <section ref={panel} className={'guided-tour'+(popup?.above?' tour-above':'')} style={popup?{top:popup.top,left:popup.left,width:popup.width}:undefined}>
   <div className="tour-top"><span className="tour-counter">{areaLabel[current.area].toUpperCase()} · GUIDE {step+1} OF {tourSteps.length}</span><IconTip text="Skip the app tutorial"><button type="button" className="tour-close" aria-label="Skip tutorial" title="Skip tutorial" disabled={busy} onClick={onExit}><X size={18}/></button></IconTip></div>
   <div className="tour-progress" role="progressbar" aria-valuemin={1} aria-valuemax={tourSteps.length} aria-valuenow={step+1}><span style={{width:((step+1)/tourSteps.length*100)+'%'}}/></div>
   <h2 id="tour-title" ref={heading} tabIndex={-1}>{current.title}</h2><p id="tour-description" className="tour-description">{current.description}</p>
   {error&&<p className="tour-error" role="alert">{error}</p>}
   <div className="tour-actions"><button type="button" className="tour-skip" disabled={busy} onClick={onExit}>Skip tour</button><div><button type="button" className="button quiet" disabled={busy||step===0} onClick={onBack}><ArrowLeft size={15}/>Back</button><button type="button" className="button" disabled={busy} onClick={onNext}>{busy?'Saving…':step===tourSteps.length-1?'Finish':'Next'}{!busy&&<ArrowRight size={15}/>}</button></div></div>
  </section>
 </div>;
}
