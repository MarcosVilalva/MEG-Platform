/** Three distinct completed historical Benefit operations without receipts or identity markers.
 * QA-only synthetic fixture, using the canonical recordFinancialAudit contract.
 */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {writeFileSync,chmodSync} from 'node:fs';
import {prisma,Prisma} from '@meg/database';
import {recordFinancialAudit} from './src/modules/finance/audit';
import {consumedOperationDigest} from './src/modules/app-state/mutation-receipt';

const url=new URL(process.env.DATABASE_URL||'');
assert.equal(process.env.NODE_ENV,'test');
assert.equal(process.env.MEG_STAGE10_ISOLATED_PG,'1');
assert.equal(process.env.MEG_IDENTITY_QA_FIXTURE,'YES');
assert.equal(url.hostname,'127.0.0.1');
assert.equal(url.port,'55522');
assert.equal(url.pathname,'/meg_stage10_sandbox');
const ws=await prisma.workspace.findUniqueOrThrow({where:{slug:'g699-identity-qa'},select:{id:true,ownerId:true}});
const account=await prisma.account.findFirstOrThrow({where:{userId:ws.ownerId,type:'benefit',isActive:true,name:'G699 QA Verocard'}});
const method=await prisma.paymentMethod.findFirstOrThrow({where:{userId:ws.ownerId,name:'Verocard',isActive:true}});
const category=await prisma.category.findFirstOrThrow({where:{userId:ws.ownerId,name:'G699 QA Recarga Verocard',type:'income',isActive:true}});
const operations=[randomUUID(),randomUUID(),randomUUID()];
const at=new Date('2026-11-29T12:00:00Z');
const details={
  userId:ws.ownerId,workspaceId:ws.id,type:'income',status:'paid',
  date:at,competence:'2026-11',accountId:account.id,categoryId:category.id,
  paymentMethodId:method.id,
};
let eventId:string;
try {
  eventId=await prisma.$transaction(async tx=>{
    const e=await tx.financialEvent.create({data:{
      ...details,description:'G699 legacy benefit before edits',amount:new Prisma.Decimal('1.11'),
      signedAmount:new Prisma.Decimal('1.11'),
    }});
    await tx.ledgerEntry.create({data:{
      eventId:e.id,accountId:account.id,date:at,debit:1.11,credit:0,memo:e.description,
    }});
    const after=await tx.financialEvent.findUniqueOrThrow({
      where:{id:e.id},include:{account:true,category:true,paymentMethod:true,ledgerEntries:true},
    });
    await recordFinancialAudit(tx,{
      actorId:ws.ownerId,entity:'FinancialEvent',entityId:e.id,
      action:'BENEFIT_EVENT_CREATED',before:null,after,
      context:{workspaceId:ws.id,operationId:operations[0],contract:'benefit',
        benefitDirection:'credit',balanceBefore:null},
    });
    return e.id;
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
  for(let i=1;i<=2;i++){
    const amount=new Prisma.Decimal(i===1?'2.22':'3.33');
    await prisma.$transaction(async tx=>{
      const before=await tx.financialEvent.findUniqueOrThrow({
        where:{id:eventId},include:{account:true,category:true,paymentMethod:true,ledgerEntries:true},
      });
      await tx.ledgerEntry.deleteMany({where:{eventId}});
      await tx.financialEvent.update({where:{id:eventId},data:{
        description:'G699 legacy benefit audit version '+i,amount,signedAmount:amount,
      }});
      await tx.ledgerEntry.create({data:{
        eventId,accountId:account.id,date:at,debit:amount,credit:0,
        memo:'G699 legacy benefit audit version '+i,
      }});
      const after=await tx.financialEvent.findUniqueOrThrow({
        where:{id:eventId},include:{account:true,category:true,paymentMethod:true,ledgerEntries:true},
      });
      await recordFinancialAudit(tx,{
        actorId:ws.ownerId,entity:'FinancialEvent',entityId:eventId,
        action:'BENEFIT_EVENT_UPDATED',before,after,
        context:{workspaceId:ws.id,operationId:operations[i],contract:'benefit',
          benefitDirection:'credit',balanceBefore:null},
      });
    },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
  }
  for(const operationId of operations){
    assert.equal(await prisma.cloudMutationReceipt.count({where:{workspaceId:ws.id,operationId}}),0);
    assert.equal(await prisma.consumedOperationIdentity.count({where:{
      workspaceId:ws.id,keyVersion:1,identityDigest:consumedOperationDigest(ws.id,operationId),
    }}),0);
  }
  const fixture='/tmp/meg-idempotency-v1-qa-20261130/benefit-chain-historical-gap.json';
  writeFileSync(fixture,JSON.stringify({
    eventId,workspaceId:ws.id,operations,accountId:account.id,
    categoryId:category.id,paymentMethodId:method.id,
  }),{mode:0o600});
  chmodSync(fixture,0o600);
  console.log('G699_BENEFIT_HISTORY_THREE_DISTINCT_COMPLETED_OPS_WITHOUT_RECEIPTS_QA=PASS');
}finally{await prisma.$disconnect()}
