import {test} from 'node:test';import assert from 'node:assert/strict';import ts from 'typescript';import {readFile} from 'node:fs/promises';
const source=await readFile('lib/application-recordings.ts','utf8');const code=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText;const {recordingClaimValid,recordingRange,retainedRecordingClaim}=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
test('media can recover an expired form lease without authorizing another form run',()=>{const now=Date.now(),claim={id:'exact',at:new Date(now-2*3600000).toISOString()};assert.equal(recordingClaimValid({status:'uncertain',claim},'exact',now),true);for(const [status,id] of [['queued','exact'],['uncertain','other']])assert.equal(recordingClaimValid({status,claim},id,now),false);assert.equal(recordingClaimValid({status:'uncertain',claim:{id:'exact',at:new Date(now-31*86400000).toISOString()}},'exact',now),false);assert.equal(recordingClaimValid({status:'uncertain'},'exact',now),false);});
test('native video seeking rejects ambiguous or invalid ranges',()=>{assert.deepEqual(recordingRange('bytes=20-',100),{offset:20,length:80});assert.deepEqual(recordingRange('bytes=-5',100),{offset:95,length:5});for(const value of ['bytes=101-','bytes=0-1,3-4','bytes=-0'])assert.equal(recordingRange(value,100),'invalid');});

test('earlier media requires a retained retry or an existing owned recording, with the same age bound',()=>{
 const now=Date.now(),at=new Date(now-3600000).toISOString(),closedAt=new Date(now-60000).toISOString();
 const item={at,manualRetryHistory:[{claimId:'old',closedAt}]},before=structuredClone(item);
 assert.deepEqual(retainedRecordingClaim(item,'old',undefined,now),{id:'old',at});
 assert.deepEqual(retainedRecordingClaim({},'old',{claimId:'old',startedAt:at},now),{id:'old',at});
 assert.equal(retainedRecordingClaim(item,'unknown',undefined,now),null);
 assert.equal(retainedRecordingClaim({},'wrong',{claimId:'old',startedAt:at},now),null);
 assert.equal(retainedRecordingClaim({},'old',{claimId:'old',startedAt:new Date(now-31*86400000).toISOString()},now),null);
 assert.equal(retainedRecordingClaim({},'old',{claimId:'old',startedAt:new Date(now+120000).toISOString()},now),null);
 assert.deepEqual(item,before,'media validation does not change any form claim or application');
});
