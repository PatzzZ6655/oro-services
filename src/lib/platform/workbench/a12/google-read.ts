/** Dedicated read-only credentials; never reuse invoice send or SMTP credentials. */
export type A12Env=Record<string,string|undefined>;
export const GMAIL_READ_SCOPE="https://www.googleapis.com/auth/gmail.readonly";
export const CALENDAR_READ_SCOPE="https://www.googleapis.com/auth/calendar.readonly";
export class ReadError extends Error {readonly status:number;constructor(status:number,message:string){super(message);this.status=status}}
export function googleReadConfigured(kind:"gmail"|"calendar",env:A12Env){
 return !!env.WORKBENCH_GOOGLE_CLIENT_ID?.trim()&&!!env.WORKBENCH_GOOGLE_CLIENT_SECRET?.trim()&&!!env[kind==="gmail"?"WORKBENCH_GMAIL_REFRESH_TOKEN":"WORKBENCH_CALENDAR_REFRESH_TOKEN"]?.trim();
}
export async function getReadToken(kind:"gmail"|"calendar",env:A12Env,fetchImpl:typeof fetch):Promise<string>{
 if(!googleReadConfigured(kind,env))throw new ReadError(503,"Dedicated read-only credentials not configured.");
 const response=await fetchImpl("https://oauth2.googleapis.com/token",{method:"POST",headers:{"content-type":"application/x-www-form-urlencoded"},body:new URLSearchParams({client_id:env.WORKBENCH_GOOGLE_CLIENT_ID!,client_secret:env.WORKBENCH_GOOGLE_CLIENT_SECRET!,refresh_token:env[kind==="gmail"?"WORKBENCH_GMAIL_REFRESH_TOKEN":"WORKBENCH_CALENDAR_REFRESH_TOKEN"]!,grant_type:"refresh_token"}),cache:"no-store",redirect:"error",signal:AbortSignal.timeout(10000)});
 if(!response.ok)throw new ReadError(response.status,"Read-only authorization refresh failed.");
 const row=await response.json() as {access_token?:unknown;scope?:unknown};
 const required=kind==="gmail"?GMAIL_READ_SCOPE:CALENDAR_READ_SCOPE;
 if(typeof row.access_token!=="string"||!row.access_token)throw new ReadError(403,"Dedicated read token unavailable.");
 let scope=row.scope;
 if(typeof scope!=="string"){
   const info=new URL("https://oauth2.googleapis.com/tokeninfo");info.searchParams.set("access_token",row.access_token);
   const checked=await fetchImpl(info,{method:"GET",cache:"no-store",redirect:"error",signal:AbortSignal.timeout(10000)});
   if(!checked.ok)throw new ReadError(403,"Dedicated scope verification failed.");
   scope=(await checked.json() as {scope?:unknown}).scope;
 }
 if(typeof scope!=="string"||scope.trim()!==required)throw new ReadError(403,"Exact dedicated read-only scope could not be verified.");
 return row.access_token;
}
export async function googleGet(url:URL,token:string,fetchImpl:typeof fetch):Promise<Record<string,unknown>>{
 if(url.protocol!=="https:"||!["gmail.googleapis.com","www.googleapis.com"].includes(url.hostname))throw new ReadError(400,"Read endpoint rejected.");
 const response=await fetchImpl(url,{method:"GET",headers:{Authorization:"Bearer "+token,Accept:"application/json"},cache:"no-store",redirect:"error",signal:AbortSignal.timeout(10000)});
 if(!response.ok)throw new ReadError(response.status,"Google source read failed ("+response.status+").");
 const row=await response.json();if(!row||typeof row!=="object"||Array.isArray(row))throw new ReadError(502,"Invalid Google source response.");
 return row as Record<string,unknown>;
}
export function pageToken(row:Record<string,unknown>):string{
 if(row.nextPageToken===undefined)return "";
 if(typeof row.nextPageToken!=="string"||!row.nextPageToken||row.nextPageToken.length>4096)throw new ReadError(502,"Invalid Google page token.");
 return row.nextPageToken;
}
