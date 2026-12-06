import {stage10QaArchiveEnabled} from './stage10-qa-archive-gate';
import {isNormalizedPrimary} from '../app-state/normalization-migration';
import {assertWorkspaceWriteAccess} from '../platform-admin/service';
import {isMonetaryAccountType} from './financial-policy';
import { Prisma, prisma } from '@meg/database';
import { isConsumedOperationIdentity, mutationRequestHash, receiptCreateData } from '../app-state/mutation-receipt';
import { writeBackNormalizedEventsToAppState } from '../app-state/normalized-primary-writeback';
import { resolveWorkspaceContext } from '../workspaces/service';
import { recordFinancialAudit } from './audit';
import { financialAmountValues, enteredAmountFromStored } from './amount-sign';
import { assertActiveCatalogReferences } from './catalog-scope';
import { serializableFinancialTransaction } from './monetary-protection';
import { FinancialEventMutationError } from './event-mutation';
import { assertNoProtectedFinancialEventMutation } from './service';
import { assertA17GenericMutationAllowed, A17ReviewError } from './suspected-duplicates-review';
import { isBenefitPaymentMethod } from './financial-policy';
import { assertEventMutationsPreserveMonetaryBalance, FinancialBalanceMutationError } from './event-edit-balance';

type Tx = Prisma.TransactionClient;
type JsonRecord = Record<string, unknown>;

export type BulkLegacyTransactionPatch = {
  launchType?: string;
  situation?: string;
  account?: string;
  paymentMethod?: string;
  group?: string;
  category?: string;
  classification?: string;
  modality?: string;
  financialAccountId?: string;
  paymentMethodId?: string;
  categoryId?: string;
  incomeAmount?: number;
  expenseAmount?: number;
  amount?: number;
};

export type BulkEventChanges = {
  date?: string;
  description?: string;
  type?: 'income' | 'expense';
  status?: 'planned' | 'paid' | 'reconciled';
  amount?: number;
  notes?: string | null;
  accountId?: string | null;
  paymentMethodId?: string | null;
  categoryId?: string | null;
  legacy?: BulkLegacyTransactionPatch;
};

export type BulkEventUpdateInput = {
  ids: string[];
  changes: BulkEventChanges;
  expectedUpdatedAtById?: Record<string, string>;
  operationId: string;
};

export type BulkEventArchiveInput = {
  ids: string[];
  expectedUpdatedAtById?: Record<string, string>;
  operationId: string;
};

function isPosted(status: string) {
  return status === 'paid' || status === 'reconciled' || status === 'confirmed';
}

function replayResponse(response: unknown) {
  if (response && typeof response === 'object' && !Array.isArray(response)) {
    return { ...(response as Record<string, unknown>), idempotentReplay: true };
  }
  return response;
}

function isUniqueConflict(error: unknown) {
  return Boolean(error && typeof error === 'object' && 'code' in error && (error as { code?: string }).code === 'P2002');
}

function canonicalIds(ids: string[]) {
  return [...new Set(ids.map((id) => id.trim()).filter(Boolean))].sort();
}

function jsonRecord(value: unknown): JsonRecord {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : {};
}

function assertExpectedEventVersions(
  events: Array<{ id: string; updatedAt: Date }>,
  expectedUpdatedAtById?: Record<string, string>,
) {
  if (!expectedUpdatedAtById) return;
  for (const event of events) {
    const expected = expectedUpdatedAtById[event.id];
    if (!expected) continue;
    const current = event.updatedAt.toISOString();
    if (current !== expected) {
      throw new FinancialEventMutationError('FINANCIAL_EVENT_STALE_VERSION', {
        id: event.id,
        expectedUpdatedAt: expected,
        currentUpdatedAt: current,
      });
    }
  }
}

