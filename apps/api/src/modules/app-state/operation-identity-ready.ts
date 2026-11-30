import { prisma, Prisma } from '@meg/database';
import { config } from '../../config';
import { operationIdentityKeyFingerprint } from './mutation-receipt';

const TRIGGERS = [
  'meg_operation_identity_key_immutable_v1',
  'meg_operation_identity_claim_v1',
  'meg_operation_identity_immutable_v1',
  'meg_operation_receipt_delete_v1',
  'meg_operation_receipt_immutable_v1',
] as const;

export async function assertOperationIdentityReady(): Promise<void> {
  const guard = await prisma.operationIdentityKeyGuard.findUnique({
    where: { id: 'MEG-IDEMPOTENCY-V1' },
  });
  if (guard?.keyVersion !== config.operationIdentityKeyVersion ||
      guard?.keyFingerprint !== operationIdentityKeyFingerprint()) {
    throw new Error('OPERATION_IDENTITY_KEY_CHANGED_OR_UNINITIALIZED');
  }
  const active = await prisma.$queryRaw<Array<{ tgname: string }>>(
    Prisma.sql`SELECT tgname FROM pg_trigger
      WHERE tgrelid IN (
        '"CloudMutationReceipt"'::regclass,
        '"ConsumedOperationIdentity"'::regclass,
        '"OperationIdentityKeyGuard"'::regclass
      ) AND NOT tgisinternal AND tgenabled <> 'D'`,
  );
  const names = new Set(active.map((r) => r.tgname));
  if (!TRIGGERS.every((name) => names.has(name))) {
    throw new Error('OPERATION_IDENTITY_GUARDS_MISSING');
  }
}
