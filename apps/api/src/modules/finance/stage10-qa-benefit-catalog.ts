import type {Prisma} from '@meg/database';
import {isBenefitPaymentMethod} from './financial-policy';
/** Read-only readiness for the currently supported single benefit binding. */
export async function stage10QaBenefitCatalog(db:Pick<Prisma.TransactionClient,'account'|'paymentMethod'>,ownerId:string){
 const [accounts,methods]=await Promise.all([
  db.account.findMany({where:{userId:ownerId,isActive:true},select:{id:true,type:true}}),
  db.paymentMethod.findMany({where:{userId:ownerId,isActive:true},select:{id:true,name:true}}),
 ]);
 const eligible=accounts.filter(row=>String(row.type).trim().toUpperCase()==='BENEFIT');
 const verocard=methods.filter(row=>isBenefitPaymentMethod(row.name));
 if(eligible.length!==1||verocard.length!==1)return {ready:false as const};
 return {ready:true as const,accountId:eligible[0].id,paymentMethodId:verocard[0].id};
}
