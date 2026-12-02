"use client";
import {createContext,useContext,useEffect,useState,type ReactNode} from 'react';
import type {ApplicationRequest} from '@/lib/cyber-domain';
type SyncInfo={outOfSync:boolean;changed:boolean;state:string;canSync:boolean;sameBrowser:boolean};
const SyncContext=createContext<{items:Record<string,SyncInfo>;update:(id:string,info:SyncInfo)=>void}|null>(null);
/** One owner-scoped read per list, rather than a full workspace read per card. */
export function ApplicationProfileSyncProvider({children,enabled=true}:{children:ReactNode;enabled?:boolean}){
 const [items,setItems]=useState<Record<string,SyncInfo>>({});
 useEffect(()=>{
  if(!enabled)return;let active=true,reading=false;let controller:AbortController|undefined;
  const read=async()=>{if(document.hidden||reading)return;reading=true;controller=new AbortController();const timer=setTimeout(()=>controller?.abort(),8000);try{const r=await fetch('/api/applications/profile-sync?all=1',{cache:'no-store',signal:controller.signal});const body=await r.json() as {items?:Record<string,SyncInfo>};if(r.ok&&active)setItems(body.items||{});}catch{}finally{clearTimeout(timer);reading=false;}};
  void read();const timer=setInterval(()=>void read(),5000);const wake=()=>{if(!document.hidden)void read();};document.addEventListener('visibilitychange',wake);
  return()=>{active=false;controller?.abort();clearInterval(timer);document.removeEventListener('visibilitychange',wake);};
 },[enabled]);
 return <SyncContext.Provider value={{items,update:(id,info)=>setItems(old=>({...old,[id]:info}))}}>{children}</SyncContext.Provider>;
}
export function ApplicationProfileSync({application}:{application:ApplicationRequest}){
 const shared=useContext(SyncContext);
 const [localInfo,setInfo]=useState<SyncInfo|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const info=shared?shared.items[application.id]:localInfo;
 useEffect(()=>{
  if(shared)return;
  let stopped=false,loading=false;const controller=new AbortController();
  async function read(){if(document.hidden||loading)return;loading=true;try{const r=await fetch('/api/applications/profile-sync?requestId='+encodeURIComponent(application.id),{cache:'no-store',signal:controller.signal});const p=await r.json() as {sync:SyncInfo;error?:string};if(r.ok&&!stopped)setInfo(p.sync);}catch{}finally{loading=false;}}
  void read();const timer=setInterval(()=>void read(),5000);const visible=()=>{if(!document.hidden)void read();};document.addEventListener('visibilitychange',visible);
  return()=>{stopped=true;controller.abort();clearInterval(timer);document.removeEventListener('visibilitychange',visible);};
 },[application.id,application.claim?.id,!!shared]);
 async function sync(){setBusy(true);setMessage('');try{const r=await fetch('/api/applications/profile-sync',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({requestId:application.id,claimId:application.claim?.id})});const p=await r.json() as {sync:SyncInfo;error?:string};if(!r.ok)throw Error(p.error||'Synchronization was not saved.');setInfo(p.sync);shared?.update(application.id,p.sync);setMessage(p.sync.state==='pending'?'The agent is updating this same filled form. No new application is being started.':'Saved information synchronized. You can open the exact agent browser and continue.');}catch(error){setMessage((error as Error).message);}finally{setBusy(false);}}
 if(!application.applicantProfile||['applied','uncertain','failed'].includes(application.status))return null;
 return <section className="application-detail-section" aria-label="Prepared answers synchronization">
  <p className="subtle">Prepared answers sync automatically with saved Account Profile and Answers library changes when the form can be updated safely. This application keeps its original CV; a newly selected CV is used for new applications. The synchronize button is an optional backup.</p>
  {info?.outOfSync&&<p role="status"><strong>{info.state==='pending'?'Synchronizing prepared answers automatically':info.state==='failed'?'Prepared answers need attention':'Waiting to synchronize prepared answers'}</strong><br/>{info.state==='pending'?'The agent is applying your saved information to this exact employer form. Wait for synchronization to finish before returning control.':info.state==='failed'?'The updated information could not fill every required field. Check your saved details; the button lets you retry synchronization.':'Your saved details changed. They will synchronize automatically when this browser safely pauses and supports in-place updates. You can still open the exact browser for verification.'}</p>}
  {info&&(info.canSync||info.outOfSync)&&<button type="button" className="button quiet" disabled={busy||info.state==='pending'&&!info.changed||!info.canSync} onClick={()=>void sync()}>{busy?'Synchronizing…':'Synchronize prepared answers'}</button>}
  {info?.outOfSync&&!info.canSync&&info.state!=='pending'&&<p className="subtle">The current browser must be safely paused and support in-place synchronization. Opening it for verification stays available. No submitted or uncertain application will be restarted.</p>}
  {message&&<p role="status">{message}</p>}
 </section>;
}
