import ts from 'typescript';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {dirname,resolve,sep,posix} from 'node:path';
import {fileURLToPath} from 'node:url';

const library=fileURLToPath(new URL('../../lib/',import.meta.url));

/** Compile each entry's real runtime imports; replace only explicit test infrastructure. */
export async function compileLibrary(directory,entries,{overrides={},externals={}}={}){
 const output=resolve(directory),seen=new Set();
 async function compile(name){
  if(seen.has(name))return;
  const sourcePath=resolve(library,name+'.ts'),target=resolve(output,name+'.mjs');
  if(!sourcePath.startsWith(library)||!target.startsWith(output+sep))throw new Error('Test modules must stay inside their library/output directories.');
  seen.add(name);
  const source=overrides[name]??await readFile(sourcePath,'utf8');
  let code=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText;
  const tree=ts.createSourceFile(name+'.mjs',code,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS),edits=[],dependencies=[];
  function specifier(node){
   const value=externals[node.text]??node.text;
   if(!value.startsWith('./')&&!value.startsWith('../'))return;
   const relative=value.replace(/\.(?:ts|mjs|js)$/,'');
   dependencies.push(posix.normalize(posix.join(posix.dirname(name),relative)));
   edits.push({start:node.getStart(tree),end:node.end,value:JSON.stringify(relative+'.mjs')});
  }
  function visit(node){
   if((ts.isImportDeclaration(node)||ts.isExportDeclaration(node))&&node.moduleSpecifier&&ts.isStringLiteral(node.moduleSpecifier))specifier(node.moduleSpecifier);
   if(ts.isCallExpression(node)&&node.expression.kind===ts.SyntaxKind.ImportKeyword&&node.arguments.length===1&&ts.isStringLiteral(node.arguments[0]))specifier(node.arguments[0]);
   ts.forEachChild(node,visit);
  }
  visit(tree);
  for(const edit of edits.sort((a,b)=>b.start-a.start))code=code.slice(0,edit.start)+edit.value+code.slice(edit.end);
  await mkdir(dirname(target),{recursive:true});await writeFile(target,code);
  for(const dependency of dependencies)await compile(dependency);
 }
 for(const entry of entries)await compile(entry);
}
