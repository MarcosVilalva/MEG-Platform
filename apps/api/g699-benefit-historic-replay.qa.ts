import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { prisma } from '@meg/database';
import { BenefitEventMutationError, createBenefitEventProtected, updateBenefitEventProtected } from './src/modules/finance/benefit-event-mutation';

const url=new URL(process.env.DATABASE_URL||'');
assert.equal(process.env.NODE_ENV,'test');
assert.equal(process.env.MEG_STAGE10_ISOLATED_PG,'1');
assert.equal(url.hostname,'127.0.0.1');
assert.equal(url.port,'55522');
assert.equal(url.pathname,'/meg_stage10_sandbox');

const f=JSON.parse(readFileSync(
  '/tmp/meg-idempotency-v1-qa-20261130/benefit-historic-gap.json','utf8')) as {
    eventId:string;workspaceId:string;operationId:string;accountId:string;
    paymentMethodId:string;categoryId:string;
  };
try {
  const workspace=await prisma.workspace.findUniqueOrThrow({
    where:{id:f.workspaceId},select:{ownerId:true},
  });
  const before=await prisma.$transaction(async tx=>({
    events:await tx.financialEvent.count({where:{workspaceId:f.workspaceId}}),
    ledger:await tx.ledgerEntry.count({where:{eventId:f.eventId}}),
    receipts:await tx.cloudMutationReceipt.count({where:{
      workspaceId:f.workspaceId,operationId:f.operationId,
    }}),
  }));
  assert.equal(before.receipts,0);
  assert.equal(before.ledger,1);
  let denied=false;
  try {
    await createBenefitEventProtected(workspace.ownerId,{
      description:'G699 attempted reuse after historical Verocard protection',
      type:'income',date:'2026-11-29',amount:99.01,
      accountId:f.accountId,paymentMethodId:f.paymentMethodId,
      categoryId:f.categoryId,operationId:f.operationId,
    });
  }catch(err){
    if(err instanceof BenefitEventMutationError&&err.code==='OPERATION_ID_REUSED')denied=true;
    else throw err;
  }
  assert.ok(denied,'Previously consumed benefit identity was not refused');
  let updateDenied=false;
  try {
    await updateBenefitEventProtected(workspace.ownerId,f.eventId,{
      description:'Attempted changed historical benefit update',
      type:'income',date:'2026-11-29',amount:5.44,
      accountId:f.accountId,paymentMethodId:f.paymentMethodId,
      categoryId:f.categoryId,operationId:f.operationId,
    });
  }catch(err){
    if(err instanceof BenefitEventMutationError&&err.code==='OPERATION_ID_REUSED')updateDenied=true;
    else throw err;
  }
  assert.ok(updateDenied,'Previously consumed benefit identity allowed update');
  const after=await prisma.$transaction(async tx=>({
    events:await tx.financialEvent.count({where:{workspaceId:f.workspaceId}}),
    ledger:await tx.ledgerEntry.count({where:{eventId:f.eventId}}),
    receipts:await tx.cloudMutationReceipt.count({where:{
      workspaceId:f.workspaceId,operationId:f.operationId,
    }}),
  }));
  assert.deepEqual(after,before);
  console.log('G699_BENEFIT_HISTORIC_REUSE_BLOCKED_NO_EXTRA_EVENT_OR_LEDGER=PASS');
  console.log('G699_BENEFIT_HISTORIC_UPDATE_REUSE_BLOCKED_NO_FINANCIAL_CHANGE=PASS');
} finally { await prisma.$disconnect() }
