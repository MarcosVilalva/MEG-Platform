import {authenticatedRequest} from '../../app/auth-client';
import type {InstallmentSchedule} from '../stage10/ExpenseForm';

export type CreditScheduleQuery={cardId:string;purchaseDate:string;amountDecimal:string;installments:number};

export async function loadQaCreditSchedule(workspaceId:string,query:CreditScheduleQuery,signal:AbortSignal):Promise<InstallmentSchedule>{
 const params=new URLSearchParams({...query,installments:String(query.installments),workspaceId});
 const response=await authenticatedRequest<InstallmentSchedule & {workspaceId:string;canWrite:boolean}>(
  '/cards/stage10-qa-purchase-preview?'+params.toString(),{cache:'no-store',signal});
 if(!response||response.source!=='canonical'||response.canWrite!==false||response.workspaceId!==workspaceId||
  response.cardId!==query.cardId||response.purchaseDate!==query.purchaseDate||
  response.amountDecimal!==query.amountDecimal||response.installments!==query.installments||
  !Array.isArray(response.rows)||response.rows.length!==query.installments||
  response.rows.some((row,i)=>!row||row.sequence!==i+1||!/^\d{4}-\d{2}-\d{2}$/.test(row.dueDate)||
   !/^\d{4}-(0[1-9]|1[0-2])$/.test(row.competence)||row.competence!==row.dueDate.slice(0,7)||
   !row.statementMonth||!/^\d{4}-(0[1-9]|1[0-2])$/.test(row.statementMonth)||!/^\d+\.\d{2}$/.test(row.amountDecimal)))
  throw new Error('QA_CREDIT_PREVIEW_INCONSISTENT');
 return response;
}
