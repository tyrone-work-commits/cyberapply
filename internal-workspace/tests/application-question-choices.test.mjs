import {test} from 'node:test';import assert from 'node:assert/strict';import ts from 'typescript';import {readFile,writeFile,mkdir} from 'node:fs/promises';
const dir='.sites-runtime/application-choice-tests';await mkdir(dir,{recursive:true});
for(const name of ['application-form-questions','employer-location-choices','application-question-choices','employer-questions'])await writeFile(`${dir}/${name}.mjs`,ts.transpileModule(await readFile(`lib/${name}.ts`,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText.replace(/from '(\.\/[^']+)'/g,"from '$1.mjs'"));
const {applicationQuestionChoices}=await import('../'+dir+'/application-question-choices.mjs');
const {employerChoiceCatalog}=await import('../'+dir+'/employer-location-choices.mjs');
const entry={question:'Which shift?*',field_type:'combobox'},app={jobId:'job',report:{questions:[]},result:{at:'2026-11-02T10:00:00Z'}};
const memory=(extra={})=>({question:'Which shift?',fieldType:'combobox',jobId:'job',options:['Day','Night'],...extra});

test('long choices with identical prefixes stay distinct through the Applications catalog',()=>{
 const prefix='Employer-provided details. '.repeat(50),options=[prefix+'First choice',prefix+'Second choice'];
 const result=applicationQuestionChoices(app,{...entry,options});
 assert.deepEqual(result.options,options);assert.equal(result.truncated,false);
});
test('length, Unicode and catalog bounds omit whole options with a visible truncation flag',()=>{
 assert.deepEqual(employerChoiceCatalog('Shift',['x'.repeat(4001),'Whole']),{options:['Whole'],truncated:true});
 assert.deepEqual(employerChoiceCatalog('Shift',['🙂'.repeat(2001),'Whole']),{options:['Whole'],truncated:true});
 const offered=Array.from({length:10},(_,i)=>String(i)+'x'.repeat(3900)),result=employerChoiceCatalog('Shift',offered);
 assert.equal(result.truncated,true);assert.ok(result.options.length>0);assert.ok(result.options.every(v=>offered.includes(v)));
 assert.equal(applicationQuestionChoices(app,{...entry,options:['x'.repeat(4001)]}).truncated,true);
});

test('an original dropdown uses its recorded options, while prose remains a text control',()=>{
 const report={...app,report:{questions:[{question:'Which shift?',field_type:'combobox',options:['Early','Late']}]}};
 assert.deepEqual(applicationQuestionChoices(report,entry,[memory()]).options,['Early','Late']);
 assert.equal(applicationQuestionChoices(app,{question:'Describe your work',field_type:'textarea'},[]).isDropdown,false);
});
test('exact vacancy choices saved in Edit Profile fill a missing older report',()=>{
 const r=applicationQuestionChoices(app,entry,[memory()]);assert.equal(r.isDropdown,true);assert.deepEqual(r.options,['Day','Night']);
});
test('another employer or question cannot supply options to this application',()=>{
 assert.deepEqual(applicationQuestionChoices(app,entry,[memory({optionsJobId:'other'})]).options,[]);
 assert.deepEqual(applicationQuestionChoices(app,entry,[memory({question:'Other question'})]).options,[]);
});
test('fresh same-vacancy profile choices replace outdated report choices',()=>{
 const report={...app,report:{questions:[{question:'Which shift?',field_type:'combobox',options:['Old']}]}},r=applicationQuestionChoices(report,entry,[memory({optionsCheckedAt:'2026-11-02T11:00:00Z'})]);assert.deepEqual(r.options,['Day','Night']);
});
test('missing choices stay empty and no option or human answer is automatically selected',()=>{
 const before=structuredClone(app);assert.deepEqual(applicationQuestionChoices(app,entry,[]),{multiple:false,isDropdown:true,isCheckbox:false,options:[],truncated:false});assert.deepEqual(app,before);
 const human={question:'Which describes you?',field_type:'combobox',options:['I am an AI, bot, or automated program.','I am a human.']};assert.deepEqual(applicationQuestionChoices(app,human).options,human.options);assert.equal(human.value,undefined);
});
test('truncated menus and malformed option entries are represented without executing content',()=>{
 const r=applicationQuestionChoices(app,{...entry,options:[' Day ',null,7,'Night'],optionsTruncated:true});assert.deepEqual(r.options,['Day','Night']);assert.equal(r.truncated,true);
});

test('a technical text fallback uses the actual dropdown captured for that exact question',()=>{
 const report={...app,report:{questions:[{question:'Which shift?',field_type:'combobox',options:['Day','Night']}]}};
 assert.equal(applicationQuestionChoices(report,{...entry,field_type:'text'}).isDropdown,true);
 assert.deepEqual(applicationQuestionChoices(report,{...entry,field_type:'text'}).options,['Day','Night']);
});


test('checkbox metadata wins over an unresolved text fallback without turning it into a dropdown',()=>{
 const request={...app,report:{questions:[{question:'Acknowledged',field_type:'checkbox'}]}};
 const result=applicationQuestionChoices(request,{question:'Acknowledged',field_type:'text'});
 assert.equal(result.isCheckbox,true);assert.equal(result.isDropdown,false);assert.deepEqual(result.options,[]);
});


test('an earlier text helper cannot hide the actual labelled checkbox',()=>{
 const request={...app,report:{questions:[{question:'Acknowledged',field_type:'text'},{question:'Acknowledged',field_type:'checkbox'}]}};
 const result=applicationQuestionChoices(request,{question:'Acknowledged',field_type:'text'});
 assert.equal(result.isCheckbox,true);assert.equal(result.isDropdown,false);
});


test('multi-select metadata restores the original menu without turning real checkboxes into menus',()=>{
 const q={question:'Are you open to travel if required?*',field_type:'combobox',options:['No Travel','0-25%','25-50%','50%+'],multiple:true};
 const r=applicationQuestionChoices({...app,report:{questions:[q]}},{question:q.question,field_type:'text'});assert.equal(r.multiple,true);assert.equal(r.isDropdown,true);assert.equal(r.isCheckbox,false);assert.equal(r.options.length,4);
 const checkbox=applicationQuestionChoices(app,{question:'I agree',field_type:'checkbox',multiple:true});assert.equal(checkbox.isCheckbox,true);assert.equal(checkbox.multiple,false);
});
