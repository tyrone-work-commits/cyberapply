import {ownerPreparationRecovery} from '@/lib/preparation-recovery-server';
export const dynamic='force-dynamic';
export async function GET(request:Request){return ownerPreparationRecovery(request);}
export async function POST(request:Request){return ownerPreparationRecovery(request);}
