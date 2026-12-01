import {test} from 'node:test';import assert from 'node:assert/strict';import ts from 'typescript';import {mkdir,readFile,writeFile} from 'node:fs/promises';
const dir='.sites-runtime/connector-status-tests';await mkdir(dir,{recursive:true});
await (await import('./support/compile-library.mjs')).compileLibrary(dir,['agent-connection-policy']);
for(const name of ['agent-presence','connector-status'])await writeFile(`${dir}/${name}.mjs`,ts.transpileModule(await readFile(`lib/${name}.ts`,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText.replace(/from '(\.\/[^']+)'/g,"from '$1.mjs'"));
const {connectorStatus:status}=await import('../'+dir+'/connector-status.mjs');
const now=Date.parse('2026-11-29T12:00:00Z'),config={enabled:true,tokenHash:'private-current-hash',expiresAt:new Date(now+60000).toISOString()},state={newApplicationAgent:config},row={token_hash:config.tokenHash,state:'checking',seen_at:new Date(now-1000).toISOString()};
test('setup alone and old/other-connection heartbeats never imply an online runner',()=>{
 for(const presence of [null,{...row,token_hash:'other-owner-or-token'},{...row,seen_at:new Date(now-76000).toISOString()},{...row,seen_at:new Date(now+1000).toISOString()}]){const result=status(state,presence,now);assert.equal(result.connections.runnerConfigured,true);assert.equal(result.submissionConnected,false);}
 for(const candidate of [{}, {newApplicationAgent:{...config,enabled:false}}])assert.equal(status(candidate,row,now).submissionConnected,false);
 assert.equal(status({newApplicationAgent:{...config,expiresAt:new Date(now-86400000).toISOString()}},row,now).submissionConnected,true);
});
test('fresh supported runner states report preparation with explicit manual boundaries and no secrets',()=>{
 for(const mode of ['checking','running','working','needs_review']){
  const result=status(state,{...row,state:mode},now);assert.equal(result.submissionConnected,true);assert.equal(result.connections.runnerOnline,true);
  assert.equal(result.connections.protectedFinalSubmit,'manual');assert.equal(result.connections.humanAndPrivateVerification,'manual');assert.equal(result.connections.appliedRequires,'employer_confirmation');
  assert.doesNotMatch(JSON.stringify(result),/private-current-hash|token_hash|tokenHash|receipt/);
 }
 assert.equal(Object.keys(status(state,row,now).connections.jobDiscovery).filter(key=>!['method','refresh'].includes(key)).length,6);
 for(const mode of ['stopped','reconnect_required','waiting_for_connection','unknown'])assert.equal(status(state,{...row,state:mode},now).submissionConnected,false);
});
test('unavailable status is explicit and the status read never mutates records',()=>{
 const before=structuredClone(state),result=status(state,row,now,false);assert.equal(result.connections.runnerState,'unavailable');assert.equal(result.connections.statusAvailable,false);assert.equal(result.submissionConnected,false);assert.deepEqual(state,before);
});
