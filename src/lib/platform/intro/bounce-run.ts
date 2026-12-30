import {createHash} from "node:crypto";
import {n2PreviewQuery} from "@/lib/platform/cutover/n2-preview-query";
import {openN2AutomationGuard,reportN2AutomationHolds} from "@/lib/platform/cutover/n2-automation";
import { postTelegram, withJobsThread } from "@/lib/job-status/chase";
import { loadJob } from "@/lib/jobs-app/job-record";
import type { Query } from "@/lib/jobs/queries";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { productionBranchId, testBranchId } from "@/lib/platform/automations/types";
import { muteEmailKey, muteJobKey } from "@/lib/platform/contacts/mute";
import { bounceAlertText, bounceSmsKeyboard, parsePermanentBounce } from "@/lib/platform/intro/bounce";
import { fetchRecentBounceMail,type BounceMailRead } from "@/lib/platform/intro/bounce-imap";
import { markBounceAlerted, recordIntroBounce, type IntroBounce } from "@/lib/platform/intro/bounce-store";
import { isBusiness, type Business } from "@/lib/jobs-app/types";

export type BouncePoll = {
  dryRun: boolean;
  scanned: number;
  matched: number;
  unmatched:number;
  sourceComplete:true;
  alerted: number;
  alertFailed:number;
  held?:number;
  jobs: { jobId: string; recipient: string; statusCode: string }[];
};

type SentIntro = { job_id: string; business: string; to_address: string | null; message_id: string | null };

async function openPollQuery(): Promise<Query | null> {
  const opened = await openBillingQuery().catch(() => null);
  if (!opened) return null;
  if (opened.branch === productionBranchId || opened.branch.includes(productionBranchId)) return null;
  if (opened.branch !== testBranchId) return null;
  return opened.query;
}

/** A targeted read, never schema initialization. A supplied original ID
 * must match that message AND the recipient. Do not fall back to a different
 * message for the same address; without an ID only a unique match is safe.
 * A SELECT failure must not become "no bounces". */
async function verifiedSentIntro(query:Query,recipient:string,messageId:string):Promise<SentIntro|null>{
 const normalizedId=messageId.replace(/[<>]/g,"").trim().toLowerCase();
 const email=muteEmailKey(recipient);
 if(!email)return null;
 const rows=await n2PreviewQuery(query)<SentIntro>(
   `SELECT job_id,business,to_address,message_id FROM platform.intro_emails
    WHERE status='sent' AND ($1='' OR lower(btrim(replace(replace(coalesce(message_id,''),'<',''),'>','')))=$1)
    AND EXISTS(SELECT 1 FROM unnest(string_to_array(coalesce(to_address,''),',')) a(address) WHERE lower(btrim(a.address))=$2)
    ORDER BY sent_at DESC NULLS LAST LIMIT 2`,[normalizedId,email]);
 return rows.length===1&&isBusiness(rows[0]!.business)?rows[0]!:null;
}
async function alertBounce(bounce: IntroBounce, address: string): Promise<boolean> {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim() ?? "";
  const chatId = process.env.TELEGRAM_ALERT_CHAT_ID?.trim() ?? "";
  if (!token || !chatId) return false;
  const body = withJobsThread("sendMessage", {
    chat_id: chatId,
    text: bounceAlertText({ address, recipient: bounce.recipient, statusCode: bounce.statusCode }),
    parse_mode: "HTML",
    disable_web_page_preview: true,
    reply_markup: bounceSmsKeyboard({ jobId: bounce.jobId, business: bounce.business }),
  });
  return postTelegram(token, "sendMessage", body, fetch);
}

