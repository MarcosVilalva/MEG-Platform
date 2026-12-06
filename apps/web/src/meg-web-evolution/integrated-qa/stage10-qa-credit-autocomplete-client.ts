import {authenticatedRequest} from '../../app/auth-client';
import {validateCreditSuggestions} from './stage10-qa-credit-autocomplete-contract';
export async function readQaCreditSuggestions(userId:string,workspaceId:string,query:string,signal:AbortSignal){
 const url=new URLSearchParams({workspaceId,query});
 const result=await authenticatedRequest<unknown>('/cards/stage10-qa-purchase-suggestions?'+url,
  {cache:'no-store',signal},{expectedUserId:userId,retryUnauthorized:false});
 return validateCreditSuggestions(result,workspaceId,query);
}
