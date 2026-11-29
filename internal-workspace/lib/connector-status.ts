import {runnerPresence,type PresenceRow} from './agent-presence';
import type {State} from './cyber-domain';

/** Safe capability/presence metadata only: never return pairing hashes or applicant facts. */
export function connectorStatus(state:State,presence:PresenceRow|null,now=Date.now(),statusAvailable=true){
 const config=state.newApplicationAgent;
 const runnerConfigured=!!config?.enabled&&Date.parse(config.expiresAt)>now;
 const {runnerState,runnerLastSeenAt}=runnerPresence(config,presence,now);
 const runnerOnline=statusAvailable&&runnerConfigured&&['checking','running','working','needs_review'].includes(runnerState);
 return {
  submissionConnected:runnerOnline,
  connections:{
   jobDiscovery:{greenhouse:'available',lever:'available',workable:'available',ashby:'available',smartrecruiters:'available',recruitee:'available',method:'public_employer_boards',refresh:'on_request'},
   applicationSubmission:'paired_browser_runner',runnerConfigured,runnerOnline,runnerState:statusAvailable?runnerState:'unavailable',runnerLastSeenAt,statusAvailable,
   automaticFormFilling:runnerOnline,
   protectedFinalSubmit:'manual',humanAndPrivateVerification:'manual',appliedRequires:'employer_confirmation',
   message:'Apply creates a request for the separate paired Windows browser runner. A valid setup and a recent heartbeat are different. Supported forms can be filled automatically; Greenhouse/reCAPTCHA final Submit and human/private verification require the applicant. A request, click or connection is not proof of delivery. Applied requires recorded employer confirmation.',
  },
 };
}
