import {manualProviderRuntime} from '@/lib/platform/integrations/manual-provider-runtime';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export async function POST(request:Request){return manualProviderRuntime()(request);}
