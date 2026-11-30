import { prisma } from '@meg/database';

/** Retains full receipts no longer than their configured 45-day TTL.
 * The database trigger allows physical deletion only after verifying the
 * separately retained identity. Do not run before protection is activated. */
export async function purgeExpiredMutationReceipts(batchSize = 200) {
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 1000) {
    throw new Error('INVALID_IDENTITY_PURGE_BATCH_SIZE');
  }
  const now = new Date();
  const candidates = await prisma.cloudMutationReceipt.findMany({
    where: { expiresAt: { lte: now } },
    orderBy: [{ expiresAt: 'asc' }, { id: 'asc' }],
    take: batchSize,
    select: { id: true },
  });
  if (!candidates.length) return { purged: 0 };
  const result = await prisma.cloudMutationReceipt.deleteMany({
    where: {
      id: { in: candidates.map((item) => item.id) },
      expiresAt: { lte: now },
    },
  });
  return { purged: result.count };
}
