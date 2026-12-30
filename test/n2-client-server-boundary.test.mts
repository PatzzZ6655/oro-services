import test from "node:test";
import assert from "node:assert/strict";
import {readdirSync,readFileSync,existsSync,statSync} from "node:fs";
import {join,dirname,relative,resolve} from "node:path";
import ts from "typescript";

test("every client entry avoids N2 database/runtime modules through value imports and re-exports",()=>{
 const src=join(process.cwd(),"src");
 const forbidden=new Set(["lib/platform/cutover/n2-runtime.ts","lib/platform/cutover/n2-automation.ts","lib/platform/cutover/n2-financial-view.ts","lib/platform/cutover/n2-hold-review.ts","lib/platform/local-pg-query.ts"]);
 function files(dir:string):string[]{return readdirSync(dir,{withFileTypes:true}).flatMap(entry=>entry.isDirectory()?files(join(dir,entry.name)):/\.(ts|tsx)$/.test(entry.name)?[join(dir,entry.name)]:[])}
 function modulePath(from:string,specifier:string){const base=specifier.startsWith("@/")?join(src,specifier.slice(2)):specifier.startsWith(".")?resolve(dirname(from),specifier):null;if(!base)return null;for(const suffix of ["",".ts",".tsx","/index.ts","/index.tsx"])if(existsSync(base+suffix)&&statSync(base+suffix).isFile())return base+suffix;return null}
 const graph=new Map<string,string[]>(),clients:string[]=[];
 for(const file of files(src)){
  const source=ts.createSourceFile(file,readFileSync(file,"utf8"),ts.ScriptTarget.Latest,true);
  if(source.statements.some(s=>ts.isExpressionStatement(s)&&ts.isStringLiteral(s.expression)&&s.expression.text==="use client"))clients.push(file);
  const edges:string[]=[];
  for(const s of source.statements){
   if(ts.isImportDeclaration(s)&&!s.importClause?.isTypeOnly&&ts.isStringLiteral(s.moduleSpecifier)){
    const c=s.importClause;
    if(c?.namedBindings&&ts.isNamedImports(c.namedBindings)&&!c.name&&c.namedBindings.elements.length&&c.namedBindings.elements.every(e=>e.isTypeOnly))continue;
    const target=modulePath(file,s.moduleSpecifier.text);if(target)edges.push(target);
   }
   if(ts.isExportDeclaration(s)&&!s.isTypeOnly&&s.moduleSpecifier&&ts.isStringLiteral(s.moduleSpecifier)){
    if(s.exportClause&&ts.isNamedExports(s.exportClause)&&s.exportClause.elements.length&&s.exportClause.elements.every(e=>e.isTypeOnly))continue;
    const target=modulePath(file,s.moduleSpecifier.text);if(target)edges.push(target);
   }
  }
  graph.set(file,edges);
 }
 const violations:string[]=[];
 for(const client of clients){
  const pending=[[client]],seen=new Set([client]);
  while(pending.length){const path=pending.shift()!,last=path.at(-1)!;
   if(forbidden.has(relative(src,last))){violations.push(path.map(p=>relative(src,p)).join(" -> "));break}
   for(const edge of graph.get(last)??[])if(!seen.has(edge)){seen.add(edge);pending.push([...path,edge])}
  }
 }
 assert.ok(clients.length>0,"client discovery must not be empty");
 assert.deepEqual(violations,[]);
});
