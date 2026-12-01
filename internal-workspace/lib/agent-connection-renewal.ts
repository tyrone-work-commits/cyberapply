import {DomainError,type State} from './cyber-domain';
export type ConnectionRenewal={id:string;state:'pausing'|'resuming'|'complete'|'blocked';at:string;deadline:string;renewedAt?:string;message:string;targets:{requestId:string;claimId:string;pausedAt?:string;resumedAt?:string;endedAt?:string}[]};
export function renewalActive(r:ConnectionRenewal|undefined,now=Date.now()){return !!r&&['pausing','resuming'].includes(r.state)&&Date.parse(r.deadline)>now;}
export function renewalView(r:ConnectionRenewal|undefined,now=Date.now()){
 if(!r)return null;
 return {...r,...(['pausing','resuming'].includes(r.state)&&Date.parse(r.deadline)<=now?{state:'blocked' as const,message:r.renewedAt?'The connection was renewed, but not every agent confirmed resuming. Keep the original browsers open and check their connection; no application was restarted.':'Not every running agent confirmed a safe pause in time. The token was not renewed and no application was restarted.'}:{}),paused:r.targets.filter(t=>t.pausedAt&&!t.endedAt).length,resumed:r.targets.filter(t=>t.resumedAt&&!t.endedAt).length,total:r.targets.filter(t=>!t.endedAt).length,ended:r.targets.filter(t=>t.endedAt).length};
}
export function beginConnectionRenewal(state:State,id:string,at=new Date().toISOString()){
 const config=state.newApplicationAgent;
 assertRenewable(state,at);
 if(config!.renewal?.id===id||renewalActive(config!.renewal,Date.parse(at)))return config!.renewal!;
 const active=(state.applications||[]).filter(a=>a.agentVersion===2&&a.status==='processing');
 if(active.length>10||active.some(a=>!a.claim||a.claim.renewalPauseVersion!==1))throw new DomainError('An in-progress application uses an older runner that cannot acknowledge a safe pause. Its browser has been kept intact and the token was not changed. Finish or cancel that original session before renewing; new runs use the updated pause protocol.',409);
 const r:ConnectionRenewal={id,state:'pausing',at,deadline:new Date(Date.parse(at)+120000).toISOString(),message:'Pausing in-progress agents between form actions. Existing browsers stay open; no application will be restarted.',targets:active.map(a=>({requestId:a.id,claimId:a.claim!.id}))};
 config!.renewal=r;
 if(!r.targets.length){renewAgentConnection(state,at);r.state='complete';r.renewedAt=at;r.message='Connection renewed. There were no in-progress agents to pause. The same token is retained.';}
 return r;
}
export function advanceConnectionRenewal(state:State,at=new Date().toISOString()){
 const r=state.newApplicationAgent?.renewal;if(!r||!['pausing','resuming'].includes(r.state))return;
 if(r.state==='pausing'&&Date.parse(r.deadline)<=Date.parse(at)){r.state='blocked';r.message='Not every running agent confirmed a safe pause in time. The token was not renewed and no application was restarted.';return;}
 for(const target of r.targets){const item=state.applications?.find(a=>a.id===target.requestId);
  if(!item||item.status!=='processing'||item.claim?.id!==target.claimId){target.endedAt||=at;}
 }
 if(r.state==='pausing'&&r.targets.every(t=>t.pausedAt||t.endedAt)){renewAgentConnection(state,at);r.state='resuming';r.renewedAt=at;r.deadline=new Date(Date.parse(at)+120000).toISOString();r.message='All running agents paused. The same token is renewed; agents are resuming their existing forms.';}
 if(r.state==='resuming'&&r.targets.every(t=>t.resumedAt||t.endedAt)){r.state='complete';r.message='Connection renewed and every paused agent released to continue its same form. No application was restarted.';}
}
export function acknowledgeConnectionRenewal(state:State,input:{requestId:string;claimId:string;event:'poll'|'paused'|'resumed';operationId?:string},at=new Date().toISOString()){
 const config=state.newApplicationAgent,item=state.applications?.find(a=>a.id===input.requestId);
 if(!config?.enabled||!item||item.status!=='processing'||item.claim?.id!==input.claimId||item.claim.renewalPauseVersion!==1)throw new DomainError('The original pause-capable claim is unavailable. No application was restarted.',409);
 advanceConnectionRenewal(state,at);const r=config.renewal,target=r?.targets.find(t=>t.requestId===item.id&&t.claimId===input.claimId);
 if(r&&target&&input.operationId===r.id){if(input.event==='paused'&&r.state==='pausing')target.pausedAt||=at;if(input.event==='resumed'&&r.state==='resuming'&&target.pausedAt)target.resumedAt||=at;advanceConnectionRenewal(state,at);}
 if(r?.state==='pausing'&&target)return {command:'pause' as const,operationId:r.id};
 if(Date.parse(config.expiresAt)<=Date.parse(at))return {command:'hold' as const};
 return {command:'resume' as const,...(r?.state==='resuming'&&target&&!target.resumedAt?{operationId:r.id}:{})};
}
function assertRenewable(state:State,at:string){
 const config=state.newApplicationAgent;
 if(!config?.enabled||!/^[a-f0-9]{64}$/.test(config.tokenHash)||!Number.isFinite(Date.parse(config.expiresAt))||!Number.isFinite(Date.parse(at)))throw new DomainError('There is no enabled connection to renew. Create a connection when no application is in progress.',409);
}

/** Owner-authorized renewal retains the current credential and every claim/page. */
export function renewAgentConnection(state:State,at=new Date().toISOString()){
 assertRenewable(state,at);const config=state.newApplicationAgent!,now=Date.parse(at);
 // Never issue a second credential or restore one that was disconnected/revoked.
 config.expiresAt=new Date(Math.max(Date.parse(config.expiresAt),now+30*86400_000)).toISOString();
 return config;
}
