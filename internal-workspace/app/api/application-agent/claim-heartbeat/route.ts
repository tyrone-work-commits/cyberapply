import {claimHeartbeat} from '@/lib/application-agent-server';
export const dynamic='force-dynamic';
export async function POST(request:Request){return claimHeartbeat(request);}
