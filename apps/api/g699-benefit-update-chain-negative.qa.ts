/** Negative gate: fail closed on a broken benefit audit chain while a separate
 * legitimate historical operation requires recovery. QA port 55522 only.
 */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync,writeFileSync,chmodSync} from 'node:fs';
import {prisma,Prisma} from '@meg/database';
import {recordFinancialAudit} from './src/modules/finance/audit';
import {consumedOperationDigest} from './src/modules/app-state/mutation-receipt';

const url=new URL(process.env.DATABASE_URL||'');
assert.equal(process.env.NODE_ENV,'test');
assert.equal(process.env.MEG_STAGE10_ISOLATED_PG,'1');
assert.equal(url.hostname,'127.0.0.1');
assert.equal(url.port,'55522');
assert.equal(url.pathname,'/meg_stage10_sandbox');
const phase=process.env.MEG_IDENTITY_QA_NEGATIVE_PHASE;
assert.ok(['setup','cleanup'].includes(phase||''),'QA_PHASE_REQUIRED');
const dest='/tmp/meg-idempotency-v1-qa-20261130/benefit-chain-negative-fixture.json';

try{
 if(phase==='setup'){
   const origin=JSON.parse(readFileSync('/tmp/meg-idempotency-v1-qa-20261130/benefit-chain-historical-gap.json','utf8')) as {
     eventId:string;workspaceId:string;accountId:string;categoryId:string;paymentMethodId:string;
   };
   const ws=await prisma.workspace.findUniqueOrThrow({where:{id:origin.workspaceId},select:{ownerId:true}});
   const validOperationId=randomUUID();
   const invalidOperationId=randomUUID();
   const affected=await prisma.$transaction(async tx=>{
     const prior=await tx.financialEvent.findUniqueOrThrow({
       where:{id:origin.eventId},include:{account:true,category:true,paymentMethod:true,ledgerEntries:true},
     });
     const corrupted=await recordFinancialAudit(tx,{
       actorId:ws.ownerId,entity:'FinancialEvent',entityId:origin.eventId,
       action:'BENEFIT_EVENT_UPDATED',before:null,after:prior,
       context:{workspaceId:origin.workspaceId,operationId:invalidOperationId,
         contract:'benefit',benefitDirection:'credit'},
     });
     const date=new Date('2026-11-29T12:00:00.000Z');
     const event=await tx.financialEvent.create({data:{
       userId:ws.ownerId,workspaceId:origin.workspaceId,description:'QA single valid orphan while another chain broken',
       type:'income',status:'paid',date,competence:'2026-11',
       amount:new Prisma.Decimal('1.09'),signedAmount:new Prisma.Decimal('1.09'),
       accountId:origin.accountId,categoryId:origin.categoryId,
       paymentMethodId:origin.paymentMethodId,
     }});
     await tx.ledgerEntry.create({data:{
       eventId:event.id,date,accountId:origin.accountId,debit:1.09,credit:0,memo:event.description,
     }});
     const after=await tx.financialEvent.findUniqueOrThrow({
       where:{id:event.id},include:{account:true,category:true,paymentMethod:true,ledgerEntries:true},
     });
     await recordFinancialAudit(tx,{
       actorId:ws.ownerId,entity:'FinancialEvent',entityId:event.id,
       action:'BENEFIT_EVENT_CREATED',before:null,after,
       context:{workspaceId:origin.workspaceId,operationId:validOperationId,
         contract:'benefit',benefitDirection:'credit'},
     });
     return {invalidAuditId:corrupted.id,validEventId:event.id};
   },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
   writeFileSync(dest,JSON.stringify({...affected,workspaceId:origin.workspaceId,
     validOperationId,invalidOperationId,originalEventId:origin.eventId}),{mode:0o600});
   chmodSync(dest,0o600);
   console.log('G699_NEGATIVE_BROKEN_CHAIN_PLUS_VALID_MISSING_IDENTITY_QA=PASS');
 } else {
   const fixture=JSON.parse(readFileSync(dest,'utf8')) as {
     workspaceId:string;invalidAuditId:string;invalidOperationId:string;validOperationId:string;
     originalEventId:string;
   };
   const invalid=await prisma.auditLog.findUniqueOrThrow({where:{id:fixture.invalidAuditId}});
   assert.equal(invalid.entityId,fixture.originalEventId);
   assert.equal(invalid.action,'BENEFIT_EVENT_UPDATED');
   assert.equal(JSON.parse(invalid.metadata||'{}').context.operationId,fixture.invalidOperationId);
   // Only this deliberately injected broken audit is removed, not any real user
   // entry. All operations are in a disposable QA database.
   await prisma.auditLog.delete({where:{id:fixture.invalidAuditId}});
   const protectedCount=await prisma.consumedOperationIdentity.count({where:{
     workspaceId:fixture.workspaceId,keyVersion:1,
     identityDigest:consumedOperationDigest(fixture.workspaceId,fixture.validOperationId),
   }});
   assert.equal(protectedCount,0,'Ambiguous recovery must not have repaired any identity');
   console.log('G699_NEGATIVE_AUDIT_REMOVED_ONLY_QA_INJECTED_ROW_NO_PARTIAL_REPAIR=PASS');
 }
}finally{await prisma.$disconnect()}
