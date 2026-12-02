import {createFile,DataStream} from 'mp4box';

export type VideoQuality='original'|240|360|540|720;
export function videoQualityOptions(sourceHeight:number){
 return [{value:'original' as VideoQuality,label:sourceHeight?`Original (${sourceHeight}p)`:'Original'},...[720,540,360,240].filter(height=>height<sourceHeight).map(height=>({value:height as VideoQuality,label:`${height}p`}))];
}
export function qualityDimensions(width:number,height:number,target:number){
 if(![240,360,540,720].includes(target)||!Number.isFinite(width)||!Number.isFinite(height)||width<=0||height<target)throw Error('This quality exceeds the captured video resolution.');
 return {width:Math.max(2,Math.round(width*target/height/2)*2),height:target};
}
export function qualityConfig(width:number,height:number):VideoEncoderConfig{
 return {codec:'avc1.42001f',width,height,bitrate:Math.round(width*height*2.5),framerate:8,latencyMode:'realtime',avc:{format:'avc'}};
}
export async function supportsVideoQuality(width:number,height:number){
 if(typeof VideoEncoder==='undefined'||typeof VideoDecoder==='undefined'||typeof OffscreenCanvas==='undefined')return false;
 try{return !!(await VideoEncoder.isConfigSupported(qualityConfig(width,height))).supported;}catch{return false;}
}

/** Re-encode one bounded checkpoint locally. No full-video Blob or extra upload. */
export async function recordingQuality(bytes:ArrayBuffer,target:number,signal:AbortSignal){
 signal.throwIfAborted();
 if(!bytes.byteLength||bytes.byteLength>40_000_000)throw Error('Invalid recording checkpoint.');
 const input=createFile(true);let parseError=false;input.onError=()=>{parseError=true;};
 input.appendBuffer(Object.assign(bytes,{fileStart:0}));input.flush();
 const info=input.getInfo(),track=info.videoTracks?.[0],first=track&&input.getTrackSample(track.id,0);
 if(parseError||info.tracks?.length!==1||!track?.video||!track.codec.startsWith('avc1.')||track.nb_samples<1||track.nb_samples>4810||!first?.is_sync)throw Error('This checkpoint cannot be converted.');
 const dimensions=qualityDimensions(track.video.width,track.video.height,target);
 if(track.video.height===target)return bytes;
 if(!await supportsVideoQuality(dimensions.width,dimensions.height))throw Error('This browser cannot prepare the selected quality.');
 const description=first.description as {avcC?:{write(stream:DataStream):void}};
 if(!description.avcC)throw Error('The source video configuration is missing.');
 const config=new DataStream();description.avcC.write(config);
 const canvas=new OffscreenCanvas(dimensions.width,dimensions.height),context=canvas.getContext('2d');if(!context)throw Error('Video quality conversion is unavailable.');
 const output=createFile();let outputTrack:number|undefined,failure:Error|undefined,size=0,count=0,ticks=0;
 const durations=new Map<number,number>();
 const encoder=new VideoEncoder({error:error=>{failure=error;},output:(chunk,metadata)=>{
  try{
   if(signal.aborted)return;
   size+=chunk.byteLength;if(size>40_000_000)throw Error('The converted checkpoint exceeds its playback bound.');
   if(outputTrack===undefined){
    const record=metadata?.decoderConfig?.description;if(!record)throw Error('The converted video configuration is missing.');
    const decoder=ArrayBuffer.isView(record)?new Uint8Array(record.buffer,record.byteOffset,record.byteLength).slice().buffer:new Uint8Array(record).slice().buffer;
    outputTrack=output.addTrack({type:'avc1',hdlr:'vide',timescale:1000000,...dimensions,avcDecoderConfigRecord:decoder,brands:['isom','iso6','avc1','mp41']});
    if(outputTrack===undefined)throw Error('The converted video track could not be created.');
   }
   const duration=durations.get(chunk.timestamp);if(!duration||chunk.timestamp!==ticks)throw Error('Converted frames lost their original timing.');
   const data=new Uint8Array(chunk.byteLength);chunk.copyTo(data);output.addSample(outputTrack,data,{duration,dts:ticks,cts:ticks,is_sync:chunk.type==='key'});ticks+=duration;count++;
  }catch(error){failure=error as Error;}
 }});
 const decoder=new VideoDecoder({error:error=>{failure=error;},output:frame=>{
  try{
   if(signal.aborted||failure)return;
   context.drawImage(frame,0,0,dimensions.width,dimensions.height);
   const resized=new VideoFrame(canvas,{timestamp:frame.timestamp,duration:durations.get(frame.timestamp)});
   try{encoder.encode(resized,{keyFrame:frame.timestamp===0});}finally{resized.close();}
  }catch(error){failure=error as Error;}finally{frame.close();}
 }});
 const stop=()=>{try{decoder.close();}catch{}try{encoder.close();}catch{}};
 signal.addEventListener('abort',stop,{once:true});
 try{
  encoder.configure(qualityConfig(dimensions.width,dimensions.height));
  decoder.configure({codec:track.codec,codedWidth:track.video.width,codedHeight:track.video.height,description:new Uint8Array(config.buffer).slice(8)});
  let time=0,queued=0;
  for(let index=0;index<track.nb_samples;index++){
   signal.throwIfAborted();if(failure)throw failure;
   const sample=input.getTrackSample(track.id,index);if(!sample?.data||sample.duration<=0||sample.cts!==sample.dts)throw Error('Unsupported source frame timing.');
   const end=Math.round((sample.dts-first.dts+sample.duration)*1000000/track.timescale),duration=end-time;
   durations.set(time,duration);decoder.decode(new EncodedVideoChunk({type:sample.is_sync?'key':'delta',timestamp:time,duration,data:sample.data}));time=end;
   // Decoder.flush requires the next sample to be a key frame. The recorder
   // emits one every eight frames; never build an unbounded decoded queue.
   queued++;const next=index+1<track.nb_samples?input.getTrackSample(track.id,index+1):null;
   if(!next||next.is_sync){await decoder.flush();await encoder.flush();queued=0;}
   else if(queued>=32)throw Error('This checkpoint needs original-quality playback.');
  }
  await decoder.flush();await encoder.flush();signal.throwIfAborted();if(failure)throw failure;
  if(count!==track.nb_samples||outputTrack===undefined)throw Error('The converted video is incomplete.');
  output.moov.mvhd.timescale=1000000;output.moov.mvhd.duration=ticks;
  output.getTrackById(outputTrack)!.tkhd.duration=output.getTrackById(outputTrack)!.mdia.mdhd.duration=ticks;
  return output.getBuffer().buffer;
 }finally{signal.removeEventListener('abort',stop);stop();}
}
