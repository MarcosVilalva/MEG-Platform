import {authenticatedRequest} from '../../app/auth-client';
import {periodBounds,type LaunchPeriod} from './period-scope';
import {validateCardHistory} from './qa-card-history-contract';
/** Only called from the opt-in QA operational read; no fallback to legacy or partial rows. */
export async function readQaCardHistory(userId:string,workspaceId:string,period:LaunchPeriod,signal:AbortSignal){
 const bounds=periodBounds(period);
 const query=new URLSearchParams({workspaceId,...(bounds??{})});
 const response=await authenticatedRequest<unknown>('/cards/stage10-qa-installment-history?'+query,
  {cache:'no-store',signal},{expectedUserId:userId,retryUnauthorized:false});
 return validateCardHistory(response,workspaceId,bounds);
}
