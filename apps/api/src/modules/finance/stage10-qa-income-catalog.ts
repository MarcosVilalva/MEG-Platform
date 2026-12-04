import {canonicalIncomePaymentMethod,REQUIRED_INCOME_PAYMENT_METHODS,type Prisma} from '@meg/database';
/** Catalog readiness, not a catalog writer. Ambiguous active names fail closed. */
export async function stage10QaIncomeCatalog(db:Pick<Prisma.TransactionClient,'paymentMethod'>,ownerId:string){
 const rows=await db.paymentMethod.findMany({where:{userId:ownerId,isActive:true},select:{id:true,name:true,type:true}});
 const groups=REQUIRED_INCOME_PAYMENT_METHODS.map(name=>rows.filter(row=>canonicalIncomePaymentMethod(row.name)===name));
 const ready=groups.every(group=>group.length===1&&
  !['credit','benefit','bill','debit'].includes(String(group[0].type??'').trim().toLowerCase()));
 return {ready,ids:ready?groups.map(group=>group[0].id):[] as string[]};
}
