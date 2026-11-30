// Only for freshly isolated QA clusters. Never run on real users' data.
// Backfills receipts that exist at activation. Previously purged receipts
// cannot be reconstructed without an independent historical source.
import { Prisma, prisma } from '@meg/database';
import { config } from './src/config';
import { consumedOperationDigest, operationIdentityKeyFingerprint } from './src/modules/app-state/mutation-receipt';

function assertIsolatedQaDatabase() {
  const url = new URL(process.env.DATABASE_URL || '');
  if (process.env.NODE_ENV !== 'test' ||
      process.env.MEG_STAGE10_ISOLATED_PG !== '1' ||
      process.env.MEG_IDENTITY_QA_BACKFILL !== 'YES' ||
      !['127.0.0.1', 'localhost'].includes(url.hostname) ||
      url.port !== '55522' ||
      url.pathname !== '/meg_stage10_sandbox' ||
      config.isProduction) {
    throw new Error('IDENTITY_BACKFILL_NOT_AUTHORIZED_FOR_THIS_DATABASE');
  }
}

async function main() {
  assertIsolatedQaDatabase();
  const fingerprint = operationIdentityKeyFingerprint();
  const version = config.operationIdentityKeyVersion;
  const guard = await prisma.operationIdentityKeyGuard.findUnique({
    where: { id: 'MEG-IDEMPOTENCY-V1' },
  });
  if (guard && (guard.keyVersion !== version || guard.keyFingerprint !== fingerprint)) {
    throw new Error('OPERATION_IDENTITY_KEY_CHANGED');
  }
  if (!guard) {
    await prisma.operationIdentityKeyGuard.create({
      data: { id: 'MEG-IDEMPOTENCY-V1', keyVersion: version, keyFingerprint: fingerprint },
    });
  }

  let cursor: string | undefined;
  let processed = 0;
  for (;;) {
    const rows = await prisma.cloudMutationReceipt.findMany({
      take: 200,
      ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
      orderBy: { id: 'asc' },
      select: {
        id: true, workspaceId: true, operationId: true,
        identityDigest: true, identityKeyVersion: true, identityKeyFingerprint: true,
      },
    });
    if (!rows.length) break;
    for (const row of rows) {
      const digest = consumedOperationDigest(row.workspaceId, row.operationId);
      if ((row.identityDigest && row.identityDigest !== digest) ||
          (row.identityKeyVersion != null && row.identityKeyVersion !== version) ||
          (row.identityKeyFingerprint && row.identityKeyFingerprint !== fingerprint)) {
        throw new Error('OPERATION_IDENTITY_BACKFILL_HASH_MISMATCH');
      }
      await prisma.$transaction(async (tx) => {
        await tx.cloudMutationReceipt.update({
          where: { id: row.id },
          data: { identityDigest: digest, identityKeyVersion: version, identityKeyFingerprint: fingerprint },
        });
        await tx.consumedOperationIdentity.upsert({
          where: { workspaceId_keyVersion_identityDigest: {
            workspaceId: row.workspaceId, keyVersion: version, identityDigest: digest,
          } },
          create: {
            workspaceId: row.workspaceId, keyVersion: version, identityDigest: digest,
          },
          update: {},
        });
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
      processed++;
    }
    cursor = rows[rows.length - 1].id;
  }
  const [receipts, identities, missingRows] = await Promise.all([
    prisma.cloudMutationReceipt.count(),
    prisma.consumedOperationIdentity.count(),
    prisma.$queryRaw<Array<{ missing: bigint }>>(
      Prisma.sql`SELECT COUNT(*) AS missing FROM "CloudMutationReceipt" r
        LEFT JOIN "ConsumedOperationIdentity" i
          ON i."workspaceId" = r."workspaceId"
         AND i."keyVersion" = r."identityKeyVersion"
         AND i."identityDigest" = r."identityDigest"
        WHERE i.id IS NULL`,
    ),
  ]);
  // A protected operation outlives its full receipt. Counts may differ.
  if (missingRows[0]?.missing !== 0n || identities < receipts) {
    throw new Error('OPERATION_IDENTITY_COVERAGE_MISMATCH');
  }
  console.log(JSON.stringify({
    status: 'PASS', processed, receipts, identities,
    receiptsWithoutIdentity: Number(missingRows[0].missing), keyVersion: version,
  }));
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'UNKNOWN_BACKFILL_ERROR');
    process.exitCode = 1;
  })
  .finally(async () => prisma.$disconnect());
