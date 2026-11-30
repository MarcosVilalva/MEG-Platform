/**
 * #699 historic consumed-identity reconstruction from *verified* canonical audit.
 * QA ONLY, never enabled for production. No financial event/ledger modification.
 * A missing receipt may be recovered only when a documented server audit record
 * proves the completed entity in the exact workspace.
 */
import { prisma, Prisma } from '@meg/database';
import { consumedOperationDigest, operationIdentityKeyFingerprint } from './src/modules/app-state/mutation-receipt';
import { config } from './src/config';
import { verifiedBenefitUpdateAuditIds } from './g699-benefit-audit-chain.qa';

const db = new URL(process.env.DATABASE_URL || '');
if (
  process.env.NODE_ENV !== 'test' ||
  process.env.MEG_STAGE10_ISOLATED_PG !== '1' ||
  db.hostname !== '127.0.0.1' ||
  db.port !== '55522' ||
  db.pathname !== '/meg_stage10_sandbox'
) throw new Error('HISTORIC_RECOVERY_REQUIRES_ISOLATED_QA');
const apply = process.env.MEG_IDENTITY_QA_REPAIR === 'YES';
type AuditBody = {
  context?: {
    operationId?: unknown;
    workspaceId?: unknown;
    contract?: unknown;
    benefitDirection?: unknown;
    month?: unknown;
  };
  after?: { id?: unknown; workspaceId?: unknown; userId?: unknown;
    eventId?: unknown; financialEventId?: unknown; amount?: unknown;
    month?: unknown; account?: { id?: unknown };
    accountId?: unknown; paymentMethodId?: unknown; type?: unknown; status?: unknown };
};
const acceptedActions = ['FINANCIAL_EVENT_CREATED', 'CARD_PURCHASE_CREATED', 'CARD_STATEMENT_PAID', 'BENEFIT_EVENT_CREATED', 'BENEFIT_EVENT_UPDATED'] as const;

