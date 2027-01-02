import {manualProviderRuntime} from '@/lib/platform/integrations/manual-provider-runtime';
export async function POST(request:Request){return manualProviderRuntime()(request);}