async function readEditableEvents(tx: Tx, userId: string, ids: string[]) {
  const events = await tx.financialEvent.findMany({
    where: { id: { in: ids }, userId, archivedAt: null },
    include: {
      account: true,
      category: true,
      paymentMethod: true,
      ledgerEntries: true,
      receipt: { select: { id: true } },
      payablePayment: { select: { id: true } },
    },
  });

  if (events.length !== ids.length) {
    const found = new Set(events.map((item) => item.id));
    throw new FinancialEventMutationError('FINANCIAL_EVENT_NOT_FOUND', {
      ids: ids.filter((id) => !found.has(id)),
    });
  }

  const linked = events.filter((event) => event.receipt || event.payablePayment).map((event) => event.id);
  if (linked.length) {
    throw new FinancialEventMutationError('FINANCIAL_EVENT_LINKED_DOMAIN', { ids: linked });
  }
  // Bulk endpoints must enforce the SAME domain boundaries as single edits.
  // Reject the whole batch before mutating any event or ledger entry.
  for (const event of events) {
    try {
      await assertA17GenericMutationAllowed(tx, event);
      await assertNoProtectedFinancialEventMutation(tx, event);
    } catch (error) {
      if (error instanceof A17ReviewError
        || (error instanceof Error && error.message === 'FINANCIAL_EVENT_LINKED_DOMAIN')) {
        throw new FinancialEventMutationError('FINANCIAL_EVENT_LINKED_DOMAIN', { ids: [event.id] });
      }
      throw error;
    }
  }

  return events;
}

async function rebuildLedgers(tx: Tx, eventIds: string[]) {
  await tx.ledgerEntry.deleteMany({ where: { eventId: { in: eventIds } } });
  const events = await tx.financialEvent.findMany({
    where: { id: { in: eventIds }, archivedAt: null },
    select: {
      id: true,
      date: true,
      accountId: true,
      status: true,
      amount: true,
      signedAmount: true,
      description: true,
    },
  });

  const posted = events.filter((event) => event.accountId && isPosted(event.status));
  if (!posted.length) return;

  await tx.ledgerEntry.createMany({
    data: posted.map((event) => ({
      eventId: event.id,
      date: event.date,
      accountId: event.accountId!,
      debit: Number(event.signedAmount) >= 0 ? Number(event.amount) : 0,
      credit: Number(event.signedAmount) < 0 ? Number(event.amount) : 0,
      memo: event.description,
    })),
  });
}

async function createReceipt(tx: Tx, input: {
  workspaceId: string;
  operationId: string;
  requestHash: string;
  mutationType: string;
  response: unknown;
}) {
  const state = await tx.appState.findUnique({
    where: { workspaceId: input.workspaceId },
    select: { revision: true },
  });
  await tx.cloudMutationReceipt.create({
    data: receiptCreateData({
      workspaceId: input.workspaceId,
      operationId: input.operationId,
      requestHash: input.requestHash,
      mutationType: input.mutationType,
      revision: state?.revision || 0,
      response: input.response,
    }),
  });
}