async function run() {
  const guard = await prisma.operationIdentityKeyGuard.findUnique({
    where: { id: 'MEG-IDEMPOTENCY-V1' },
  });
  if (guard?.keyVersion !== config.operationIdentityKeyVersion ||
      guard.keyFingerprint !== operationIdentityKeyFingerprint()) {
    throw new Error('HISTORIC_RECOVERY_KEY_OR_SCHEMA_UNVERIFIED');
  }
  const verifiedChains = await verifiedBenefitUpdateAuditIds();
  let inspected = 0;
  let verified = 0;
  let alreadyProtected = 0;
  let missing = 0;
  let repaired = 0;
  let unverified = 0;
  let unsupported = 0;
  const planned = new Map<string, {workspaceId:string;keyVersion:number;identityDigest:string}>();
  const knownOperationByEntity = new Map<string, string>();
  const knownEntityByOperation = new Map<string, string>();
  let cursor: string | undefined;
  for (;;) {
    const rows = await prisma.auditLog.findMany({
      where: { metadata: { contains: 'operationId' } },
      take: 100,
      orderBy: { id: 'asc' },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: { id: true, action: true, entity: true, entityId: true, metadata: true, userId: true },
    });
    if (!rows.length) break;
    for (const row of rows) {
      inspected++;
      let data: AuditBody;
      try { data = JSON.parse(row.metadata || '{}') as AuditBody; }
      catch { unverified++; continue; }
      const operationId = data?.context?.operationId;
      const workspaceId = data?.context?.workspaceId;
      if (typeof operationId !== 'string' || !operationId.trim()) {
        if (row.action === 'BENEFIT_EVENT_UPDATED') unverified++;
        continue;
      }
      if (!acceptedActions.some(action => action === row.action)) {
        unsupported++;
        continue;
      }
      const expectedEntity = row.action === 'FINANCIAL_EVENT_CREATED' || row.action === 'BENEFIT_EVENT_CREATED' || row.action === 'BENEFIT_EVENT_UPDATED'
        ? 'FinancialEvent' : row.action === 'CARD_PURCHASE_CREATED'
          ? 'CardPurchase' : 'CreditCard';
      if (row.entity !== expectedEntity) { unverified++; continue; }
      if (typeof workspaceId !== 'string' || !workspaceId.trim()) {
        unverified++;
        continue;
      }
      let matched = false;
      let canonicalEntityId = row.entityId;
      if (row.action === 'FINANCIAL_EVENT_CREATED') {
        const event = await prisma.financialEvent.findUnique({
          where: { id: row.entityId },
          select: { id: true, workspaceId: true },
        });
        matched = event?.workspaceId === workspaceId &&
          data.after?.id === event.id &&
          data.after?.workspaceId === workspaceId;
      } else if (row.action === 'BENEFIT_EVENT_UPDATED' ||
                 (row.action === 'BENEFIT_EVENT_CREATED' && verifiedChains.eventsWithUpdates.has(row.entityId))) {
        matched = verifiedChains.verified.has(row.id);
      } else if (row.action === 'BENEFIT_EVENT_CREATED') {
        // Creation is verifiable only while its canonical amount and posted
        // ledger remain unchanged. Later edits require a separate audit chain.
        const [workspace, event] = await Promise.all([
          prisma.workspace.findUnique({where:{id:workspaceId},select:{ownerId:true}}),
          prisma.financialEvent.findUnique({where:{id:row.entityId},select:{
            id:true,workspaceId:true,userId:true,type:true,status:true,
            amount:true,accountId:true,paymentMethodId:true,archivedAt:true,
            account:{select:{type:true,userId:true}},
            paymentMethod:{select:{name:true,userId:true}},
            ledgerEntries:{select:{accountId:true,debit:true,credit:true}},
          }}),
        ]);
        const cents=Math.round(Number(event?.amount)*100);
        const expectedDirection=event?.type==='income'?'credit':event?.type==='expense'?'debit':null;
        const actualDirection=data.context?.benefitDirection;
        matched=Boolean(workspace && event && event.account && event.paymentMethod &&
          event.workspaceId===workspaceId && event.userId===workspace.ownerId &&
          event.account.userId===workspace.ownerId && event.paymentMethod.userId===workspace.ownerId &&
          String(event.account.type).toUpperCase()==='BENEFIT' &&
          String(event.paymentMethod.name).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase()==='VEROCARD' &&
          data.context?.contract==='benefit' && actualDirection===expectedDirection &&
          data.after?.id===event.id && data.after?.workspaceId===workspaceId &&
          data.after?.accountId===event.accountId &&
          data.after?.paymentMethodId===event.paymentMethodId &&
          data.after?.type===event.type && data.after?.status==='paid' &&
          event.status==='paid' && event.archivedAt===null &&
          Number.isSafeInteger(cents) && cents>0 &&
          Math.round(Number(data.after?.amount)*100)===cents &&
          event.ledgerEntries.some(row=>row.accountId===event.accountId &&
            Math.round(Number(event.type==='income'?row.debit:row.credit)*100)===cents &&
            Number(event.type==='income'?row.credit:row.debit)===0));
      } else if (row.action === 'CARD_PURCHASE_CREATED') {
        const purchase = await prisma.cardPurchase.findUnique({
          where: { id: row.entityId },
          select: { id: true, userId: true },
        });
        const workspace = await prisma.workspace.findUnique({
          where: { id: workspaceId }, select: { ownerId: true },
        });
        matched = Boolean(purchase && workspace &&
          purchase.userId === workspace.ownerId &&
          data.after?.id === purchase.id);
      } else if (row.action === 'CARD_STATEMENT_PAID') {
        // The audit entity is the card, but a card may have MANY distinct
        // statement payments. The canonical identity is the payment EVENT.
        const after = data.after;
        const paymentId = after?.eventId;
        const month = after?.month;
        const amountCents = Math.round(Number(after?.amount) * 100);
        if (typeof paymentId === 'string' && paymentId.length > 0 &&
            after?.financialEventId === paymentId &&
            typeof month === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(month) &&
            Number.isSafeInteger(amountCents) && amountCents > 0) {
          const [workspace, card, event] = await Promise.all([
            prisma.workspace.findUnique({where:{id:workspaceId},select:{ownerId:true}}),
            prisma.creditCard.findUnique({where:{id:row.entityId},select:{userId:true}}),
            prisma.financialEvent.findUnique({where:{id:paymentId},select:{
              id:true,workspaceId:true,userId:true,type:true,status:true,
              archivedAt:true,amount:true,accountId:true,
              ledgerEntries:{select:{accountId:true,credit:true,debit:true}},
            }}),
          ]);
          const ledgerConfirmed = event?.archivedAt != null ||
            (event?.status === 'paid' && event.ledgerEntries.some(entry =>
              entry.accountId === event.accountId &&
              Math.round(Number(entry.credit) * 100) === amountCents &&
              Number(entry.debit) === 0));
          matched = Boolean(workspace && card && event &&
            card.userId === workspace.ownerId &&
            event.workspaceId === workspaceId &&
            event.userId === workspace.ownerId &&
            event.type === 'expense' &&
            after?.account?.id === event.accountId &&
            data.context?.month === month &&
            Math.round(Number(event.amount) * 100) === amountCents &&
            ledgerConfirmed);
          canonicalEntityId = paymentId;
        }
      }
      if (!matched) { unverified++; continue; }
      const entityKey = row.action === 'BENEFIT_EVENT_UPDATED'
        ? row.action + ':' + row.id : row.action + ':' + canonicalEntityId;
      const scopedOperation = workspaceId + ':' + operationId;
      const prevOperation = knownOperationByEntity.get(entityKey);
      const prevEntity = knownEntityByOperation.get(scopedOperation);
      if ((prevOperation && prevOperation !== scopedOperation) ||
          (prevEntity && prevEntity !== entityKey)) {
        unverified++;
        continue;
      }
      knownOperationByEntity.set(entityKey, scopedOperation);
      knownEntityByOperation.set(scopedOperation, entityKey);
      const receipt = await prisma.cloudMutationReceipt.findUnique({
        where: { workspaceId_operationId: { workspaceId, operationId } },
        select: { mutationType: true, response: true },
      });
      const expectedType = row.action === 'FINANCIAL_EVENT_CREATED'
        ? 'FINANCIAL_EVENT_CREATE' : row.action === 'CARD_PURCHASE_CREATED'
          ? 'CARD_PURCHASE_CREATE' : row.action === 'BENEFIT_EVENT_CREATED'
            ? 'BENEFIT_EVENT_CREATE' : row.action === 'BENEFIT_EVENT_UPDATED'
              ? 'BENEFIT_EVENT_UPDATE' : 'CARD_STATEMENT_PAYMENT';
      const response = receipt?.response;
      const responseEntityId = row.action === 'CARD_STATEMENT_PAID'
        ? (response as { eventId?: unknown } | null)?.eventId
        : (response as { id?: unknown } | null)?.id;
      if (receipt && (receipt.mutationType !== expectedType ||
          !response || typeof response !== 'object' || Array.isArray(response) ||
          responseEntityId !== canonicalEntityId)) {
        unverified++;
        continue;
      }
      verified++;
      const identityDigest = consumedOperationDigest(workspaceId, operationId);
      const identity = {
        workspaceId,
        keyVersion: config.operationIdentityKeyVersion,
        identityDigest,
      };
      const existing = await prisma.consumedOperationIdentity.findUnique({
        where: { workspaceId_keyVersion_identityDigest: identity },
        select: { id: true },
      });
      if (existing) {
        alreadyProtected++;
        continue;
      }
      missing++;
      planned.set(scopedOperation, identity);
    }
    cursor = rows[rows.length - 1].id;
  }
  // Do not partially repair when any historical claim is ambiguous.
  if (apply && unverified === 0 && unsupported === 0 && planned.size) {
    // No partial backfill: every independently proven identity is committed
    // together, or none is. Large historical batches require explicit review.
    if (planned.size > 1000) throw new Error('HISTORIC_RECOVERY_BATCH_TOO_LARGE');
    await prisma.$transaction(async tx => {
      const guardTx = await tx.operationIdentityKeyGuard.findUniqueOrThrow({
        where: { id: 'MEG-IDEMPOTENCY-V1' },
      });
      if (guardTx.keyVersion !== config.operationIdentityKeyVersion ||
          guardTx.keyFingerprint !== operationIdentityKeyFingerprint()) {
        throw new Error('HISTORIC_RECOVERY_KEY_CHANGED');
      }
      for (const identity of planned.values()) {
        await tx.consumedOperationIdentity.upsert({
          where: { workspaceId_keyVersion_identityDigest: identity },
          create: identity,
          update: {},
        });
      }
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30000 });
    repaired = planned.size;
  }
  const report = {
    scope: 'QA_ONLY_VERIFIED_CANONICAL_AUDITS',
    action: apply ? 'REPAIR' : 'READ_ONLY',
    inspected, verified, alreadyProtected, missing, repaired, unverified, unsupported,
  };
  // Intentionally do not log operation IDs, digests, workspace IDs or user data.
  console.log(JSON.stringify(report));
  if (unverified || unsupported || (missing && !apply)) process.exitCode = 2;
}
run().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : 'UNKNOWN_HISTORIC_RECOVERY_FAILURE');
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());
