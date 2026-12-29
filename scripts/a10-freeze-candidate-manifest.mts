/** Generates a draft pinned mapping, never changes Drive or production configuration.
 * Run only with a currently authorized Google read-only token in the environment.
 * No credentials, token path, document content or bank details are printed.
 */
import {readFileSync} from "node:fs";
import {freezeA10CandidateManifest} from "@/lib/platform/invoices/a10-production-template";
const arg=(key:string)=>{const i=process.argv.indexOf(key);return i<0?"":process.argv[i+1]??"";};
if (!process.argv.includes("--verify")) {
  console.log(JSON.stringify({ok:true,skipped:true,reason:"default_off"}));
  process.exit(0);
}
const skeletonFile=arg("--skeleton");
const expectedSha256=arg("--expected-sha256");
const token=process.env.A10_READ_ONLY_GOOGLE_ACCESS_TOKEN??"";
if (!skeletonFile || !expectedSha256 || !token.trim()) {
  console.error(JSON.stringify({ok:false,reason:"approved_skeleton_and_read_only_access_required"}));
  process.exit(2);
}
try {
  const frozen=await freezeA10CandidateManifest({rawSkeleton:readFileSync(skeletonFile,"utf8"),expectedSha256,token,fetchImpl:fetch,env:process.env});
  console.log(JSON.stringify({ok:true,note:"DRAFT MAPPING ONLY; activation is not authorized",...frozen}));
} catch {
  console.error(JSON.stringify({ok:false,reason:"candidate_verification_failed"}));
  process.exit(1);
}
