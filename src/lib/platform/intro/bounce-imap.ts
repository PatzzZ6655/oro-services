import tls from "node:tls";

import { gmailCredentials } from "@/lib/gmail";

function imapDate(daysAgo: number, now = new Date()): string {
  const date = new Date(now.getTime() - daysAgo * 24 * 60 * 60 * 1000);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${String(date.getUTCDate()).padStart(2, "0")}-${months[date.getUTCMonth()]}-${date.getUTCFullYear()}`;
}

export type BounceMailRead={ok:true;messages:string[]}|{ok:false;reason:"unconfigured"|"connection"|"login"|"mailbox"|"search"|"scan_cap"|"fetch"};
function readUntil(socket: tls.TLSSocket, done: (chunk: string) => boolean, timeoutMs = 20_000): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks:Buffer[]=[];
    let size=0;
    const timer=setTimeout(()=>{cleanup();reject(new Error("imap timeout"))},timeoutMs);
    const onData=(chunk:Buffer)=>{
      size+=chunk.length;
      // Bound each response, including untrusted MIME messages.
      if(size>16*1024*1024){cleanup();reject(new Error("imap response too large"));return}
      chunks.push(chunk);
      const buffer=Buffer.concat(chunks,size);
      // latin1 maps byte offsets one-to-one, including IMAP literal lengths.
      if(done(buffer.toString("latin1"))){cleanup();resolve(buffer)}
    };
    const onError=(error:Error)=>{cleanup();reject(error)};
    const onClose=()=>{cleanup();reject(new Error("imap connection closed"))};
    const cleanup=()=>{clearTimeout(timer);socket.off("data",onData);socket.off("error",onError);socket.off("close",onClose)};
    socket.on("data",onData);socket.on("error",onError);socket.on("close",onClose);
  });
}
function taggedStatus(reply:string,tag:string):"OK"|"NO"|"BAD"|null{
 const match=reply.match(new RegExp("(?:^|\\r?\\n)"+tag+" (OK|NO|BAD)(?: [^\\r\\n]*)?\\r?\\n$","i"));
 return match?match[1].toUpperCase() as "OK"|"NO"|"BAD":null;
}
async function command(socket:tls.TLSSocket,tag:string,line:string):Promise<Buffer>{
 const reading=readUntil(socket,chunk=>taggedStatus(chunk,tag)!==null);
 socket.write(`${tag} ${line}\r\n`);
 return reading;
}
/** Only a valid, completed SEARCH may prove an empty mailbox. */
export function parseBounceSearch(reply:string,cap=40):{ok:true;ids:string[]}|{ok:false;reason:"search"|"scan_cap"}{
 if(taggedStatus(reply,"A3")!=="OK")return {ok:false,reason:"search"};
 const lines=reply.split(/\r?\n/).filter(item=>/^\* SEARCH(?: |$)/i.test(item));
 if(lines.length!==1)return {ok:false,reason:"search"};
 const body=lines[0].replace(/^\* SEARCH/i,"").trim();
 const ids=body?body.split(/\s+/):[];
 if(ids.some(i=>!/^\d+$/.test(i))||new Set(ids).size!==ids.length)return {ok:false,reason:"search"};
 if(ids.length>cap)return {ok:false,reason:"scan_cap"};
 return {ok:true,ids};
}
export function parseBounceFetch(reply:Buffer,expectedIds:readonly string[]):BounceMailRead{
 const text=reply.toString("latin1");
 if(taggedStatus(text,"A4")!=="OK")return {ok:false,reason:"fetch"};
 const messages:Map<string,string>=new Map();
 const pattern=/(?:^|\r\n)\* \d+ FETCH \(([^{}\r\n]*?)BODY\[\] \{(\d+)\}\r\n/gi;
 let match:RegExpExecArray|null;
 while((match=pattern.exec(text))){
   const bytes=Number(match[2]),start=match.index+match[0].length,end=start+bytes;
   if(!Number.isSafeInteger(bytes)||bytes<1||end>reply.length)return {ok:false,reason:"fetch"};
   const suffix=text.slice(end).match(/^(?:\r\n)?([^(){}\r\n]*)\)\r\n/);
   if(!suffix)return {ok:false,reason:"fetch"};
   const uidMatches=[...(match[1]+" "+suffix[1]).matchAll(/(?:^|\s)UID (\d+)(?=\s|$)/gi)];
   const uid=uidMatches[0]?.[1]??"";
   if(uidMatches.length!==1||!expectedIds.includes(uid)||messages.has(uid))return {ok:false,reason:"fetch"};
   messages.set(uid,reply.subarray(start,end).toString("utf8"));
   pattern.lastIndex=end+suffix[0].length-2;
 }
 return messages.size===expectedIds.length&&expectedIds.every(uid=>messages.has(uid))?{ok:true,messages:expectedIds.map(uid=>messages.get(uid)!)}:{ok:false,reason:"fetch"};
}
/** Recent Gmail bounce messages. A failed or capped read is never an empty scan. */
export async function fetchRecentBounceMail(days=7):Promise<BounceMailRead>{
 const auth=gmailCredentials();
 if(!auth)return {ok:false,reason:"unconfigured"};
 const socket=tls.connect({host:"imap.gmail.com",port:993,servername:"imap.gmail.com"});
 try{
   const greeting=readUntil(socket,chunk=>chunk.includes("* OK"));
   const connected=new Promise<void>((resolve,reject)=>{
     const timeout=setTimeout(()=>{cleanup();reject(Error("imap connect timeout"))},15000);
     const ok=()=>{cleanup();resolve()};
     const bad=(e:Error)=>{cleanup();reject(e)};
     const cleanup=()=>{clearTimeout(timeout);socket.off("secureConnect",ok);socket.off("error",bad)};
     socket.once("secureConnect",ok);socket.once("error",bad);
   });
   await Promise.all([connected,greeting]);
   if(taggedStatus((await command(socket,"A1",`LOGIN ${JSON.stringify(auth.user)} ${JSON.stringify(auth.pass)}`)).toString("latin1"),"A1")!=="OK")return {ok:false,reason:"login"};
   // EXAMINE preserves unread status and opens the mailbox read-only.
   if(taggedStatus((await command(socket,"A2","EXAMINE INBOX")).toString("latin1"),"A2")!=="OK")return {ok:false,reason:"mailbox"};
   const searched=parseBounceSearch((await command(socket,"A3",`UID SEARCH FROM "mailer-daemon" SINCE ${imapDate(days)}`)).toString("latin1"));
   if(!searched.ok)return searched;
   if(!searched.ids.length)return {ok:true,messages:[]};
   return parseBounceFetch(await command(socket,"A4",`UID FETCH ${searched.ids.join(",")} (UID BODY.PEEK[])`),searched.ids);
 }catch{return {ok:false,reason:"connection"}}
 finally{socket.destroy()}
}
