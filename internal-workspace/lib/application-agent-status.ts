import {PRESENCE_MAX_AGE} from './agent-presence';

export type ApplicationRunnerStatus={enabled:boolean;runnerState?:string;runnerLastSeenAt?:string};
export type AgentIndicator={tone:'checking'|'online'|'working'|'attention';label:string;description:string};

/** Connection health is separate from employer delivery and a request's saved progress. */
export function applicationAgentIndicator(runner:ApplicationRunnerStatus|null,applicationStatus:string,now=Date.now(),unavailable=false):AgentIndicator{
 if(unavailable)return {tone:'checking',label:'Checking agent connection',description:'Please wait while the connection check retries automatically. Your application status is unchanged.'};
 if(!runner)return {tone:'checking',label:'Checking agent',description:'Checking the background runner’s latest connection.'};
 const age=now-Date.parse(runner.runnerLastSeenAt||'');
 const fresh=Number.isFinite(age)&&age>=0&&age<=PRESENCE_MAX_AGE;
 const online=runner.enabled&&fresh&&['checking','running','working','needs_review'].includes(runner.runnerState||'');
 if(!runner.enabled)return {tone:'attention',label:'Agent setup needed',description:'The agent is not enabled. Complete its initial setup in Settings before it can connect automatically.'};
 if(runner.runnerState==='reconnect_required')return {tone:'attention',label:'Agent connection needs attention',description:'The runner reports a connection problem. Tokens do not expire automatically; check its saved setup and whether this connection was disconnected or replaced.'};
 if(runner.runnerState==='stopped')return {tone:'attention',label:'Agent stopped',description:'The background runner is stopped. It normally starts at Windows sign-in when installed. Check its setup in Settings if it remains stopped.'};
 if(!online)return {tone:'checking',label:'Agent reconnecting',description:'Please wait while the background agent reconnects automatically. Keep the agent’s computer awake and online. Your applications stay available.'};
 if(runner.runnerState==='needs_review')return {tone:'attention',label:'Agent needs attention',description:'The runner is connected but reports that it needs attention. Check the application’s next step.'};
 if(applicationStatus==='processing'&&runner.runnerState==='working')return {tone:'working',label:'Agent working',description:'The runner is online and this request is in progress. Human verification or final submission may still need you; this is not confirmation of delivery.'};
 return {tone:'online',label:'Agent online',description:applicationStatus==='queued'?'The runner is connected. This request is waiting to be picked up.':'The background runner is connected. See this card’s application status for progress or any action needed from you.'};
}
