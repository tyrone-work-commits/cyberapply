import {test} from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
const dir='.sites-runtime/workspace-navigation-tests';await mkdir(dir,{recursive:true});
for(const name of ['cv-review-navigation','workspace-navigation'])await writeFile(`${dir}/${name}.mjs`,ts.transpileModule(await readFile(`lib/${name}.ts`,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText.replace(/from '(\.\/[^']+)'/g,"from '$1.mjs'"));
const {workspaceDestination:destination}=await import('../'+dir+'/workspace-navigation.mjs');
const route=view=>destination(new URLSearchParams({view,job:'old-job',scan:'old-scan',session:'old-session',tool:'scan'}));
test('removed career bookmarks resolve to CV files and discard creation context',()=>{
 for(const view of ['scan','scans','optimize','linkedin','builder','cover-letters'])for(const suffix of ['',':saved-record'])assert.deepEqual(route(view+suffix),{tab:'workspace',href:'/workspace?view=workspace'});
});
test('retired practice, learning and notification bookmarks return to account settings',()=>{
 for(const view of ['interview','learn','learn:old-article','notifications'])assert.deepEqual(route(view),{tab:'help',href:'/account',account:true});
 assert.deepEqual(route('answers'),{tab:'explore',href:'/account?tab=answers',account:true});
});
test('current navigation, followed companies and job details remain available',()=>{
 for(const view of ['explore','saved','applications','workspace','activity','help','companies'])assert.equal(route(view).tab,view);
 assert.equal(route('company:Example').tab,'companies');
 assert.equal(route('company:Example').href,'/workspace?view=company%3AExample');
 assert.equal(destination(new URLSearchParams('view=search&job=job-1&external=1')).href,'/workspace?view=search&job=job-1&external=1');
 for(const view of ['tracker','actions'])assert.equal(route(view).tab,'applications');
 for(const view of ['dashboard','billing','inbox','extension','extension-import','unknown'])assert.deepEqual(route(view),{tab:'explore',href:'/workspace?view=explore'});
});
