import {test} from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';import {setImmediate} from 'node:timers/promises';import {compileLibrary} from './support/compile-library.mjs';
const dir='.sites-runtime/recording-stream-tests';await compileLibrary(dir,['recording-stream']);
const {RecordingStream}=await import('../'+dir+'/recording-stream.mjs');
const bytes=await readFile('tests/fixtures/recording-parts/part-0.mp4');
async function ready(check){const end=Date.now()+3000;while(!check()&&Date.now()<end)await setImmediate();assert.ok(check(),'The bounded media operation must complete.');}
function fixture(){
 const saved={MediaSource:globalThis.MediaSource,fetch:globalThis.fetch,create:URL.createObjectURL,revoke:URL.revokeObjectURL};let media;const requests=[],errors=[];
 class Buffer extends EventTarget{updating=false;buffered={length:0};appendBuffer(){this.updating=true;queueMicrotask(()=>{this.updating=false;this.dispatchEvent(new Event('updateend'));});}remove(){this.appendBuffer();}}
 globalThis.MediaSource=class extends EventTarget{readyState='closed';duration=NaN;static isTypeSupported(){return true;}constructor(){super();media=this;}addSourceBuffer(){return new Buffer();}};
 globalThis.fetch=async url=>{requests.push(url);return new Response(bytes,{headers:{'Content-Type':'video/mp4'}});};URL.createObjectURL=()=> 'blob:fictional-video';URL.revokeObjectURL=()=>{};
 const video=new EventTarget();video.currentTime=0;let buffered=0;
 const player=new RecordingStream(video,message=>errors.push(message),()=>buffered++);
 const parts=n=>Array.from({length:n},(_,i)=>({url:'https://fixture.example/part-'+i,start:i*2,duration:2}));
 return{player,video,requests,errors,parts,get buffered(){return buffered;},get media(){return media;},open(){media.readyState='open';media.dispatchEvent(new Event('sourceopen'));},close(){player.close();globalThis.MediaSource=saved.MediaSource;globalThis.fetch=saved.fetch;URL.createObjectURL=saved.create;URL.revokeObjectURL=saved.revoke;}};
}
test('a growing live timeline retains a rewind, exposes its new full duration and can fetch the beginning again',async()=>{
 const f=fixture();try{
  f.video.currentTime=60;f.player.update(f.parts(35),70);f.open();await ready(()=>f.buffered===1);assert.equal(f.media.duration,70);assert.ok(!f.requests.includes('https://fixture.example/part-0'));
  f.video.currentTime=0;f.video.dispatchEvent(new Event('seeking'));await ready(()=>f.buffered===2);assert.ok(f.requests.includes('https://fixture.example/part-0'));assert.equal(f.video.currentTime,0);
  const count=f.requests.length;f.player.update(f.parts(40),80);await ready(()=>f.buffered===3);assert.equal(f.media.duration,80);assert.equal(f.video.currentTime,0);assert.equal(f.requests.length,count,'Appending distant footage must not refetch or skip the viewer’s current window.');assert.deepEqual(f.errors,[]);
 }finally{f.close();}
});
test('new footage reports buffer completion without seeking past the point where playback was waiting',async()=>{
 const f=fixture();try{
  f.player.update(f.parts(1),2);f.open();await ready(()=>f.buffered===1);f.video.currentTime=2;
  f.player.update(f.parts(2),4);await ready(()=>f.buffered===2);assert.equal(f.video.currentTime,2);assert.equal(f.media.duration,4);assert.ok(f.requests.includes('https://fixture.example/part-1'));assert.deepEqual(f.errors,[]);
 }finally{f.close();}
});

test('starting at the live edge fetches its checkpoint first instead of downloading the beginning',async()=>{
 const f=fixture();try{
  f.player.close();const {RecordingStream}=await import('../'+dir+'/recording-stream.mjs');const player=new RecordingStream(f.video,message=>f.errors.push(message),undefined,{start:69});
  player.update(f.parts(35),70);f.open();await ready(()=>f.requests.length>0);assert.equal(f.requests[0],'https://fixture.example/part-34');assert.ok(!f.requests.includes('https://fixture.example/part-0'));player.close();
 }finally{f.close();}
});

test('a known small next checkpoint downloads while the current checkpoint is waiting',async()=>{
 const f=fixture(),pending=[];try{
  globalThis.fetch=(url,{signal})=>new Promise((resolve,reject)=>{f.requests.push(url);pending.push(()=>resolve(new Response(bytes,{headers:{'Content-Type':'video/mp4'}})));signal.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')));});
  f.player.update(f.parts(2).map(p=>({...p,size:bytes.length})),4);f.open();await ready(()=>f.requests.length===2);assert.deepEqual(f.requests,['https://fixture.example/part-0','https://fixture.example/part-1']);
  pending.forEach(resolve=>resolve());await ready(()=>f.buffered===1);assert.deepEqual(f.errors,[]);
 }finally{f.close();}
});
