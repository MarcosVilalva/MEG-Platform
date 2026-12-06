import {Prisma} from '@meg/database';

export async function cardCreateAuditMatches(
  tx:Prisma.TransactionClient,actorId:string,workspaceId:string,operationId:string,purchaseId:string,
) {
  const audits=await tx.auditLog.findMany({
    where:{userId:actorId,entity:'CardPurchase',entityId:purchaseId,action:'CARD_PURCHASE_CREATED'},
    select:{metadata:true},
  });
  return audits.some(row=>{
    try{
      const context=JSON.parse(row.metadata??'').context;
      return context?.operationId===operationId&&context?.workspaceId===workspaceId;
    }catch{return false;}
  });
}
