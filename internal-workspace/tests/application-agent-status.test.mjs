import {test} from 'node:test';
import assert from 'node:assert/strict';
import {compileLibrary} from './support/compile-library.mjs';
await compileLibrary('.sites-runtime/application-agent-status-tests',['application-agent-status']);
const {applicationAgentIndicator:indicator}=await import('../.sites-runtime/application-agent-status-tests/application-agent-status.mjs');
const now=Date.parse('2026-11-29T20:00:00Z');
const runner={enabled:true,runnerState:'working',runnerLastSeenAt:new Date(now-1000).toISOString()};
test('temporary offline states ask the user to wait without claiming a live connection',()=>{
 for(const value of [{...runner,runnerLastSeenAt:undefined},{...runner,runnerState:'waiting_for_connection'},{...runner,runnerLastSeenAt:new Date(now-75001).toISOString()},{...runner,runnerLastSeenAt:new Date(now+1).toISOString()}]){
  const result=indicator(value,'processing',now);assert.equal(result.label,'Agent reconnecting');assert.equal(result.tone,'checking');assert.match(result.description,/wait.*reconnects automatically/);
 }
});

test('setup, stopped and revoked connections do not promise automatic recovery',()=>{
 assert.equal(indicator({...runner,enabled:false},'processing',now).label,'Agent setup needed');
 assert.equal(indicator({...runner,runnerState:'stopped'},'processing',now).label,'Agent stopped');
 const invalid=indicator({...runner,runnerState:'reconnect_required'},'processing',now);assert.equal(invalid.tone,'attention');assert.match(invalid.description,/do not expire automatically/);
});
test('connected idle and working requests have distinct labels',()=>{
 assert.equal(indicator(runner,'processing',now).label,'Agent working');
 for(const state of ['queued','applied','uncertain','needs_attention'])assert.equal(indicator(runner,state,now).label,'Agent online');
 assert.equal(indicator({...runner,runnerState:'running'},'processing',now).label,'Agent online');
});
test('initial and failed reads stay grey and do not assert a disconnection',()=>{
 assert.equal(indicator(null,'processing',now).tone,'checking');
 assert.equal(indicator(runner,'processing',now,true).label,'Checking agent connection');
 assert.equal(indicator({...runner,runnerState:'needs_review'},'processing',now).tone,'attention');
});

test('fresh heartbeat restores online automatically without changing saved application progress',()=>{
 const request={status:'needs_attention',result:{message:'Saved employer question pause'}};const before=structuredClone(request);
 assert.equal(indicator({...runner,runnerLastSeenAt:new Date(now-76000).toISOString()},request.status,now).label,'Agent reconnecting');
 assert.equal(indicator(runner,request.status,now).label,'Agent online');assert.deepEqual(request,before);
});
