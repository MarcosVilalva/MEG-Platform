/** Read-only proof of the exact committed edit. Never a writer or replay. */
export type EditReadbackKind='monetary'|'historical'|'income';
export type EditReadbackQuery={
 eventId:string;legacyTransactionId:string;requestHash:string;
 expectedRevision:number;expectedUpdatedAt:string;
};
type Receipt={workspaceId:string;operationId:string;requestHash:string;mutationType:string;revision:number;response:unknown;expiresAt:Date};
type Event={id:string;legacyTransactionId:string|null;workspaceId:string|null;userId:string|null;updatedAt:Date;archivedAt:Date|null;type:string};
type Audit={userId:string|null;entity:string;entityId:string;action:string;metadata:string|null};
export type EditReadbackResult=
 |{status:'found';kind:EditReadbackKind;operationId:string;eventId:string;legacyTransactionId:string;requestHash:string;revision:number;updatedAt:string}
 |{status:'pending';reason:'RECEIPT_NOT_FOUND_OR_EXPIRED'}
 |{status:'blocked';reason:'EDIT_PROOF_INCONSISTENT'};
function record(v:unknown):Record<string,unknown>{
 return v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{};
}
const contracts={
 monetary:{mutationType:'STAGE10_QA_MONETARY_EDIT',field:'contract',value:'meg-stage10-qa-expense-edit-v1'},
 income:{mutationType:'STAGE10_QA_INCOME_EDIT',field:'contract',value:'meg-stage10-qa-income-edit-v1'},
 historical:{mutationType:'STAGE10_HISTORICAL_TEXT_EDIT_TEST',field:'protocol',value:'stage10-historical-text-edit-v1'},
} as const;
export function verifyStage10EditReadback(input:{
 kind:EditReadbackKind;query:EditReadbackQuery;actorId:string;workspaceId:string;ownerId:string;
 operationId:string;receipt:Receipt|null;event:Event|null;audits:Audit[];now:Date;
}):EditReadbackResult{
 const {kind,query,actorId,workspaceId,ownerId,operationId,receipt,event,audits,now}=input;
 const blocked={status:'blocked',reason:'EDIT_PROOF_INCONSISTENT'} as const;
 if(!receipt||receipt.expiresAt<=now)return {status:'pending',reason:'RECEIPT_NOT_FOUND_OR_EXPIRED'};
 const contract=contracts[kind],response=record(receipt.response);
 if(!Number.isSafeInteger(query.expectedRevision)||query.expectedRevision<0||
  !Number.isSafeInteger(query.expectedRevision+1)||!Number.isFinite(Date.parse(query.expectedUpdatedAt))||
  !/^[a-f0-9]{64}$/.test(query.requestHash)||receipt.workspaceId!==workspaceId||
  receipt.operationId!==operationId||receipt.requestHash!==query.requestHash||
  receipt.mutationType!==contract.mutationType||receipt.revision!==query.expectedRevision+1||
  response.revision!==receipt.revision||response.id!==query.eventId||
  response.legacyTransactionId!==query.legacyTransactionId||typeof response.updatedAt!=='string'||
  !Number.isFinite(Date.parse(response.updatedAt))||!event||
  event.id!==query.eventId||event.legacyTransactionId!==query.legacyTransactionId||
  event.workspaceId!==workspaceId||event.userId!==ownerId||event.archivedAt!==null||
  event.type!==(kind==='income'?'income':'expense')||event.updatedAt.toISOString()!==response.updatedAt)return blocked;
 const proofs=audits.filter(row=>{
  if(row.userId!==actorId||row.entity!=='FinancialEvent'||row.entityId!==query.eventId||
   row.action!=='FINANCIAL_EVENT_UPDATED')return false;
  try{
   const m=record(JSON.parse(row.metadata??'')),c=record(m.context),before=record(m.before),after=record(m.after);
   return m.schemaVersion===1&&c[contract.field]===contract.value&&c.operationId===operationId&&
    c.workspaceId===workspaceId&&c.expectedRevision===query.expectedRevision&&
    c.resultingRevision===receipt.revision&&
    before.id===query.eventId&&before.workspaceId===workspaceId&&before.userId===ownerId&&
    before.legacyTransactionId===query.legacyTransactionId&&before.updatedAt===query.expectedUpdatedAt&&
    after.id===query.eventId&&after.workspaceId===workspaceId&&after.userId===ownerId&&
    after.legacyTransactionId===query.legacyTransactionId&&after.updatedAt===response.updatedAt;
  }catch{return false;}
 });
 if(proofs.length!==1)return blocked;
 return {status:'found',kind,operationId,eventId:query.eventId,legacyTransactionId:query.legacyTransactionId,
  requestHash:query.requestHash,revision:receipt.revision,updatedAt:response.updatedAt};
}
