import { Suspense } from "react";
import type { Metadata } from "next";
import { Authed } from "@/app/jobs/authed";
import { FieldReportDraftScreen } from "@/components/jobs/field-report-draft-screen";
import { isBusiness } from "@/lib/jobs-app/types";
import { PlumbingReportBuilder } from "@/components/jobs/plumbing-report-builder";

export const metadata: Metadata = { title: "Report Builder" };

export default function Page({searchParams}:{searchParams:Promise<{business?:string;jobId?:string}>}) {
  return (
    <Suspense fallback={<p className="px-6 py-16 text-base">Loading plumbing report builder</p>}>
      <Authed>
        <ReportEntry searchParams={searchParams}/>
      </Authed>
    </Suspense>
  );
}

async function ReportEntry({searchParams}:{searchParams:Promise<{business?:string;jobId?:string}>}){
 const params=await searchParams;
 if(typeof params.jobId==="string"&&isBusiness(params.business))return <FieldReportDraftScreen business={params.business} jobId={params.jobId}/>;
 return <PlumbingReportBuilder/>;
}
