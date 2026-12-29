import {requireJobsUser} from "@/lib/jobs-app/guard";
import {handleStaffFormalPairEmail} from "@/lib/platform/quotes/online/formal-pdf/handle";
export async function POST(request:Request){
 const denied=await requireJobsUser(request);if(denied)return denied;
 return handleStaffFormalPairEmail(request);
}
