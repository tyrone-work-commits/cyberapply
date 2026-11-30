import {requireChatGPTUser} from '../chatgpt-auth';
import AgentWatch from './watch-view';

export const dynamic='force-dynamic';
export default async function WatchPage({searchParams}:{searchParams:Promise<{request?:string;mode?:string}>}){
 const {request='',mode}=await searchParams;
 const recording=mode==='recording';
 await requireChatGPTUser('/application-watch?request='+encodeURIComponent(request)+(recording?'&mode=recording':''));
 return recording?<main className="agent-watch-page"><h1>Saved recordings are disabled</h1><p>Application videos are no longer saved.</p><a href="/workspace?view=applications">Back to Applications</a></main>:<AgentWatch requestId={request}/>;
}
