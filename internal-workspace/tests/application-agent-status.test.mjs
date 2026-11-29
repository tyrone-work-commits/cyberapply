import {test} from 'node:test';
import assert from 'node:assert/strict';
import {compileLibrary} from './support/compile-library.mjs';
await compileLibrary('.sites-runtime/application-agent-status-tests',['application-agent-status']);
const {applicationAgentIndicator:indicator}=await import('../.sites-runtime/application-agent-status-tests/application-agent-status.mjs');
const now=Date.parse('2026-11-29T20:00:00Z');
const runner={enabled:true,runnerState:'working',runnerLastSeenAt:new Date(now-1000).toISOString()};
test('setup or a saved processing status alone cannot look online',()=>{
 for(const value of [{...runner,runnerLastSeenAt:undefined},{...runner,enabled:false},{...runner,runnerState:'stopped'},{...runner,runnerLastSeenAt:new Date(now-75001).toISOString()},{...runner,runnerLastSeenAt:new Date(now+1).toISOString()}])assert.equal(indicator(value,'processing',now).label,'Agent offline');
});
test('connected idle and working requests have distinct labels',()=>{
 assert.equal(indicator(runner,'processing',now).label,'Agent working');
 for(const state of ['queued','applied','uncertain','needs_attention'])assert.equal(indicator(runner,state,now).label,'Agent online');
 assert.equal(indicator({...runner,runnerState:'running'},'processing',now).label,'Agent online');
});
test('initial and failed reads stay grey and do not assert a disconnection',()=>{
 assert.equal(indicator(null,'processing',now).tone,'checking');
 assert.equal(indicator(runner,'processing',now,true).label,'Agent status unavailable');
 assert.equal(indicator({...runner,runnerState:'needs_review'},'processing',now).tone,'attention');
});
