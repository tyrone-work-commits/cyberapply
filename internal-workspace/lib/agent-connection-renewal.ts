import {DomainError,type State} from './cyber-domain';

/** Owner-authorized renewal retains the current credential and every claim/page. */
export function renewAgentConnection(state:State,at=new Date().toISOString()){
 const config=state.newApplicationAgent,now=Date.parse(at);
 if(!config?.enabled||!/^[a-f0-9]{64}$/.test(config.tokenHash)||!Number.isFinite(Date.parse(config.expiresAt))||!Number.isFinite(now))throw new DomainError('There is no enabled connection to renew. Create a connection when no application is in progress.',409);
 // Never issue a second credential or restore one that was disconnected/revoked.
 config.expiresAt=new Date(Math.max(Date.parse(config.expiresAt),now+30*86400_000)).toISOString();
 return config;
}
