import assert from "node:assert/strict";
import test from "node:test";
import { readBoundReportPhotos,listBoundReportPhotoChoices } from "@/lib/jobs-app/photo-drive";
const jobId="aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",compact=jobId.replace(/-/g,"");
const fileId="fixturephoto1001",folder="fixturefolder100",bookId="fixturebook100";
const jpeg=Buffer.from([0xff,0xd8,0x01,0x02,0xff,0xd9]);
type Overrides={wrongFolder?:boolean;duplicateFolder?:boolean;wrongBrand?:boolean;duplicatePhoto?:boolean;wrongLength?:boolean;foreignFile?:boolean;wrongMime?:boolean};
function provider(options:Overrides={}){
 const requests:{path:string;method:string;redirect?:RequestRedirect}[]=[];
 const photo={id:fileId,appProperties:{oroApp:"oro-photos",oroKind:"before-after"},mimeType:options.wrongMime?"application/pdf":"image/jpeg",size:String(options.wrongLength?jpeg.length-1:jpeg.length),parents:[options.wrongFolder?"foreignFolder100":folder],trashed:false};
 const manifest={version:1,business:options.wrongBrand?"emoro":"emporo",jobId:compact,title:"Fixture",issues:[{id:"issuefixture1",level:"Ground Floor",area:"Bathroom",note:"",angles:[{id:"anglefixture1",beforeId:fileId,afterId:options.duplicatePhoto?fileId:""}],collageId:""}]};
 const fetchImpl=async(url:string,init?:RequestInit)=>{
  requests.push({path:url,method:init?.method??"GET",redirect:init?.redirect});
  if(url==="https://oauth2.googleapis.com/token")return Response.json({access_token:"synthetic"});
  const u=new URL(url);const q=u.searchParams.get("q")??"";
  if(q.includes("oroJobId"))return Response.json({files:options.duplicateFolder?[{id:folder},{id:"otherfolder"}]:[{id:folder}]});
  if(q.includes("before-after.json"))return Response.json({files:[{id:bookId}]});
  if(q.includes("mimeType = 'image/jpeg'"))return Response.json({files:[photo,{...photo,id:"foreignfile100"}]});
  if(u.pathname.endsWith(bookId))return Response.json(manifest);
  if(u.pathname.endsWith(fileId)&&u.searchParams.has("fields"))return Response.json(photo);
  if(u.pathname.endsWith(fileId)&&u.searchParams.get("alt")==="media")return new Response(jpeg,{headers:{"content-type":"image/jpeg"}});
  throw Error("Unexpected provider call");
 };
 return {fetchImpl,requests};
}
test("report choices and bytes verify exact job folder, brand, and unambiguous book; no media for unrelated IDs",async(t)=>{
 const old=[process.env.GOOGLE_CLIENT_ID,process.env.GOOGLE_CLIENT_SECRET,process.env.GOOGLE_DRIVE_REFRESH_TOKEN];
 process.env.GOOGLE_CLIENT_ID="fixture";process.env.GOOGLE_CLIENT_SECRET="fixture";process.env.GOOGLE_DRIVE_REFRESH_TOKEN="fixture-token-only-no-live-access";
 try{
  const fixture=provider(),identity={business:"emporo" as const,jobId};
  assert.deepEqual(await listBoundReportPhotoChoices(identity,fixture.fetchImpl),[{fileId,label:"Ground Floor / Bathroom / before",level:"Ground Floor",area:"Bathroom"}]);
  const loaded=await readBoundReportPhotos({...identity,fileIds:[fileId]},fixture.fetchImpl);
  assert.ok(loaded&&loaded.length===1);assert.deepEqual(Buffer.from(loaded[0].bytes),jpeg);assert.equal(loaded[0].side,"before");
  assert.ok(fixture.requests.every(r=>r.redirect==="error"&&(r.path.includes("oauth2.googleapis.com/token")?r.method==="POST":r.method==="GET")));
  for(const options of [{wrongFolder:true},{duplicateFolder:true},{wrongBrand:true},{duplicatePhoto:true},{wrongLength:true},{wrongMime:true}]){
   const bad=provider(options);
   assert.equal(await readBoundReportPhotos({...identity,fileIds:[fileId]},bad.fetchImpl),null,JSON.stringify(options));
   if(options.wrongFolder||options.wrongBrand||options.duplicateFolder||options.duplicatePhoto||options.wrongMime)assert.ok(!bad.requests.some(r=>r.path.endsWith(fileId+"?alt=media")));
  }
  const foreign=provider();
  assert.equal(await readBoundReportPhotos({...identity,fileIds:["foreignfile100"]},foreign.fetchImpl),null);
  assert.ok(!foreign.requests.some(r=>r.path.includes("/foreignfile100")));
  assert.equal(await readBoundReportPhotos({...identity,fileIds:[fileId,fileId]},fixture.fetchImpl),null);
  assert.deepEqual(await readBoundReportPhotos({...identity,fileIds:[]},fixture.fetchImpl),[]);
 }finally{
  const keys=["GOOGLE_CLIENT_ID","GOOGLE_CLIENT_SECRET","GOOGLE_DRIVE_REFRESH_TOKEN"];
  for(let i=0;i<keys.length;i++)if(old[i]===undefined)delete process.env[keys[i]];else process.env[keys[i]]=old[i];
 }
});
