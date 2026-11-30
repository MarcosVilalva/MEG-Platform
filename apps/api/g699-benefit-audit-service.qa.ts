import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { prisma } from '@meg/database';
import { createBenefitEventProtected } from './src/modules/finance/benefit-event-mutation';

const db = new URL(process.env.DATABASE_URL || '');
assert.equal(process.env.NODE_ENV, 'test');
assert.equal(process.env.MEG_STAGE10_ISOLATED_PG, '1');
assert.equal(db.hostname, '127.0.0.1');
assert.equal(db.port, '55522');
assert.equal(db.pathname, '/meg_stage10_sandbox');

try {
  const workspace=await prisma.workspace.findUniqueOrThrow({
    where:{slug:'g699-identity-qa'},select:{id:true,ownerId:true},
  });
  let account=await prisma.account.findFirst({
    where:{userId:workspace.ownerId,type:'benefit',isActive:true,name:'G699 QA Verocard'},
  });
  if(!account) account=await prisma.account.create({data:{
    userId:workspace.ownerId,type:'benefit',name:'G699 QA Verocard',
    openingBalance:0,
  }});
  let method=await prisma.paymentMethod.findFirst({
    where:{userId:workspace.ownerId,name:'Verocard',isActive:true},
  });
  if(!method) method=await prisma.paymentMethod.create({data:{
    userId:workspace.ownerId,name:'Verocard',type:'benefit',
  }});
  let category=await prisma.category.findFirst({
    where:{userId:workspace.ownerId,name:'G699 QA Recarga Verocard',type:'income',isActive:true},
  });
  if(!category) category=await prisma.category.create({data:{
    userId:workspace.ownerId,name:'G699 QA Recarga Verocard',
    type:'income',group:'QA_BENEFIT',
  }});
  const operationId=randomUUID();
  const input={
    description:'G699 Verocard test credit '+randomUUID().slice(0,8),
    type:'income' as const,amount:7.31,date:'2026-11-29',
    accountId:account.id,paymentMethodId:method.id,categoryId:category.id,
    operationId,
  };
  const result=await createBenefitEventProtected(workspace.ownerId,input);
  assert.ok(result.id);
  assert.equal(result.status,'paid');
  const audit=await prisma.auditLog.findFirstOrThrow({
    where:{entity:'FinancialEvent',entityId:result.id,action:'BENEFIT_EVENT_CREATED',
      metadata:{contains:operationId}},
  });
  const data=JSON.parse(audit.metadata||'{}');
  assert.equal(data.context.contract,'benefit');
  assert.equal(data.context.operationId,operationId);
  assert.equal(data.context.workspaceId,workspace.id);
  assert.equal(data.context.benefitDirection,'credit');
  assert.equal(data.after.id,result.id);
  const receipt=await prisma.cloudMutationReceipt.findUniqueOrThrow({
    where:{workspaceId_operationId:{workspaceId:workspace.id,operationId}},
  });
  assert.equal(receipt.mutationType,'BENEFIT_EVENT_CREATE');
  const again=await createBenefitEventProtected(workspace.ownerId,input);
  assert.equal(again.id,result.id);
  assert.equal(again.idempotentReplay,true);
  console.log('G699_BENEFIT_VEROCARD_REAL_SERVICE_CANONICAL_AUDIT=PASS');
  console.log('G699_BENEFIT_VEROCARD_REPLAY_IDEMPOTENT=PASS');
} finally {
  await prisma.$disconnect();
}
