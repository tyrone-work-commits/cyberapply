import {test} from 'node:test';
import assert from 'node:assert/strict';
import {compileLibrary} from './support/compile-library.mjs';
await compileLibrary('.sites-runtime/presence-tests',['agent-presence']);
const {runnerPresence}=await import('../.sites-runtime/presence-tests/agent-presence.mjs');
const now=Date.parse('2026-10-29T12:00:00Z'),config={enabled:true,tokenHash:'new',expiresAt:'2026-11-29T12:00:00Z'};
test('a valid token alone does not report a running agent',()=>{assert.equal(runnerPresence(config,null,now).runnerState,'not_reporting');});
test('only fresh presence for this connection is active',()=>{
 const row={token_hash:'new',state:'working',seen_at:new Date(now-20000).toISOString()};
 assert.equal(runnerPresence(config,row,now).runnerState,'working');
 assert.equal(runnerPresence(config,{...row,seen_at:new Date(now-76000).toISOString()},now).runnerState,'not_reporting');
 assert.equal(runnerPresence(config,{...row,token_hash:'old'},now).runnerState,'not_reporting');
 assert.equal(runnerPresence(config,{...row,seen_at:new Date(now+1000).toISOString()},now).runnerState,'not_reporting');
});
test('stopped and disconnected states cannot look online; legacy expiry is no longer authorization',()=>{
 const row={token_hash:'new',state:'stopped',seen_at:new Date(now).toISOString()};
 assert.equal(runnerPresence(config,row,now).runnerState,'stopped');
 assert.equal(runnerPresence({...config,expiresAt:'2026-01-01'},row,now).runnerState,'stopped');
 assert.equal(runnerPresence({...config,expiresAt:null},{...row,state:'working'},now).runnerState,'working');
 assert.equal(runnerPresence({...config,enabled:false},{...row,state:'working'},now).runnerState,'disconnected');
 assert.equal(runnerPresence(undefined,row,now).runnerState,'disconnected');
});
