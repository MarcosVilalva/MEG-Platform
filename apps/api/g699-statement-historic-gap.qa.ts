import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFileSync, chmodSync } from 'node:fs';
import { prisma, Prisma } from '@meg/database';
import { consumedOperationDigest } from './src/modules/app-state/mutation-receipt';

/** QA fixture that models the historical server audit for a payment whose
 * complete receipt and identity were absent before MEG-IDEMPOTENCY-V1.
 * It does NOT invoke the issuer or change any actual statement installments.
 * Never run outside local throwaway QA PG17.
 */
const url = new URL(process.env.DATABASE_URL || '');
assert.equal(process.env.NODE_ENV, 'test');
assert.equal(process.env.MEG_STAGE10_ISOLATED_PG, '1');
assert.equal(process.env.MEG_IDENTITY_QA_FIXTURE, 'YES');
assert.equal(url.hostname, '127.0.0.1');
assert.equal(url.port, '55522');
assert.equal(url.pathname, '/meg_stage10_sandbox');

const context = await prisma.workspace.findUniqueOrThrow({
  where: { slug:'g699-identity-qa' }, select:{id:true,ownerId:true},
});
const [card, account, method] = await Promise.all([
  prisma.creditCard.findFirstOrThrow({where:{userId:context.ownerId,isActive:true}}),
  prisma.account.findFirstOrThrow({where:{userId:context.ownerId,isActive:true,type:'checking'}}),
  prisma.paymentMethod.findFirstOrThrow({where:{userId:context.ownerId,isActive:true,type:'instant'}}),
]);
const op = randomUUID();
const amount = new Prisma.Decimal('0.87');
const paidAt = new Date('2026-11-29T12:00:00.000Z');
const payment = await prisma.$transaction(async tx => {
  const event = await tx.financialEvent.create({data:{
    workspaceId:context.id,userId:context.ownerId,
    description:'G699 QA synthetic pre-policy statement payment audit',
    type:'expense',status:'paid',date:paidAt,competence:'2026-11',
    amount,signedAmount:amount.negated(),accountId:account.id,
    paymentMethodId:method.id,
  }});
  await tx.ledgerEntry.create({data:{
    eventId:event.id,date:paidAt,accountId:account.id,
    debit:0,credit:amount,memo:event.description,
  }});
  await tx.auditLog.create({data:{
    userId:context.ownerId,entity:'CreditCard',entityId:card.id,
    action:'CARD_STATEMENT_PAID',
    metadata:JSON.stringify({
      schemaVersion:1,before:null,
      after:{
        month:'2026-12',statementMonth:'2026-12',
        eventId:event.id,financialEventId:event.id,amount:Number(amount),
        paidAt:'2026-11-29',account:{id:account.id},paymentMethod:{id:method.id},
      },
      context:{workspaceId:context.id,ownerId:context.ownerId,
        month:'2026-12',operationId:op},
    }),
  }});
  return event;
},{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
const counts=await prisma.$transaction(async tx => ({
  receipt:await tx.cloudMutationReceipt.count({where:{workspaceId:context.id,operationId:op}}),
  registry:await tx.consumedOperationIdentity.count({where:{
    workspaceId:context.id,keyVersion:1,identityDigest:consumedOperationDigest(context.id,op)}}),
  ledger:await tx.ledgerEntry.count({where:{eventId:payment.id}}),
}));
assert.equal(counts.receipt,0);
assert.equal(counts.registry,0);
assert.equal(counts.ledger,1);
const path='/tmp/meg-idempotency-v1-qa-20261130/statement-historic-gap.json';
writeFileSync(path,JSON.stringify({
  cardId:card.id,eventId:payment.id,workspaceId:context.id,operationId:op,
  accountId:account.id,paymentMethodId:method.id,month:'2026-12',
}),{mode:0o600});
chmodSync(path,0o600);
console.log('G699_CARD_STATEMENT_HISTORICAL_QA_MISSING_RECEIPT_FIXTURE=PASS');
await prisma.$disconnect();
