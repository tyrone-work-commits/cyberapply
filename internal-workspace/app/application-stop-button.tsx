"use client";
import {useState} from 'react';
import {Square} from 'lucide-react';
import type {ApplicationRequest} from '@/lib/cyber-domain';
export function ApplicationStopButton({application,busy,onChanged}:{application:ApplicationRequest;busy:boolean;onChanged:()=>Promise<void>}){
 const [pending,setPending]=useState(false),[saved,setSaved]=useState<'requested'|'stopped'|null>(null),[error,setError]=useState('');
 const stop=application.agentStop||(saved?{state:saved}:undefined),finished=application.status==='applied',disabled=busy||pending||!!saved||!!stop||finished;
 const label=pending?'Requesting stop…':stop?.state==='requested'?'Stopping agent…':stop||saved?'Agent stopped':'Stop agent';
 const title=finished?'This application has finished. Stopping cannot withdraw it.':stop?.state==='requested'?'Waiting for this application’s worker to acknowledge stopping. No retry will be started.':stop||saved?'Further agent work is stopped. The application and saved answers are retained.':'Stop further work on this application and keep its record, CV and saved answers. This cannot withdraw information already sent.';
 async function stopAgent(){if(disabled)return;setPending(true);setError('');try{
  const r=await fetch('/api/applications/stop',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({requestId:application.id})});
  const body=await r.json() as {error?:string;stop?:{state:'requested'|'stopped'}};if(!r.ok)throw new Error(body.error||'Stopping could not be confirmed.');setSaved(body.stop?.state||'requested');
  try{await onChanged();}catch{setError('Stop request saved. Reload this card to check whether the worker has acknowledged it.');}
 }catch(error){setError(error instanceof Error?error.message:'Stopping could not be confirmed. Reload this card before trying again.');}finally{setPending(false);}}
 return <div><span title={title} tabIndex={disabled?0:undefined}><button className="button quiet danger" type="button" disabled={disabled} onClick={()=>void stopAgent()} title={title}><Square size={15}/>{label}</button></span>{error&&<p role="alert">{error}</p>}</div>;
}
