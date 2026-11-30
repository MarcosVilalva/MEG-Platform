import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {writeFileSync,chmodSync} from 'node:fs';
import {prisma,Prisma} from '@meg/database';
import {consumedOperationDigest} from './src/modules/app-state/mutation-receipt';

const db=new URL(process.env.DATABASE_URL||'');
assert.equal(process.env.NODE_ENV,'test');
assert.equal(process.env.MEG_STAGE10_ISOLATED_PG,'1');
assert.equal(process.env.MEG_IDENTITY_QA_FIXTURE,'YES');
assert.equal(db.hostname,'127.0.0.1');
assert.equal(db.port,'55522');
assert.equal(db.pathname,'/meg_stage10_sandbox');

try {
  const context=await prisma.workspace.findUniqueOrThrow({
    where:{slug:'g699-identity-qa'},select:{id:true,ownerId:true},
  });
  const [account,method,category]=await Promise.all([
    prisma.account.findFirstOrThrow({where:{userId:context.ownerId,name:'G699 QA Verocard',type:'benefit',isActive:true}}),
    prisma.paymentMethod.findFirstOrThrow({where:{userId:context.ownerId,name:'Verocard',isActive:true}}),
    prisma.category.findFirstOrThrow({where:{userId:context.ownerId,name:'G699 QA Recarga Verocard',type:'income',isActive:true}}),
  ]);
  const op=randomUUID();
  const amount=new Prisma.Decimal('4.17');
  const when=new Date('2026-11-29T12:00:00Z');
  const event=await prisma.$transaction(async tx=>{
    const created=await tx.financialEvent.create({data:{
      userId:context.ownerId,workspaceId:context.id,
      description:'G699 historical Verocard credit synthetic QA',
      type:'income',status:'paid',date:when,competence:'2026-11',
      amount,signedAmount:amount,accountId:account.id,
      paymentMethodId:method.id,categoryId:category.id,
    }});
    await tx.ledgerEntry.create({data:{
      eventId:created.id,accountId:account.id,date:when,
      debit:amount,credit:0,memo:created.description,
    }});
    await tx.auditLog.create({data:{
      userId:context.ownerId,entity:'FinancialEvent',entityId:created.id,
      action:'BENEFIT_EVENT_CREATED',
      metadata:JSON.stringify({
        schemaVersion:1,before:null,
        after:{id:created.id,workspaceId:context.id,userId:context.ownerId,
          type:'income',status:'paid',amount:'4.17',accountId:account.id,
          paymentMethodId:method.id,categoryId:category.id},
        context:{workspaceId:context.id,operationId:op,contract:'benefit',
          benefitDirection:'credit',balanceBefore:null},
      }),
    }});
    return created;
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
  assert.equal(await prisma.cloudMutationReceipt.count({
    where:{workspaceId:context.id,operationId:op},
  }),0);
  assert.equal(await prisma.consumedOperationIdentity.count({where:{
    workspaceId:context.id,keyVersion:1,
    identityDigest:consumedOperationDigest(context.id,op),
  }}),0);
  const path='/tmp/meg-idempotency-v1-qa-20261130/benefit-historic-gap.json';
  writeFileSync(path,JSON.stringify({eventId:event.id,workspaceId:context.id,
    operationId:op,accountId:account.id,paymentMethodId:method.id,
    categoryId:category.id}),{mode:0o600});
  chmodSync(path,0o600);
  console.log('G699_VEROCARD_HISTORIC_GAP_WITHOUT_RECEIPT_OR_MARKER_QA=PASS');
}finally{await prisma.$disconnect()}
