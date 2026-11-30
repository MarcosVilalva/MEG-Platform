import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { prisma } from '@meg/database';
import { CardDomainError, payCardStatementProtected } from './src/modules/cards/service';

const url=new URL(process.env.DATABASE_URL||'');
assert.equal(process.env.NODE_ENV,'test');
assert.equal(process.env.MEG_STAGE10_ISOLATED_PG,'1');
assert.equal(url.hostname,'127.0.0.1');
assert.equal(url.port,'55522');
assert.equal(url.pathname,'/meg_stage10_sandbox');

const details=JSON.parse(readFileSync(
  '/tmp/meg-idempotency-v1-qa-20261130/statement-historic-gap.json','utf8')) as {
  cardId:string;eventId:string;workspaceId:string;operationId:string;
  accountId:string;paymentMethodId:string;month:string;
};
try {
  const owner=await prisma.workspace.findUniqueOrThrow({
    where:{id:details.workspaceId},select:{ownerId:true},
  });
  const before=await prisma.$transaction(async tx=>({
    events:await tx.financialEvent.count({where:{workspaceId:details.workspaceId}}),
    ledger:await tx.ledgerEntry.count({where:{eventId:details.eventId}}),
    receipts:await tx.cloudMutationReceipt.count({where:{
      workspaceId:details.workspaceId,operationId:details.operationId,
    }}),
  }));
  assert.equal(before.receipts,0);
  assert.equal(before.ledger,1);
  let blocked=false;
  try {
    await payCardStatementProtected(owner.ownerId,details.cardId,details.month,{
      accountId:details.accountId,paymentMethodId:details.paymentMethodId,
      paidAt:'2026-11-29',amount:0.87,operationId:details.operationId,
    });
  } catch(err) {
    if(err instanceof CardDomainError && err.code==='OPERATION_ID_REUSED')blocked=true;
    else throw err;
  }
  assert.ok(blocked,'Historical replay must be denied');
  const after=await prisma.$transaction(async tx=>({
    events:await tx.financialEvent.count({where:{workspaceId:details.workspaceId}}),
    ledger:await tx.ledgerEntry.count({where:{eventId:details.eventId}}),
    receipts:await tx.cloudMutationReceipt.count({where:{
      workspaceId:details.workspaceId,operationId:details.operationId,
    }}),
  }));
  assert.deepEqual(after,before);
  console.log('G699_CARD_STATEMENT_HISTORICAL_REPLAY_BLOCKED_NO_NEW_FINANCIAL_EFFECT=PASS');
} finally {
  await prisma.$disconnect();
}
