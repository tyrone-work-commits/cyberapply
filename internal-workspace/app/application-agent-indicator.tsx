"use client";
import {useEffect,useState} from 'react';
import {Bot,RefreshCw} from 'lucide-react';
import {applicationAgentIndicator,type ApplicationRunnerStatus} from '@/lib/application-agent-status';
import './application-agent-indicator.css';

/** One read-only poll for the entire applications list, including completed cards. */
export function useApplicationRunnerStatus(){
 const [snapshot,setSnapshot]=useState<{runner:ApplicationRunnerStatus|null;unavailable:boolean}>({runner:null,unavailable:false});
 const [now,setNow]=useState(Date.now);
 useEffect(()=>{
  let active=true,inFlight=false;
  let controller:AbortController|undefined;
  async function refresh(){
   if(document.hidden||inFlight)return;
   inFlight=true;controller=new AbortController();
   const timeout=setTimeout(()=>controller?.abort(),8000);
   try{
    const response=await fetch('/api/application-agent/pair',{cache:'no-store',signal:controller.signal});
    if(!response.ok)throw new Error('Status unavailable');
    const data=await response.json() as ApplicationRunnerStatus;
    if(typeof data.enabled!=='boolean')throw new Error('Invalid status');
    if(active){setSnapshot({runner:{enabled:data.enabled,runnerState:data.runnerState,runnerLastSeenAt:data.runnerLastSeenAt},unavailable:false});setNow(Date.now());}
   }catch{if(active){setSnapshot({runner:null,unavailable:true});setNow(Date.now());}}
   finally{clearTimeout(timeout);inFlight=false;}
  }
  void refresh();
  const timer=setInterval(()=>{setNow(Date.now());void refresh();},10000);
  const visible=()=>{if(!document.hidden){setNow(Date.now());void refresh();}};
  document.addEventListener('visibilitychange',visible);
  return()=>{active=false;controller?.abort();clearInterval(timer);document.removeEventListener('visibilitychange',visible);};
 },[]);
 return {...snapshot,now};
}

export function ApplicationAgentIndicator({runner,unavailable,now,applicationStatus}:{runner:ApplicationRunnerStatus|null;unavailable:boolean;now:number;applicationStatus:string}){
 const [setupRequested,setSetupRequested]=useState(false);
 const indicator=applicationAgentIndicator(runner,applicationStatus,now,unavailable);
 const offline=indicator.label==='Agent offline';
 return <div className="application-agent-presence"><div className="application-agent-presence-actions"><span className={`application-agent-indicator ${indicator.tone}`} tabIndex={0} title={indicator.description} aria-label={`${indicator.label}. ${indicator.description}`}><Bot size={16} aria-hidden="true"/><span className="application-agent-presence-dot" aria-hidden="true"/><span>{indicator.label}</span></span>{offline&&<a className="button quiet application-agent-reconnect" href="cyberapply-agent://setup" title="Open the CyberApply agent setup window on this computer" onClick={()=>setSetupRequested(true)}><RefreshCw size={15} aria-hidden="true"/>Reconnect agent</a>}</div>{setupRequested&&offline&&<p className="application-agent-setup-hint" role="status">If prompted, choose Open CyberApply. If setup does not open, use <a href="/account#application-agent-heading">agent setup in Settings</a> on the Windows computer with the agent installed. Status updates after the runner checks in.</p>}</div>;
}
