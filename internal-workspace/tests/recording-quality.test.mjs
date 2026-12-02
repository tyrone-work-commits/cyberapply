import {test} from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';import {compileLibrary} from './support/compile-library.mjs';
await compileLibrary('.sites-runtime/quality-tests',['recording-quality']);
const {videoQualityOptions,qualityDimensions,recordingQuality,supportsVideoQuality}=await import('../.sites-runtime/quality-tests/recording-quality.mjs');
test('quality choices never promise more pixels than the original',()=>{
 assert.deepEqual(videoQualityOptions(540).map(x=>x.value),['original',360,240]);
 assert.deepEqual(videoQualityOptions(1080).map(x=>x.value),['original',720,540,360,240]);
 assert.deepEqual(qualityDimensions(960,540,360),{width:640,height:360});
 assert.deepEqual(qualityDimensions(960,540,240),{width:426,height:240});
 assert.throws(()=>qualityDimensions(960,540,720),/exceeds/);
});
test('unsupported browsers retain original playback and cancellation rejects before codecs start',async()=>{
 assert.equal(await supportsVideoQuality(640,360),false);
 const bytes=await readFile('tests/fixtures/recording-parts/part-0.mp4'),controller=new AbortController();controller.abort();
 await assert.rejects(()=>recordingQuality(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength),360,controller.signal),{name:'AbortError'});
});
