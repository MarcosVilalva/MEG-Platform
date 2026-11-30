import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { prisma } from '@meg/database';
import { payCardStatementProtected } from './src/modules/cards/service';

const db = new URL(process.env.DATABASE_URL || '');
assert.equal(process.env.NODE_ENV, 'test');
assert.equal(process.env.MEG_STAGE10_ISOLATED_PG, '1');
assert.equal(db.hostname, '127.0.0.1');
assert.equal(db.port, '55522');
assert.equal(db.pathname, '/meg_stage10_sandbox');
try {
  const workspace = await prisma.workspace.findUniqueOrThrow({
    where: { slug: 'g699-identity-qa' },
  });
  const openEntry = await prisma.cardInstallment.findFirst({
    where: { status: 'open', purchase: { userId: workspace.ownerId, status: 'active' } },
    include: { purchase: { include: { card: true } } },
    orderBy: { createdAt: 'asc' },
  });
  assert.ok(openEntry, 'No synthetic open card installment exists');
  const account = await prisma.account.findFirstOrThrow({
    where: { userId: workspace.ownerId, type: 'checking', isActive: true },
  });
  const method = await prisma.paymentMethod.findFirstOrThrow({
    where: { userId: workspace.ownerId, isActive: true, type: 'instant' },
  });
  const operationId = randomUUID();
  const input = {
    accountId: account.id, paymentMethodId: method.id,
    paidAt: '2026-11-29', amount: 1.25, operationId,
  };
  const payment = await payCardStatementProtected(
    workspace.ownerId, openEntry.purchase.cardId,
    openEntry.statementMonth, input,
  );
  assert.ok(payment.eventId);
  const audit = await prisma.auditLog.findFirstOrThrow({
    where: { entity: 'CreditCard', entityId: openEntry.purchase.cardId,
      action: 'CARD_STATEMENT_PAID', metadata: { contains: operationId } },
  });
  const metadata = JSON.parse(audit.metadata || '{}');
  assert.equal(metadata.after.eventId, payment.eventId);
  assert.equal(metadata.after.financialEventId, payment.eventId);
  assert.equal(metadata.context.operationId, operationId);
  assert.equal(metadata.context.workspaceId, workspace.id);
  const sameOperation = await payCardStatementProtected(
    workspace.ownerId, openEntry.purchase.cardId, openEntry.statementMonth, input,
  );
  assert.equal(sameOperation.eventId, payment.eventId);
  assert.equal(sameOperation.idempotentReplay, true);
  console.log('G699_CARD_STATEMENT_REAL_SERVICE_CANONICAL_AUDIT=PASS');
  console.log('G699_CARD_STATEMENT_REPLAY_IDEMPOTENT=PASS');
} finally {
  await prisma.$disconnect();
}