export async function updateFinancialEventsBulkProtected(userId: string, rawInput: BulkEventUpdateInput) {
  const ids = canonicalIds(rawInput.ids);
  const input = { ...rawInput, ids };
  const workspace = await resolveWorkspaceContext(userId);
  const dataOwnerId = workspace.workspace.ownerId;
  const requestHash = mutationRequestHash({ ids, changes: input.changes, expectedUpdatedAtById: input.expectedUpdatedAtById || null });

  try {
    return await serializableFinancialTransaction(async (tx) => {
      const previous = await tx.cloudMutationReceipt.findUnique({
        where: { workspaceId_operationId: { workspaceId: workspace.workspaceId, operationId: input.operationId } },
      });
      if (previous) {
        if (previous.requestHash !== requestHash) throw new FinancialEventMutationError('OPERATION_ID_REUSED');
        return replayResponse(previous.response);
      }

      try {
        await assertActiveCatalogReferences(tx, dataOwnerId, {
          accountId: input.changes.accountId,
          categoryId: input.changes.categoryId,
          paymentMethodId: input.changes.paymentMethodId,
        });
      } catch (error) {
        if (error instanceof Error && ['INVALID_ACCOUNT', 'INVALID_CATEGORY', 'INVALID_PAYMENT_METHOD'].includes(error.message)) {
          throw new FinancialEventMutationError(error.message);
        }
        throw error;
      }

      const before = await readEditableEvents(tx, dataOwnerId, ids);
      assertExpectedEventVersions(before, input.expectedUpdatedAtById);
      // The benefit writer alone may attach Verocard or a Benefit account.
      const [targetAccount, targetMethod] = await Promise.all([
        input.changes.accountId
          ? tx.account.findFirst({ where: { id: input.changes.accountId, userId: dataOwnerId }, select: { type: true } })
          : Promise.resolve(null),
        input.changes.paymentMethodId
          ? tx.paymentMethod.findFirst({ where: { id: input.changes.paymentMethodId, userId: dataOwnerId }, select: { name: true } })
          : Promise.resolve(null),
      ]);
      if (String(targetAccount?.type || '').toLowerCase() === 'benefit'
        || isBenefitPaymentMethod(targetMethod?.name)) {
        throw new FinancialEventMutationError('BENEFIT_CONTRACT_REQUIRED');
      }
      if (input.changes.status && !isPosted(input.changes.status)) {
        const paid = before.filter((event) => event.type === 'expense'
          && isPosted(event.status) && event.ledgerEntries.length > 0);
        if (paid.length) {
          throw new FinancialEventMutationError('FINANCIAL_EVENT_REVERSAL_REQUIRES_CANONICAL_WRITER', {
            ids: paid.map((event) => event.id),
          });
        }
      }
      const date = input.changes.date ? new Date(input.changes.date) : undefined;
      try {
        await assertEventMutationsPreserveMonetaryBalance(tx, dataOwnerId, before.map((event) => {
          const nextType = input.changes.type ?? event.type;
          const entered = input.changes.amount !== undefined
            ? input.changes.amount : enteredAmountFromStored(event.type, Number(event.signedAmount));
          return {
            before: event,
            after: {
              accountId: input.changes.accountId !== undefined ? input.changes.accountId : event.accountId,
              date: date ?? event.date,
              status: input.changes.status ?? event.status,
              signedAmount: financialAmountValues(nextType, entered).signedAmount,
              archivedAt: event.archivedAt,
            },
          };
        }));
      } catch (error) {
        if (error instanceof FinancialBalanceMutationError) {
          throw new FinancialEventMutationError(error.code, error.details);
        }
        throw error;
      }

      for (const event of before) {
        const nextType = input.changes.type || event.type;
        const amountChanged = input.changes.amount !== undefined || input.changes.type !== undefined;
        const enteredAmount = input.changes.amount !== undefined
          ? input.changes.amount
          : enteredAmountFromStored(event.type, Number(event.signedAmount));
        const amountValues = financialAmountValues(nextType, enteredAmount);
        const sourcePayload = input.changes.legacy
          ? { ...jsonRecord(event.sourcePayload), ...input.changes.legacy } as Prisma.InputJsonValue
          : undefined;

        await tx.financialEvent.update({
          where: { id: event.id },
          data: {
            date,
            competence: input.changes.date ? input.changes.date.slice(0, 7) : undefined,
            description: input.changes.description?.trim(),
            type: input.changes.type,
            status: input.changes.status,
            amount: amountChanged ? amountValues.amount : undefined,
            signedAmount: amountChanged ? amountValues.signedAmount : undefined,
            notes: input.changes.notes,
            accountId: input.changes.accountId,
            paymentMethodId: input.changes.paymentMethodId,
            categoryId: input.changes.categoryId,
            sourcePayload,
          },
        });
      }

      await rebuildLedgers(tx, ids);

      const afterBeforeMirror = await tx.financialEvent.findMany({
        where: { id: { in: ids } },
        include: { account: true, category: true, paymentMethod: true, ledgerEntries: true },
      });
      await writeBackNormalizedEventsToAppState(tx, workspace.workspaceId, afterBeforeMirror);

      const after = await tx.financialEvent.findMany({
        where: { id: { in: ids } },
        include: { account: true, category: true, paymentMethod: true, ledgerEntries: true },
      });
      const beforeById = new Map(before.map((event) => [event.id, event]));

      for (const event of after) {
        await recordFinancialAudit(tx, {
          actorId: userId,
          entity: 'FinancialEvent',
          entityId: event.id,
          action: 'FINANCIAL_EVENT_UPDATED',
          before: beforeById.get(event.id),
          after: event,
          context: {
            operationId: input.operationId,
            bulk: true,
            selectionSize: ids.length,
            changedFields: Object.keys(input.changes),
            workspaceId: workspace.workspaceId,
          },
        });
      }

      const response = {
        ids,
        updated: after.length,
        events: after,
        idempotentReplay: false,
      };
      await createReceipt(tx, {
        workspaceId: workspace.workspaceId,
        operationId: input.operationId,
        requestHash,
        mutationType: 'FINANCIAL_EVENT_BULK_UPDATE',
        response,
      });
      return response;
    });
  } catch (error) {
    if (isUniqueConflict(error)) {
      const previous = await prisma.cloudMutationReceipt.findUnique({
        where: { workspaceId_operationId: { workspaceId: workspace.workspaceId, operationId: input.operationId } },
      });
      if (previous) {
        if (previous.requestHash !== requestHash) throw new FinancialEventMutationError('OPERATION_ID_REUSED');
        return replayResponse(previous.response);
      }
    }
    throw error;
  }
}

