import {RecordingLoader} from './recording-loader';
import {recordingFragment,type RecordingFormat} from './recording-fragments';
import {recordingQuality} from './recording-quality';
export type StreamPart={url:string;start:number;duration:number;size?:number};

// A small sliding browser buffer. Seeking fetches the requested checkpoints
// again; the full recording is never copied into a JavaScript Blob.
export class RecordingStream{
 readonly url:string;private media=new MediaSource();private buffer:SourceBuffer|null=null;private loader=new RecordingLoader(undefined,2);
 private parts:StreamPart[]=[];private duration=0;private format:RecordingFormat|undefined;private disposed=false;private busy=false;private again=false;private loaded=new Set<string>();
 private controller=new AbortController();
 constructor(private video:HTMLVideoElement,private error:(message:string)=>void,private buffered?:()=>void,private quality?:{height?:number;source?:(format:RecordingFormat)=>void;start?:number}){
  this.url=URL.createObjectURL(this.media);this.media.addEventListener('sourceopen',this.pump);video.addEventListener('timeupdate',this.pump);video.addEventListener('seeking',this.pump);
 }
 update(parts:StreamPart[],duration:number){this.parts=parts;this.duration=duration;void this.pump();}
 close(){this.disposed=true;this.controller.abort();this.loader.close();this.video.removeEventListener('timeupdate',this.pump);this.video.removeEventListener('seeking',this.pump);this.media.removeEventListener('sourceopen',this.pump);URL.revokeObjectURL(this.url);}
 private change(action:()=>void){return new Promise<void>((resolve,reject)=>{
  const buffer=this.buffer!;let timer:ReturnType<typeof setTimeout>;
  const done=()=>{clearTimeout(timer);buffer.removeEventListener('updateend',ok);buffer.removeEventListener('error',bad);};
  const ok=()=>{done();resolve();},bad=()=>{done();reject(Error('The recording buffer could not be updated.'));};
  timer=setTimeout(bad,15000);buffer.addEventListener('updateend',ok,{once:true});buffer.addEventListener('error',bad,{once:true});try{action();}catch(e){done();reject(e);}
 });}
 private pump=async()=>{
  if(this.disposed||this.media.readyState!=='open'||!this.parts.length)return;
  if(this.busy){this.again=true;return;}this.busy=true;
  try{
   if(this.buffer&&this.media.duration!==this.duration)this.media.duration=this.duration;
   const time=this.quality?.start!==undefined&&(this.video.readyState||0)<1?this.quality.start:this.video.currentTime,wanted=this.parts.filter(part=>part.start+part.duration>Math.max(0,time-15)&&part.start<Math.min(this.duration,time+30));
   const begin=wanted[0]?.start||0,end=wanted.at(-1)?wanted.at(-1)!.start+wanted.at(-1)!.duration:this.duration;
   if(this.buffer){
    const ranges=this.buffer.buffered;
    for(let i=ranges.length-1;i>=0;i--){
     const from=ranges.start(i),to=ranges.end(i);
     if(from<begin)await this.change(()=>this.buffer!.remove(from,Math.min(to,begin)));
     if(to>end)await this.change(()=>this.buffer!.remove(Math.max(from,end),to));
    }
    for(const part of this.parts)if(part.start+part.duration<=begin||part.start>=end)this.loaded.delete(part.url);
   }
   // Load the viewer's current position first, then the nearby forward/history
   // window. Starting at the live edge must not wait for old prefix footage.
   const priority=(part:StreamPart)=>part.start<=time&&part.start+part.duration>time?0:part.start>=time?1:2;
   wanted.sort((a,b)=>priority(a)-priority(b)||Math.abs(a.start-time)-Math.abs(b.start-time));
   for(let index=0;index<wanted.length;index++){
    const part=wanted[index];
    if(this.disposed)break;if(this.loaded.has(part.url))continue;
    const remaining=wanted.slice(index).filter(row=>!this.loaded.has(row.url));this.loader.retain(remaining.map(row=>row.url));
    // Only prefetch a known small next checkpoint. Keep memory bounded even
    // when a legacy checkpoint approaches the 40 MB server limit.
    const downloading=this.loader.load(part.url);
    const next=remaining[1];if(next&&next.size&&next.size<=8_000_000)void this.loader.load(next.url).catch(()=>{});
    const bytes=await downloading;if(this.disposed)break;
    let fragment=recordingFragment(bytes.slice(0),part.start,this.duration);
    this.quality?.source?.(fragment.format);
    if(this.quality?.height&&this.quality.height<fragment.format.height){
     const converted=await recordingQuality(bytes.slice(0),this.quality.height,this.controller.signal);
     if(this.disposed)break;fragment=recordingFragment(converted,part.start,this.duration,0,this.format);
    }else if(this.format&&JSON.stringify(fragment.format)!==JSON.stringify(this.format))throw Error('The recording checkpoint formats do not match.');
    if(Math.abs(fragment.duration-part.duration)>.25)throw Error('The recording checkpoint duration does not match its index.');
    if(!this.buffer){
     const mime='video/mp4; codecs="'+fragment.format.codec+'"';if(!MediaSource.isTypeSupported(mime))throw Error('This browser cannot play the recorded video. Download it or use an updated Chrome browser.');
     this.buffer=this.media.addSourceBuffer(mime);this.format=fragment.format;await this.change(()=>this.buffer!.appendBuffer(fragment.init));
    }
    if(this.media.duration!==this.duration)this.media.duration=this.duration;
    await this.change(()=>this.buffer!.appendBuffer(fragment.media));this.loaded.add(part.url);
    if(Math.abs(this.video.currentTime-time)>15){this.again=true;break;}
   }
   if(!this.disposed)this.buffered?.();
  }catch(e){if(!this.disposed)this.error((e as Error).message);}
  finally{this.busy=false;if(this.again&&!this.disposed){this.again=false;queueMicrotask(()=>void this.pump());}}
 };
}
