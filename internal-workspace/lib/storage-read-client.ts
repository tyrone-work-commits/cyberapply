/** Bounded reconnect for GETs only. A failed write is never replayed. */
export async function fetchWithStorageRecovery(url:string,options:RequestInit={},transport:typeof fetch=fetch):Promise<Response>{
 if((options.method||'GET').toUpperCase()!=='GET')return transport(url,options);
 for(let attempt=0;;attempt++){
  options.signal?.throwIfAborted();
  const response=await transport(url,options);
  if(attempt>=1||response.status!==503)return response;
  let body:{retryable?:boolean};try{body=await response.clone().json();}catch{return response;}
  if(body.retryable!==true)return response;
  options.signal?.throwIfAborted();
  await new Promise<void>((resolve,reject)=>{const abort=()=>{clearTimeout(timer);reject(options.signal?.reason);},timer=setTimeout(()=>{options.signal?.removeEventListener('abort',abort);resolve();},400*2**attempt+Math.floor(Math.random()*200));options.signal?.addEventListener('abort',abort,{once:true});});
 }
}
