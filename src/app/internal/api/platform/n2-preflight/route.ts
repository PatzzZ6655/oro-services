import { drawingsJson, requireDrawingUser } from "@/lib/draw/http";
import { staffRole } from "@/lib/auth/session";
import { runN2OwnerPreflight } from "@/lib/platform/cutover/n2-owner-preflight";

export const maxDuration = 30;

/** Explicit owner-only, metadata-only N2 runtime evidence. No writes. */
export async function GET(request:Request):Promise<Response>{
 const user=await requireDrawingUser(request);
 if(user instanceof Response)return user;
 if(staffRole(user.email)!=="owner")return drawingsJson({ok:false,wrote:false,reason:"owner_required"},403);
 const result=await runN2OwnerPreflight();
 return drawingsJson(result,result.ok?200:409);
}
