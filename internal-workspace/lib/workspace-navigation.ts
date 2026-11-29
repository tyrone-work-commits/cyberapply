import {cvReviewDestination} from './cv-review-navigation';

export type WorkspaceTab='help'|'companies'|'search'|'explore'|'saved'|'applications'|'workspace'|'activity';
const tabs:WorkspaceTab[]=['help','companies','search','explore','saved','applications','workspace','activity'];

/** Old bookmarks resolve only to current screens, without restoring retired tools. */
export function workspaceDestination(params:URLSearchParams):{tab:WorkspaceTab;href:string;account?:boolean}{
 const view=params.get('view')||'explore';
 if(view==='answers')return {tab:'explore',href:'/account?tab=answers',account:true};
 if(['interview','learn','notifications'].includes(view.split(':')[0]))return {tab:'help',href:'/account',account:true};
 const cv=cvReviewDestination(params);
 if(cv)return {tab:'workspace',href:cv.href};
 const tab:WorkspaceTab=['tracker','actions'].includes(view)?'applications':view.startsWith('company:')?'companies':tabs.includes(view as WorkspaceTab)?view as WorkspaceTab:'explore';
 // Keep only the current job/detail context. Retired creation parameters are dropped.
 const next=new URLSearchParams({view:view.startsWith('company:')?view:tab});
 if(tab==='search'&&params.get('job')){next.set('job',params.get('job')!);if(params.get('external')==='1')next.set('external','1');}
 return {tab,href:'/workspace?'+next};
}
