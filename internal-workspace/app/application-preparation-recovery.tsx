"use client";
import {useEffect,useRef,useState} from 'react';
import {RefreshCw} from 'lucide-react';
import type {ApplicationRequest} from '@/lib/cyber-domain';
import {interruptedPreparation,type PreparationRecovery} from '@/lib/preparation-recovery';
import {fetchWithStorageRecovery} from '@/lib/storage-read-client';
import './application-preparation-recovery.css';
type View={eligible:boolean;recovery:PreparationRecovery|null;canPrepare:boolean;originalCv:string|null};
export function ApplicationPreparationRecovery({application,busy,onChanged}:{application:ApplicationRequest;busy:boolean;onChanged:()=>Promise<void>}){
 const eligible=interruptedPreparation(application);
 const [view,setView]=useState<View|null>(null),[sending,setSending]=useState(false),[error,setError]=useState(''),[confirmed,setConfirmed]=useState(false);
 const lock=useRef(false),checkId=useRef<string|null>(null),changed=useRef(onChanged);changed.current=onChanged;
 const recovery=view?.recovery||application.preparationRecovery;
 const checking=!!recovery&&recovery.state==='checking'&&Date.parse(recovery.expiresAt)>Date.now();
 const visible=eligible||!!application.preparationRecovery;
 useEffect(()=>{
  if(!visible||(!application.preparationRecovery&&!view?.recovery))return;
  let stopped=false,timer:ReturnType<typeof setTimeout>|undefined,controller:AbortController|undefined;
  async function read(){
   controller=new AbortController();const timeout=setTimeout(()=>controller?.abort(),8000);
   try{const r=await fetchWithStorageRecovery('/api/applications/preparation-recovery?requestId='+encodeURIComponent(application.id),{cache:'no-store',signal:controller.signal});const next=await r.json() as View&{error?:string};if(!r.ok)throw Error(next.error||'Recovery status could not be checked.');if(!stopped){setView(next);if(['session_recovered','report_recovered','prepared'].includes(next.recovery?.state||''))void changed.current();if(next.recovery&&['checking','blocked'].includes(next.recovery.state)&&Date.parse(next.recovery.expiresAt)>Date.now())timer=setTimeout(()=>void read(),2000);}}
   catch{if(!stopped)setError('Recovery status could not be checked. Your application is unchanged; check again when connected.');}
   finally{clearTimeout(timeout);}
  }
  void read();return()=>{stopped=true;controller?.abort();if(timer)clearTimeout(timer);};
 },[application.id,application.preparationRecovery?.id,view?.recovery?.id,visible]);
 if(!visible)return null;
 async function send(command:'check'|'prepare'){
  if(lock.current||busy||checking)return;lock.current=true;setSending(true);setError('');
  const id=command==='check'?(checkId.current||=crypto.randomUUID()):recovery?.id;
  try{
   const r=await fetch('/api/applications/preparation-recovery',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({requestId:application.id,claimId:command==='prepare'?recovery?.claimId:application.claim?.id,checkId:id,command,...(command==='prepare'?{confirmation:'PREPARE_ORIGINAL_UNSENT_APPLICATION'}:{})}),signal:AbortSignal.timeout(15000)});
   const next=await r.json() as View&{error?:string};if(!r.ok)throw Error(next.error||'Recovery was not saved.');setView(next);setConfirmed(false);checkId.current=null;void changed.current();
  }catch(e){setError((e as Error).message||'Recovery could not be confirmed. Check this card before retrying.');}
  finally{lock.current=false;setSending(false);}
 }
 return <section className="application-detail-section application-preparation-recovery" aria-label="Original preparation recovery">
  <h4>Recover this preparation</h4>
  <p>Checks the original browser and encrypted saved report for this application. Recovery keeps <strong>{application.cv?.name||'the original CV'}</strong> and uses your saved answers. It never creates another application record or presses final Submit.</p>
  {eligible&&<button type="button" className="button quiet" disabled={busy||sending||checking||!application.claim} onClick={()=>void send('check')} title={checking?'Checking the original session and saved report':'Check and recover this original preparation'}><RefreshCw size={15}/>{sending||checking?'Checking recovery…':'Check and recover'}</button>}
  {recovery&&<p role="status" aria-live="polite"><strong>{recovery.state==='checking'?'Checking recovery':recovery.state==='blocked'?(recovery.reason==='connection_expired'?'Previous recovery check needed a connection':'Recovery needs outcome evidence'):recovery.state==='session_recovered'?'Original browser recovered':recovery.state==='report_recovered'?'Original report recovered':'Preparation queued'}</strong><br/>{recovery.reason==='connection_expired'?'That earlier check could not use the agent connection. Tokens now remain valid until disconnected or replaced. Check again to inspect the original browser or saved report; no application will restart.':recovery.message}</p>}
  {recovery?.reason==='connection_expired'&&<a className="button quiet" href="/account#application-agent-heading">Agent settings</a>}
  {view?.canPrepare&&recovery&&<div><label className="check-label"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)} disabled={busy||sending}/><span>Prepare this same verified unsent application with its original CV and saved answers. I will press final Submit myself.</span></label><button type="button" className="button quiet" disabled={!confirmed||busy||sending} onClick={()=>void send('prepare')}>Prepare again</button></div>}
  {error&&<p role="alert">{error}</p>}
 </section>;
}
