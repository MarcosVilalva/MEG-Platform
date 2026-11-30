import { createHash, createHmac } from 'node:crypto';
import { config } from '../../config';
import { Prisma, prisma } from '@meg/database';

const RECEIPT_RETENTION_DAYS = 45;

/** Keyed, domain-separated identity; never persist the raw operationId in
 * the long-lived registry. Key version changes require migrating old digests
 * BEFORE any new operation is allowed for existing workspaces. */
export function operationIdentityKeyFingerprint(): string {
  return createHmac('sha256', config.operationIdentityHmacKey)
    .update('MEG-IDEMPOTENCY-V1/KEY-FINGERPRINT')
    .digest('hex');
}

export function consumedOperationDigest(workspaceId: string, operationId: string): string {
  if (!workspaceId || !operationId) throw new Error('OPERATION_IDENTITY_REQUIRED');
  return createHmac('sha256', config.operationIdentityHmacKey)
    .update('MEG-IDEMPOTENCY-V1\0' + workspaceId + '\0' + operationId)
    .digest('hex');
}


function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.keys(value as Record<string, unknown>)
      .sort()
      .map((key) => [key, canonicalValue((value as Record<string, unknown>)[key])]),
  );
}

export function mutationRequestHash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(canonicalValue(value))).digest('hex');
}

export function mutationReceiptExpiry(now = new Date()): Date {
  return new Date(now.getTime() + RECEIPT_RETENTION_DAYS * 24 * 60 * 60 * 1000);
}

export async function isConsumedOperationIdentity(
  tx: Prisma.TransactionClient, workspaceId: string, operationId: string,
): Promise<boolean> {
  const consumed = await tx.consumedOperationIdentity.findUnique({
    where: { workspaceId_keyVersion_identityDigest: {
      workspaceId, keyVersion: config.operationIdentityKeyVersion,
      identityDigest: consumedOperationDigest(workspaceId, operationId),
    } },
    select: { id: true },
  });
  return Boolean(consumed);
}

export async function findMutationReceipt(workspaceId: string, operationId: string, requestHash: string) {
  const receipt = await prisma.cloudMutationReceipt.findUnique({
    where: { workspaceId_operationId: { workspaceId, operationId } },
  });
  if (!receipt) {
    // An expired/purged receipt never makes its identity available again.
    const consumed = await prisma.consumedOperationIdentity.findUnique({
      where: { workspaceId_keyVersion_identityDigest: {
        workspaceId, keyVersion: config.operationIdentityKeyVersion,
        identityDigest: consumedOperationDigest(workspaceId, operationId),
      } },
      select: { id: true },
    });
    if (consumed) return { conflict: true as const, response: null };
    return null;
  }
  if (receipt.requestHash !== requestHash) return { conflict: true as const, response: null };
  return { conflict: false as const, response: receipt.response };
}

export async function recordMutationReceipt(input: {
  workspaceId: string;
  operationId: string;
  requestHash: string;
  mutationType: string;
  revision: number;
  response: unknown;
}) {
  return prisma.cloudMutationReceipt.create({ data: receiptCreateData(input) });
}

export function receiptCreateData(input: {
  workspaceId: string;
  operationId: string;
  requestHash: string;
  mutationType: string;
  revision: number;
  response: unknown;
}) {
  return {
    ...input,
    response: JSON.parse(JSON.stringify(input.response)) as Prisma.InputJsonValue,
    expiresAt: mutationReceiptExpiry(),
    identityDigest: consumedOperationDigest(input.workspaceId, input.operationId),
    identityKeyVersion: config.operationIdentityKeyVersion,
    identityKeyFingerprint: operationIdentityKeyFingerprint(),
  };
}