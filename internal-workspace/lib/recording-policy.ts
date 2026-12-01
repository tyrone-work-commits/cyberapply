/** Recordings belong to their application and are deleted with it. */
export const SAVED_RECORDINGS_ENABLED=true;
export const RECORDINGS_DISABLED_MESSAGE='Recordings are unavailable for this application.';
/** Drain small legacy JSON requests so an early refusal keeps the response socket usable. */
export async function discardRecordingBody(request:Request){
 const raw=request.headers.get('content-length'),length=Number(raw);
 if(raw!==null&&Number.isSafeInteger(length)&&length>=0&&length<=65000)await request.arrayBuffer();
 else await request.body?.cancel();
}
