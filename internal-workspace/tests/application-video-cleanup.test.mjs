import {test} from 'node:test';import assert from 'node:assert/strict';import {compileLibrary} from './support/compile-library.mjs';
const dir='.sites-runtime/application-video-cleanup-tests';await compileLibrary(dir,['application-media-cleanup','agent-watch-storage','application-recordings']);
const {cleanApplicationMedia}=await import('../'+dir+'/application-media-cleanup.mjs');
const {watchStorageKeys}=await import('../'+dir+'/agent-watch-storage.mjs');
const {recordingPrefix}=await import('../'+dir+'/application-recordings.mjs');
test('application deletion removes every recording checkpoint and live buffer, preserving unrelated applications and CVs',async()=>{
 const owner='fictional',id='deleted',prefix=recordingPrefix(owner,id),keep=['owners/fictional/cvs/original.pdf',recordingPrefix(owner,'keep')+'clip.mp4',recordingPrefix('other',id)+'clip.mp4'];
 const objects=new Set([...watchStorageKeys(owner,id).all,...Array.from({length:2200},(_,n)=>prefix+n+'.mp4'),...keep]);let pending=[{request_id:id,cover_key:null}];
 const store={rows:async()=>pending,complete:async id=>{pending=pending.filter(r=>r.request_id!==id);},count:async()=>pending.length};
 const bucket={list:async({prefix,limit})=>({objects:[...objects].filter(k=>k.startsWith(prefix)).slice(0,limit).map(key=>({key}))}),delete:async keys=>{for(const key of keys)objects.delete(key);}};
 assert.equal((await cleanApplicationMedia(owner,store,bucket,3)).cleanupPending,1);
 assert.equal((await cleanApplicationMedia(owner,store,bucket,20)).cleanupPending,0);
 assert.deepEqual([...objects].sort(),keep.sort());
 assert.equal((await cleanApplicationMedia(owner,store,bucket)).cleanupPending,0);
});
test('a media storage outage retains durable deletion work until physical cleanup succeeds',async()=>{
 const objects=new Set([recordingPrefix('fixture','deleted')+'part.mp4']);let pending=true,fail=true;
 const store={rows:async()=>pending?[{request_id:'deleted',cover_key:null}]:[],complete:async()=>{pending=false;},count:async()=>Number(pending)};
 const bucket={delete:async keys=>{if(fail)throw Error('Synthetic outage');keys.forEach(k=>objects.delete(k));},list:async({prefix})=>({objects:[...objects].filter(k=>k.startsWith(prefix)).map(key=>({key}))})};
 assert.equal((await cleanApplicationMedia('fixture',store,bucket)).cleanupPending,1);assert.equal(objects.size,1);
 fail=false;assert.equal((await cleanApplicationMedia('fixture',store,bucket)).cleanupPending,0);assert.equal(objects.size,0);
});