export async function applyBounceMail(input:{raw:string;query:Query;dryRun?:boolean}):Promise<IntroBounce|null>{
 const parsed=parsePermanentBounce(input.raw);
 if(!parsed)return null;
 const hit=await verifiedSentIntro(input.query,parsed.recipient,parsed.messageId);
 if(!hit)return null;
 const guard=await openN2AutomationGuard(input.dryRun?n2PreviewQuery(input.query):input.query);
 if(await guard?.(hit.job_id))return null;
 if(input.dryRun)return {jobId:muteJobKey(hit.job_id),business:hit.business,recipient:parsed.recipient,statusCode:parsed.statusCode,detail:parsed.detail,bouncedAt:"",alertedAt:""};
 return recordIntroBounce({jobId:hit.job_id,business:hit.business,recipient:parsed.recipient,statusCode:parsed.statusCode,detail:parsed.detail,query:input.query});
}

export async function pollIntroBounces(input:{
 dryRun?:boolean;query?:Query;mail?:string[];
 /** Injected sources for offline tests, never read from request input. */
 fetchMail?:()=>Promise<BounceMailRead>;
 fixtureHoldCapture?:boolean;
}={}):Promise<{ok:true;poll:BouncePoll}|{ok:false;message:string}>{
 const base=input.query??await openPollQuery();
 if(!base)return {ok:false,message:"Refusing to write this database. Nothing was marked."};
 const query=input.dryRun?n2PreviewQuery(base):base;
 let source:BounceMailRead;
 try{source=input.mail?{ok:true,messages:input.mail}:await(input.fetchMail??fetchRecentBounceMail)()}
 catch{return {ok:false,message:"Bounce mailbox could not be read; no scan was completed."}}
 if(!source.ok)return {ok:false,message:`Bounce mailbox scan incomplete (${source.reason}); no messages were processed.`};
 const mail=source.messages;
 let held=0;
 const poll:BouncePoll={dryRun:input.dryRun===true,scanned:mail.length,matched:0,unmatched:0,sourceComplete:true,alerted:0,alertFailed:0,jobs:[]};
 try{
  const authorityGuard=await openN2AutomationGuard(query,process.env,input.fixtureHoldCapture===true,true);
  for(const raw of mail){
    const parsed=parsePermanentBounce(raw);
    if(!parsed)continue;
    const hit=await verifiedSentIntro(query,parsed.recipient,parsed.messageId);
    if(!hit){poll.unmatched++;continue}
    if(authorityGuard){
      const identity=parsed.messageId?JSON.stringify([parsed.messageId,parsed.recipient,parsed.statusCode]):raw.replace(/\r\n/g,"\n");
      const eventIdentity=createHash("sha256").update(identity).digest("hex");
      if(await authorityGuard(hit.job_id,{flow:"intro-bounce",eventIdentity,dryRun:input.dryRun===true})){held++;continue}
    }
    if(input.dryRun){
      poll.matched++;poll.jobs.push({jobId:muteJobKey(hit.job_id),recipient:parsed.recipient,statusCode:parsed.statusCode});continue;
    }
    const bounce=await recordIntroBounce({jobId:hit.job_id,business:hit.business,recipient:parsed.recipient,statusCode:parsed.statusCode,detail:parsed.detail,query});
    if(!bounce)throw Error("Bounce record not confirmed");
    poll.matched++;poll.jobs.push({jobId:bounce.jobId,recipient:bounce.recipient,statusCode:bounce.statusCode});
    const stored=bounce;
    if(stored.alertedAt)continue;
    const business=isBusiness(stored.business)?stored.business:"emoro";
    const loaded=await loadJob(business,stored.jobId).catch(()=>null);
    const address=loaded&&loaded.ok?loaded.job.address:"";
    if(await alertBounce(stored,address).catch(()=>false)){await markBounceAlerted(stored.jobId,query);poll.alerted++}else poll.alertFailed++;
  }
 }catch{return {ok:false,message:input.dryRun?"Bounce preview could not verify the source; no records were changed.":"Bounce processing did not finish; earlier verified records may have been processed. Review before retrying."}}
 return {ok:true,poll:{...poll,...reportN2AutomationHolds("intro-bounce",held)}};
}