export async function archiveFinancialEventsBulkProtected(userId: string, rawInput: BulkEventArchiveInput,qa?:{workspaceId:string;expectedRevision:number}) {
  const ids = canonicalIds(rawInput.ids);
  const input = { ...rawInput, ids };
  if(qa&&(!stage10QaArchiveEnabled()||ids.length!==1||!input.expectedUpdatedAtById?.[ids[0]]))
    throw new FinancialEventMutationError('QA_ARCHIVE_GATE_OR_SCOPE_INVALID');
  const workspace = await resolveWorkspaceContext(userId,qa?{allowLegacyBootstrap:false}:{});
  if(qa&&(qa.workspaceId!==workspace.workspaceId||workspace.membership.role!=='ADMIN'))
    throw new FinancialEventMutationError('QA_ARCHIVE_CONTEXT_INVALID');
  if(qa)await assertWorkspaceWriteAccess(workspace.workspaceId);
  const mutationType=qa?'STAGE10_QA_WEB_ARCHIVE':'FINANCIAL_EVENT_BULK_ARCHIVE';
  const dataOwnerId = workspace.workspace.ownerId;
  const requestHash = mutationRequestHash({ ids, archive: true, expectedUpdatedAtById: input.expectedUpdatedAtById || null,...(qa?{protocol:'meg-stage10-qa-archive-v1',workspaceId:qa.workspaceId,expectedRevision:qa.expectedRevision}:{}) });

  try {
    return await serializableFinancialTransaction(async (tx) => {
      if(qa&&!await tx.workspaceMember.findFirst({where:{workspaceId:qa.workspaceId,userId,role:'ADMIN',status:'ACTIVE',isActive:true,workspace:{isActive:true,ownerId:dataOwnerId}},select:{id:true}}))
        throw new FinancialEventMutationError('QA_ARCHIVE_CONTEXT_INVALID');
      const previous = await tx.cloudMutationReceipt.findUnique({
        where: { workspaceId_operationId: { workspaceId: workspace.workspaceId, operationId: input.operationId } },
      });
      if (previous) {
        if (previous.requestHash !== requestHash) throw new FinancialEventMutationError('OPERATION_ID_REUSED');
        if(qa){
          const audits=await tx.auditLog.findMany({where:{userId,entity:'FinancialEvent',entityId:ids[0],action:'FINANCIAL_EVENT_ARCHIVED',metadata:{contains:'"operationId":"'+input.operationId+'"'}},select:{metadata:true}});
          const valid=audits.some(row=>{try{const m=JSON.parse(row.metadata??'null'),c=m?.context;return c?.protocol==='meg-stage10-qa-archive-v1'&&c?.operationId===input.operationId&&c?.workspaceId===qa.workspaceId&&c?.expectedRevision===qa.expectedRevision&&m?.before?.updatedAt===input.expectedUpdatedAtById?.[ids[0]]&&m?.after?.archivedAt===jsonRecord(previous.response).archivedAt;}catch{return false;}});
          if(previous.mutationType!==mutationType||!valid)throw new FinancialEventMutationError('OPERATION_ID_REUSED');
        }
        return replayResponse(previous.response);
      }
      if(qa&&await isConsumedOperationIdentity(tx,qa.workspaceId,input.operationId))throw new FinancialEventMutationError('OPERATION_ID_REUSED');
      const before = await readEditableEvents(tx, dataOwnerId, ids);
      assertExpectedEventVersions(before, input.expectedUpdatedAtById);
      let qaStateRevision:number|undefined;
      if(qa){
        const state=await tx.appState.findUnique({where:{workspaceId:qa.workspaceId},select:{revision:true,state:true}});
        if(!state||!isNormalizedPrimary(state.state)||state.revision!==qa.expectedRevision)throw new FinancialEventMutationError('QA_ARCHIVE_REVISION_CONFLICT');
        const e=before[0],raw=jsonRecord(e.sourcePayload),rows=jsonRecord(state.state).transactions;
        const eligible=e.workspaceId===qa.workspaceId&&e.legacyTransactionId===e.id&&raw.id===e.id&&
          (e.type==='expense'&&raw.__megStage10QaSource==='web-monetary-create-v1'&&Number(e.signedAmount)<0&&['paid','planned'].includes(e.status)||
           e.type==='income'&&raw.__megStage10QaSource==='web-monetary-income-create-v1'&&Number(e.signedAmount)>0&&e.status==='paid')&&
          ((e.account&&isMonetaryAccountType(e.account.type))||(e.type==='expense'&&e.status==='planned'&&e.accountId===null&&e.account===null&&raw.financialAccountId===null))&&e.paymentMethod&&e.paymentMethod.type!=='credit'&&
          Array.isArray(rows)&&rows.filter(row=>jsonRecord(row).id===e.id).length===1&&
          (e.status==='planned'?e.ledgerEntries.length===0:e.ledgerEntries.length===1&&e.ledgerEntries[0].accountId===e.accountId&&
            e.ledgerEntries[0].date.getTime()===e.date.getTime()&&
            (e.type==='expense'?Number(e.ledgerEntries[0].debit)===0&&String(e.ledgerEntries[0].credit)===String(e.amount):Number(e.ledgerEntries[0].credit)===0&&String(e.ledgerEntries[0].debit)===String(e.amount)));
        if(!eligible||await tx.importedRow.findFirst({where:{eventId:e.id},select:{id:true}}))throw new FinancialEventMutationError('QA_ARCHIVE_DOMAIN_UNSUPPORTED');
        qaStateRevision=state.revision;
      }
      const archivedAt = new Date();
      try {
        await assertEventMutationsPreserveMonetaryBalance(tx, dataOwnerId,
          before.map((event) => ({
            before: event,
            after: {
              accountId: event.accountId, date: event.date,
              status: 'archived', signedAmount: event.signedAmount, archivedAt,
            },
          })));
      } catch (error) {
        if (error instanceof FinancialBalanceMutationError) {
          throw new FinancialEventMutationError(error.code, error.details);
        }
        throw error;
      }
      await tx.ledgerEntry.deleteMany({ where: { eventId: { in: ids } } });

      for (const event of before) {
        const after = await tx.financialEvent.update({
          where: { id: event.id },
          data: { status: 'archived', archivedAt },
        });
        await recordFinancialAudit(tx, {
          actorId: userId,
          entity: 'FinancialEvent',
          entityId: event.id,
          action: 'FINANCIAL_EVENT_ARCHIVED',
          before: event,
          after,
          context: {
            operationId: input.operationId,
            bulk: true,
            selectionSize: ids.length,
            workspaceId: workspace.workspaceId,
            ...(qa?{protocol:'meg-stage10-qa-archive-v1',expectedRevision:qa.expectedRevision}:{}),
          },
        });
      }

      const mirror=await writeBackNormalizedEventsToAppState(
        tx,
        workspace.workspaceId,
        [],
        before.map((event) => event.legacyTransactionId).filter((id): id is string => Boolean(id)),
      );

      if(qa&&(!mirror.active||!mirror.changed||mirror.revision!==qaStateRevision!+1))throw new FinancialEventMutationError('QA_ARCHIVE_MIRROR_NOT_CONFIRMED');
      const response = { ids, archived: ids.length, idempotentReplay: false,...(qa?{id:ids[0],workspaceId:qa.workspaceId,archivedAt:archivedAt.toISOString(),revision:mirror.revision}:{}) };
      await createReceipt(tx, {
        workspaceId: workspace.workspaceId,
        operationId: input.operationId,
        requestHash,
        mutationType,
        response,
      });
      return response;
    });
  } catch (error) {
    if (!qa&&isUniqueConflict(error)) {
      const previous = await prisma.cloudMutationReceipt.findUnique({
        where: { workspaceId_operationId: { workspaceId: workspace.workspaceId, operationId: input.operationId } },
      });
      if (previous) {
        if (previous.requestHash !== requestHash) throw new FinancialEventMutationError('OPERATION_ID_REUSED');
        return replayResponse(previous.response);
      }
    }
    throw error;
  }
}
