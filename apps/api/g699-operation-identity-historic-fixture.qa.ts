/** Intentionally synthesize one historical audited event with no receipt, QA-only. */
import { randomUUID } from 'node:crypto';
import { writeFileSync, chmodSync } from 'node:fs';
import { prisma, Prisma } from '@meg/database';

const url = new URL(process.env.DATABASE_URL || '');
if (process.env.NODE_ENV !== 'test' || process.env.MEG_STAGE10_ISOLATED_PG !== '1' ||
    process.env.MEG_IDENTITY_QA_FIXTURE !== 'YES' || url.hostname !== '127.0.0.1' ||
    url.port !== '55522' || url.pathname !== '/meg_stage10_sandbox')
  throw new Error('HISTORIC_GAP_FIXTURE_ISOLATED_QA_ONLY');

async function main() {
  const workspace = await prisma.workspace.findUniqueOrThrow({
    where: { slug: 'g699-identity-qa' }, select: { id: true, ownerId: true },
  });
  const op = randomUUID();
  const title = 'Synthetic historical orphan receipt ' + op.slice(0, 8);
  const event = await prisma.$transaction(async tx => {
    const e = await tx.financialEvent.create({
      data: {
        userId: workspace.ownerId, workspaceId: workspace.id,
        description: title, type: 'expense', status: 'planned',
        date: new Date('2026-11-27T12:00:00Z'),
        competence: '2026-11', amount: new Prisma.Decimal('1.23'),
        signedAmount: new Prisma.Decimal('-1.23'),
      },
    });
    await tx.auditLog.create({
      data: {
        userId: workspace.ownerId, entity: 'FinancialEvent', entityId: e.id,
        action: 'FINANCIAL_EVENT_CREATED',
        metadata: JSON.stringify({
          schemaVersion: 1, before: null,
          after: { id: e.id, workspaceId: workspace.id, userId: workspace.ownerId },
          context: { workspaceId: workspace.id, operationId: op },
        }),
      },
    });
    return e;
  });
  const file = '/tmp/meg-idempotency-v1-qa-20261130/historic-orphan-fixture.json';
  writeFileSync(file, JSON.stringify({
    operationId: op, workspaceId: workspace.id, eventId: event.id,
  }), { encoding: 'utf8', mode: 0o600 });
  chmodSync(file, 0o600);
  console.log('HISTORIC_GAP_WITH_CANONICAL_AUDIT_NO_RECEIPT_CREATED_IN_ISOLATED_QA=PASS');
}
main().catch(err => { console.error(String(err)); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
