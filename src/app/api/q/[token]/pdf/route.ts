import {handlePublicFormalPdf} from "@/lib/platform/quotes/online/formal-pdf/handle";
export async function GET(request:Request,context:{params:Promise<{token:string}>}){
 const {token}=await context.params;return handlePublicFormalPdf(request,token);
}
