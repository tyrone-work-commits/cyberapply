/** Internal workspace policy: live viewing only, no durable recordings. */
export const SAVED_RECORDINGS_ENABLED=false;
export const RECORDINGS_DISABLED_MESSAGE='Saved recordings are disabled. Live viewing does not save a recording.';
/** Drain small legacy JSON requests so an early refusal keeps the response socket usable. */
export async function discardRecordingBody(request:Request){
 const raw=request.headers.get('content-length'),length=Number(raw);
 if(raw!==null&&Number.isSafeInteger(length)&&length>=0&&length<=65000)await request.arrayBuffer();
 else await request.body?.cancel();
}
