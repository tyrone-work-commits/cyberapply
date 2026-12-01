import {workerPreparationRecovery} from '@/lib/preparation-recovery-server';
export const dynamic='force-dynamic';
export async function POST(request:Request){return workerPreparationRecovery(request);}
