import {test} from 'node:test';import assert from 'node:assert/strict';import ts from 'typescript';import {readFile} from 'node:fs/promises';
const compile=source=>ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText;
const module=source=>import('data:text/javascript;base64,'+Buffer.from(compile(source)).toString('base64'));
const help=await module(await readFile('lib/help-content.ts','utf8'));
const source=await readFile('app/guided-tour.tsx','utf8'),tree=ts.createSourceFile('guided-tour.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
let initializer;for(const statement of tree.statements)if(ts.isVariableStatement(statement))for(const declaration of statement.declarationList.declarations)if(declaration.name.getText(tree)==='tourSteps')initializer=declaration.initializer.getText(tree);
assert.ok(initializer);const {tourSteps}=await module('export const tourSteps='+initializer);

test('Help and the tour describe current tools without directing users to removed features',()=>{
 const text=JSON.stringify([help.helpFaq,help.appChanges,tourSteps]);
 assert.doesNotMatch(text,/Watch from beginning|interview practice|notification preferences|LinkedIn profile review|CV optimization/i);
 assert.equal(tourSteps.length,17);
 assert.ok(tourSteps.every(step=>['explore','search','saved','applications','workspace','activity','account'].includes(step.area)&&step.target));
});
test('Help explains recorded playback and deletion without a separate retained-video library',()=>{
 const answer=help.helpFaq.find(row=>row.question==='How do I delete several applications?').answer;
 assert.match(answer,/deletes the selected application records and associated videos/);
 assert.doesNotMatch(answer,/Private videos|remain in Settings/);
 assert.match(help.helpFaq.find(row=>row.question==='How do I watch the agent live?').answer,/Watch recording replays the completed process/);
});
test('guidance distinguishes designated answer sources, manual clicks and actual employer confirmation',()=>{
 assert.match(help.basicHelp('Where do answers and salary come from?'),/priority over older library answers/);
 assert.match(help.basicHelp('What do the Submit counters mean?'),/zero does not mean you never submitted/);
 assert.match(help.basicHelp('What do the Submit counters mean?'),/Applied still requires the employer/);
 assert.ok(tourSteps.some(step=>step.description.includes('manual Submit clicks')));
 assert.ok(tourSteps.some(step=>step.description.includes('deleting the application deletes its videos')));
});
