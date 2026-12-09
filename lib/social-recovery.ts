import {FatalError} from './background-context';
export class SafeSocialRetry extends Error {}
export function socialRetryDelay(phase:string,error:unknown,attempt:number):number|null {
 if(attempt>=3||attempt<0)return null;
 if(error instanceof SafeSocialRetry)return [30,60,120][attempt];
 if((phase==='poll'||phase==='persist')&&error instanceof Error&&!(error instanceof FatalError)&&/timeout|network|connection|429|500|502|503|504|fetch failed/i.test(error.message))return [30,60,120][attempt];
 return null;
}
