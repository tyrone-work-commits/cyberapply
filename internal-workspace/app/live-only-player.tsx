"use client";
import {useEffect,useRef,useState} from 'react';
/** Rolling live fragments only. No recording API, history downloads or file output. */
export function LiveOnlyPlayer({requestId,active}:{requestId:string;active:boolean}){
 const video=useRef<HTMLVideoElement>(null),[message,setMessage]=useState('Waiting for the live browser feed…');
 useEffect(()=>{
  if(!active)return;const node=video.current;if(!node)return;
  if(typeof MediaSource==='undefined'){setMessage('Live video needs an updated browser with MediaSource support.');return;}
  let stopped=false,timer:ReturnType<typeof setTimeout>|undefined,stream='',last=-1,leaseAt=0,media:MediaSource|null=null,buffer:SourceBuffer|null=null,url='';
  const controller=new AbortController(),base='/api/applications/watch?requestId='+encodeURIComponent(requestId);
  async function bytes(part:string,streamId:string,seq?:number){const r=await fetch(base+'&part='+part+'&stream='+encodeURIComponent(streamId)+(seq===undefined?'':'&seq='+seq),{cache:'no-store',signal:controller.signal});if(r.status===204)return null;if(!r.ok)throw Error('Live connection is temporarily unavailable.');return r.arrayBuffer();}
  async function append(data:ArrayBuffer){if(stopped||!buffer)return;await new Promise<void>((resolve,reject)=>{const current=buffer!;const done=()=>{cleanup();resolve();},error=()=>{cleanup();reject(Error('Live buffer changed.'));},cleanup=()=>{current.removeEventListener('updateend',done);current.removeEventListener('error',error);};current.addEventListener('updateend',done);current.addEventListener('error',error);try{current.appendBuffer(data);}catch(e){cleanup();reject(e);}});}
  async function open(id:string,mime:string){
   if(!MediaSource.isTypeSupported(mime))throw Error('This browser cannot play the live video format.');
   if(url)URL.revokeObjectURL(url);buffer=null;media=new MediaSource();url=URL.createObjectURL(media);node!.src=url;
   await new Promise<void>((resolve,reject)=>{const current=media!,cleanup=()=>{clearTimeout(timeout);controller.signal.removeEventListener('abort',abort);current.removeEventListener('sourceopen',opened);},abort=()=>{cleanup();reject(Error('Live viewer closed.'));},opened=()=>{cleanup();if(stopped){resolve();return;}try{buffer=current.addSourceBuffer(mime);resolve();}catch(e){reject(e);}},timeout=setTimeout(()=>{cleanup();reject(Error('Reconnecting to the live browser feed…'));},10000);controller.signal.addEventListener('abort',abort,{once:true});current.addEventListener('sourceopen',opened,{once:true});});
   stream=id;last=-1;const init=await bytes('init',stream);if(init)await append(init);
  }
  async function poll(){
   try{
    if(document.hidden)return;
    if(Date.now()-leaseAt>8000){const r=await fetch(base,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}',signal:controller.signal});if(!r.ok)throw Error('Waiting for the live connection.');leaseAt=Date.now();}
    const r=await fetch(base,{cache:'no-store',signal:controller.signal});
    if(r.status!==204){if(!r.ok)throw Error('Waiting for live video.');const m=await r.json() as {streamId:string;mimeCodec:string;oldest:number;latest:number};
     if(typeof m.streamId!=='string'||typeof m.mimeCodec!=='string'||!Number.isSafeInteger(m.oldest)||!Number.isSafeInteger(m.latest)||m.oldest<0||m.latest<m.oldest||m.latest-m.oldest>=8)throw Error('Waiting for a valid live fragment.');
     if(stream!==m.streamId||last<m.oldest-1){await open(m.streamId,m.mimeCodec);last=m.oldest-1;}
     for(let seq=Math.max(last+1,m.oldest);seq<=m.latest&&!stopped;seq++){const chunk=await bytes('segment',stream,seq);if(!chunk)break;await append(chunk);last=seq;}
     if(node!.buffered.length){const end=node!.buffered.end(node!.buffered.length-1);if(buffer&&!buffer.updating&&end>30){const current=buffer;await new Promise<void>(resolve=>{current.addEventListener('updateend',()=>resolve(),{once:true});current.remove(0,end-20);});}if(end-node!.currentTime>4)node!.currentTime=Math.max(0,end-1);void node!.play().catch(()=>{});}
     if(!stopped)setMessage('Live only — this video is not saved.');
    }else if(!stopped)setMessage('Waiting for the next live frame. No recording is saved.');
   }catch(e){if(!stopped){stream='';setMessage((e as Error).message||'Reconnecting to live video…');}}
   finally{if(!stopped)timer=setTimeout(poll,700);}
  }
  void poll();return()=>{stopped=true;controller.abort();if(timer)clearTimeout(timer);if(url)URL.revokeObjectURL(url);node.removeAttribute('src');node.load();};
 },[requestId,active]);
 return <div className="live-video-stage"><video ref={video} autoPlay muted playsInline aria-label="Live agent browser video" style={{width:'100%',maxHeight:'70vh',background:'#10151a',borderRadius:12}}/><p role="status">{active?message:'The live feed is waiting for the agent. Saved recordings are disabled.'}</p></div>;
}
