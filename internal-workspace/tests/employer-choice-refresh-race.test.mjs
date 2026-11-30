import {test} from 'node:test';import assert from 'node:assert/strict';import ts from 'typescript';import {readFile} from 'node:fs/promises';
// Exercise the actual store transaction with deterministic storage/network races.
const source=(await readFile('lib/cyber-store.ts','utf8')).replace(/\r\n/g,'\n'),start=source.indexOf('export async function refreshApplicationQuestionChoices('),end=source.indexOf('\n}\n',start)+2;
const code=ts.transpileModule(source.slice(start,end).replace('export ',''),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText;
class DomainError extends Error{constructor(message,status=400){super(message);this.status=status;}}
function setup({race=false,processing=false,foreign=false}={}){
 let snapshot={revision:8,state:{jobs:[{id:'job',source:{provider:'greenhouse',board:'fixture',externalId:'123'}}],applications:foreign?[]:[{id:'app',jobId:'job',status:processing?'processing':'needs_attention',confirmedAnswers:[{question:'Other answer',value:'User edit'}],cv:{fileId:'original-cv'},claim:{id:'original-claim'},report:{}}]}};
 let saved=0,fetched=0;
 const load=async()=>structuredClone(snapshot),fetchEmployerQuestions=async()=>{fetched++;return [{question:'Are you Hispanic/Latino?',field_type:'combobox',options:['Yes','No','Decline To Self Identify']}];};
 const merge=(state,id,rows)=>{state.applications[0].report.questions=rows;return 'Refreshed';};
 const queue=(state)=>{state.applications[0].report.menuLease='metadata-only';return true;};
 const save=async(user,revision,state)=>{saved++;assert.equal(revision,snapshot.revision);if(race&&saved===1){snapshot.revision++;snapshot.state.applications[0].confirmedAnswers[0].value='Concurrent user edit';throw new DomainError('Conflict',409);}snapshot={revision:revision+1,state};return structuredClone(snapshot);};
 const refresh=new Function('DomainError','load','fetchEmployerQuestions','mergeApplicationQuestionChoices','queueMissingLocationChoices','save',code+';return refreshApplicationQuestionChoices;')(DomainError,load,fetchEmployerQuestions,merge,queue,save);
 return {refresh,read:()=>({snapshot,saved,fetched})};
}
test('stale client metadata refresh merges into current owner revision without losing answers/CV/claim',async()=>{
 const h=setup();await h.refresh({userId:'fixture-owner'},3,'app');const {snapshot,saved,fetched}=h.read(),a=snapshot.state.applications[0];
 assert.equal(saved,1);assert.equal(fetched,1);assert.equal(a.status,'needs_attention');assert.equal(a.confirmedAnswers[0].value,'User edit');assert.equal(a.cv.fileId,'original-cv');assert.equal(a.claim.id,'original-claim');assert.equal(a.report.questions[0].options.length,3);
});
test('concurrent save retry reloads and preserves the newer user answer, fetching the public feed once',async()=>{
 const h=setup({race:true});await h.refresh({userId:'fixture-owner'},3,'app');const {snapshot,saved,fetched}=h.read();assert.equal(saved,2);assert.equal(fetched,1);assert.equal(snapshot.state.applications[0].confirmedAnswers[0].value,'Concurrent user edit');
});
test('missing/foreign, active and impossible future revisions cannot refresh or save',async()=>{
 for(const options of [{foreign:true},{processing:true}]){const h=setup(options);await assert.rejects(h.refresh({userId:'fixture-owner'},3,'app'));assert.equal(h.read().saved,0);assert.equal(h.read().fetched,0);}
 const h=setup();await assert.rejects(h.refresh({userId:'fixture-owner'},99,'app'));assert.equal(h.read().saved,0);
});
