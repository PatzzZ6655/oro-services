import { invoiceAmountTableRows,type PriceSnapshot } from "@/lib/platform/service-catalogue/library";

type Cell={start:number;end:number;text:string};
type Table={start:number;rows:Cell[][]};
type JsonObject=Record<string,unknown>;
const obj=(v:unknown):JsonObject=>v&&typeof v==="object"&&!Array.isArray(v)?v as JsonObject:{};
const arr=(v:unknown):unknown[]=>Array.isArray(v)?v:[];
const index=(v:unknown):number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>0?v:0;

function textCell(value:unknown):Cell{
 const cell=obj(value),content=arr(cell.content);
 if(content.length!==1)throw new Error("Amount table cell must have one text paragraph.");
 const block=obj(content[0]),elements=arr(obj(block.paragraph).elements);
 const text=elements.map(e=>{const run=obj(obj(e).textRun);if(typeof run.content!=="string")throw new Error("Amount cell contains a non-text object.");return run.content;}).join("");
 const start=index(block.startIndex),end=index(block.endIndex);
 if(!start||end<=start||text.length!==end-start||!text.endsWith("\n"))throw new Error("Amount cell indexes cannot be verified.");
 return {start,end:end-1,text:text.slice(0,-1).trim()};
}

function findTable(doc:unknown):Table{
 const matches:Table[]=[];
 for(const raw of arr(obj(obj(doc).body).content)){
   const element=obj(raw),table=obj(element.table),rows=arr(table.tableRows);
   if(!rows.length)continue;
   const labels=arr(obj(rows[0]).tableCells);
   if(labels.length!==2)continue;
   // Look for exact amount table header; other tables not parsed.
   try{
     const names=labels.map(textCell);
     if(names[0]?.text!=="Description"||names[1]?.text!=="Amount (AUD)")continue;
   }catch{continue;}
   const start=index(element.startIndex);
   if(!start)throw new Error("Amount table identity is invalid.");
   const parsed=rows.map(row=>arr(obj(row).tableCells).map(textCell));
   if(parsed.some(row=>row.length!==2))throw new Error("Unexpected amount table column count.");
   matches.push({start,rows:parsed});
 }
 if(matches.length!==1)throw new Error("Expected exactly one General invoice amount table.");
 return matches[0]!;
}

function desired(snapshot:PriceSnapshot):string[][]{
 const rows=invoiceAmountTableRows(snapshot).map(row=>[row.description,row.amount]);
 if(rows.length<4||rows.length>123)throw new Error("Invoice amount row count is invalid.");
 return [["Description","Amount (AUD)"],...rows];
}
const knownSkeleton=[["Description","Amount (AUD)"],["Labour","$ {{labour_amount}}"],["Subtotal (excl. GST):","$ subtotal_ex_gst"],["GST (10%):","$ gst_amount"],["TOTAL (incl. GST) — AMOUNT DUE:","$ total_inc_gst"]];
const same=(left:string[][],right:string[][])=>JSON.stringify(left)===JSON.stringify(right);
const cellText=(table:Table)=>table.rows.map(row=>row.map(c=>c.text));
const normal=(value:string)=>value.replace(/\u00a0/g," ").replace(/\s+/g," ").trim();

/** After existing optional module deletion, require the exact five-row V4 skeleton.
 * No template mutation, source file copying, issuing or sending occurs here. */
export function planCatalogueAmountRows(doc:unknown,snapshot:PriceSnapshot):{revisionId:string;requests:unknown[]}{
 const table=findTable(doc);
 const actual=cellText(table).map(row=>row.map(normal));
 if(!same(actual,knownSkeleton.map(row=>row.map(normal))))throw new Error("General invoice amount skeleton changed.");
 const revisionId=obj(doc).revisionId;
 if(typeof revisionId!=="string"||!revisionId)throw new Error("Missing document revision.");
 const count=desired(snapshot).length-knownSkeleton.length;
 const requests=Array.from({length:count},()=>({insertTableRow:{tableCellLocation:{tableStartLocation:{index:table.start},rowIndex:1,columnIndex:0},insertBelow:true}}));
 return {revisionId,requests};
}

/** Read back inserted rows before any write; blank row topology must match. */
export function planCatalogueAmountValues(doc:unknown,snapshot:PriceSnapshot):{revisionId:string;requests:unknown[]}{
 const table=findTable(doc),target=desired(snapshot),actual=cellText(table).map(row=>row.map(normal));
 const expected=[knownSkeleton[0]!,knownSkeleton[1]!,...Array.from({length:target.length-knownSkeleton.length},()=>["",""]),...knownSkeleton.slice(2)];
 if(!same(actual,expected.map(row=>row.map(normal))))throw new Error("Expanded amount table did not match the expected blank rows.");
 const revisionId=obj(doc).revisionId;
 if(typeof revisionId!=="string"||!revisionId)throw new Error("Missing document revision.");
 const edits:{at:number;requests:unknown[]}[]=[];
 for(let i=1;i<target.length;i++)for(let j=0;j<2;j++){
   const cell=table.rows[i]![j]!,next=target[i]![j]!;
   if(normal(cell.text)===normal(next))continue;
   if(!next.trim()||/[\r\n\u0000-\u001f]/.test(next))throw new Error("Invoice line cannot contain control characters.");
   const requests:unknown[]=[];
   if(cell.end>cell.start)requests.push({deleteContentRange:{range:{startIndex:cell.start,endIndex:cell.end}}});
   requests.push({insertText:{location:{index:cell.start},text:next}});
   edits.push({at:cell.start,requests});
 }
 return {revisionId,requests:edits.sort((a,b)=>b.at-a.at).flatMap(x=>x.requests)};
}

export function assertCatalogueAmountTable(doc:unknown,snapshot:PriceSnapshot):void{
 const actual=cellText(findTable(doc)).map(row=>row.map(normal));
 if(!same(actual,desired(snapshot).map(row=>row.map(normal))))throw new Error("Invoice amount table does not match reviewed pricing.");
}

/** Operates only on a caller-verified, newly copied General draft. The caller
 * supplies revision-controlled Docs I/O and must independently verify payment
 * identity and register only after this function returns successfully.
 * This orchestration is intentionally not exposed as a production route. */
export async function fillReviewedCatalogueTable(input:{
 snapshot:PriceSnapshot;
 readDraft:()=>Promise<unknown>;
 writeDraft:(requests:readonly unknown[],requiredRevisionId:string)=>Promise<void>;
 verifyDraftIdentity:(doc:unknown)=>void;
}):Promise<void>{
 let doc=await input.readDraft();input.verifyDraftIdentity(doc);
 const grow=planCatalogueAmountRows(doc,input.snapshot);
 if(grow.requests.length){await input.writeDraft(grow.requests,grow.revisionId);doc=await input.readDraft();input.verifyDraftIdentity(doc);}
 const values=planCatalogueAmountValues(doc,input.snapshot);
 if(values.requests.length)await input.writeDraft(values.requests,values.revisionId);
 const filled=await input.readDraft();
 input.verifyDraftIdentity(filled);
 assertCatalogueAmountTable(filled,input.snapshot);
}
