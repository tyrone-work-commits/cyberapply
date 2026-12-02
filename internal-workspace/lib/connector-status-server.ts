import {env} from 'cloudflare:workers';
import {connectorStatus} from './connector-status';
import type {PresenceRow} from './agent-presence';
import type {State} from './cyber-domain';
import type {Identity} from './cyber-store';

export async function ownedConnectorStatus(user:Identity,state:State){
 if(!state.newApplicationAgent?.enabled)return connectorStatus(state,null);
 try{
  if(!env.DB)return connectorStatus(state,null,Date.now(),false);
  const row=await env.DB.prepare('SELECT token_hash,state,seen_at FROM cyber_agent_presence WHERE owner_id=?').bind(user.userId).first<PresenceRow>();
  return connectorStatus(state,row);
 }catch{return connectorStatus(state,null,Date.now(),false);}
}
