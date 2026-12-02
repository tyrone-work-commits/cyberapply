/** Agent tokens are valid until explicitly disconnected or replaced.
 * Legacy expiry timestamps remain historical metadata; browser/claim leases
 * and employer verification retain their separate lifetimes. */
export function agentConnectionActive(config:{enabled:boolean}|undefined){return config?.enabled===true;}

/** A reporting gap caused by the retired token deadline is not browser loss. */
export function legacyTokenReportingGap(config:{expiresAt?:string|null},seenAt:number,now=Date.now()){
 const previous=Date.parse(config.expiresAt||'');
 return Number.isFinite(previous)&&previous<=now&&seenAt<=previous;
}
