import { Suspense } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Authed } from "@/app/jobs/authed";
import { ServiceLibraryScreen } from "@/components/jobs/service-library-screen";
import { catalogueDocumentsLiveOn,cataloguePreviewOn } from "@/lib/platform/service-catalogue/live-admission";
import { serviceLibraryCandidateEnabled } from "@/lib/platform/service-catalogue/library-runtime";
export const metadata:Metadata={title:"Service & Price Library"};
export default function Page(){
 if(!serviceLibraryCandidateEnabled()&&!catalogueDocumentsLiveOn()&&!cataloguePreviewOn())notFound();
 return <Suspense fallback={<p className="px-6 py-16">Opening service library</p>}><Authed><ServiceLibraryScreen/></Authed></Suspense>;
}
