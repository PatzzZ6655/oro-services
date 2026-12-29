import {requireJobsUser} from "@/lib/jobs-app/guard";
import {handleStaffFormalPdf} from "@/lib/platform/quotes/online/formal-pdf/handle";
export async function GET(request:Request){
 const denied=await requireJobsUser(request);if(denied)return denied;
 return handleStaffFormalPdf(request);
}
