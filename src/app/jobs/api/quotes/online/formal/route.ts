import {requireJobsUser} from "@/lib/jobs-app/guard";
import {handlePrepareFormalPair} from "@/lib/platform/quotes/online/formal-pdf/handle";
export async function POST(request:Request){
 const denied=await requireJobsUser(request);if(denied)return denied;
 return handlePrepareFormalPair(request);
}
