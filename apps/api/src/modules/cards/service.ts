import { Prisma, prisma } from '@meg/database';
import {cardPurchaseInstallmentRows} from './purchase-cycle-canonical';
import {cardCreateAuditMatches} from './stage10-qa-credit-operation';
import {isNormalizedPrimary} from '../app-state/normalization-migration';
import { isConsumedOperationIdentity, mutationRequestHash, receiptCreateData } from '../app-state/mutation-receipt';
import { recordFinancialAudit } from '../finance/audit';
import { buildCanonicalCardStatement, cardInstallmentRemaining, legacyCardStatementEffect } from '../finance/card-statement-canonical';
import {
  SEMANTIC_DUPLICATE_WINDOW_MS,
  findRecentCardPurchaseDuplicate,
  isFutureFinancialDay,
  isMonetaryAccountType,
  monetaryAccountBalanceAt,
  monetaryAccountDebitWindow,
  paymentBalanceDecision,
  serializableFinancialTransaction,
} from '../finance/monetary-protection';
import { resolveWorkspaceContext } from '../workspaces/service';
import { cardLimitDecision, cardLimitPolicyRows, effectiveCardLimitMode } from './card-limit-policy';

type LegacyCard = {
  paymentMethod?: unknown;
  issuer?: unknown;
  productName?: unknown;
  brand?: unknown;
  lastFour?: unknown;
  theme?: unknown;
  closingDay?: unknown;
  dueDay?: unknown;
  limit?: unknown;
  isActive?: unknown;
};
type LegacyTransaction = Record<string, unknown>;

export class CardDomainError extends Error {
  constructor(public code: string, public details?: Record<string, unknown>) {
    super(code);
  }
}

// A persisted receipt describes the original commit. A replay must report
// that the operation was reused without modifying the stored receipt or ledger.
function replayCardMutationResponse(response: unknown) {
  if (!response || typeof response !== 'object' || Array.isArray(response)) {
    throw new Error('INVALID_CARD_MUTATION_RECEIPT');
  }
  return { ...response, idempotentReplay: true };
}

function text(value: unknown) { return typeof value === 'string' ? value.trim() : ''; }
function number(value: unknown) { const parsed = Number(value); return Number.isFinite(parsed) ? parsed : 0; }
function key(value: unknown) { return text(value).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase(); }
export function legacyState(value: unknown) {
  const state = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const catalogs = state.catalogs && typeof state.catalogs === 'object' ? state.catalogs as Record<string, unknown> : {};
  return {
    cards: Array.isArray(catalogs.cards) ? catalogs.cards as LegacyCard[] : [],
    transactions: Array.isArray(state.transactions) ? state.transactions as LegacyTransaction[] : [],
  };
}

export async function sharedCardContext(userId: string, options: {allowLegacyBootstrap?:boolean}={}) {
  const context = await resolveWorkspaceContext(userId,options);
  const saved = await prisma.appState.findUnique({ where: { workspaceId: context.workspaceId }, select: { state: true } });
  return {
    workspaceId: context.workspaceId,
    ownerId: context.workspace.ownerId,
    legacy: legacyState(saved?.state),
  };
}

async function migrateLegacyCards(ownerId: string, cards: LegacyCard[]) {
  const current = await prisma.creditCard.findMany({ where: { userId: ownerId }, select: { name: true } });
  const existing = new Set(current.map((card) => key(card.name)));
  const valid = cards.filter((card) => card.isActive !== false && text(card.paymentMethod) && number(card.closingDay) >= 1 && number(card.dueDay) >= 1);
  let created = 0;
  for (const card of valid) {
    const name = text(card.productName) || text(card.paymentMethod);
    if (existing.has(key(name)) || existing.has(key(card.paymentMethod))) continue;
    await prisma.creditCard.create({ data: {
      userId: ownerId,
      name,
      issuer: text(card.issuer) || null,
      brand: text(card.brand) || null,
      lastFour: text(card.lastFour).replace(/\D/g, '').slice(-4) || null,
      creditLimit: Math.max(0, number(card.limit)),
      closingDay: Math.min(31, number(card.closingDay)),
      dueDay: Math.min(31, number(card.dueDay)),
      color: '#88796c',
    } });
    existing.add(key(name));
    created += 1;
  }
  return created;
}

export async function migrateLegacyCardsForAllWorkspaces() {
  const workspaces = await prisma.workspace.findMany({
    where: { isActive: true },
    select: { ownerId: true, appState: { select: { state: true } } },
  });
  let created = 0;
  for (const workspace of workspaces) {
    created += await migrateLegacyCards(workspace.ownerId, legacyState(workspace.appState?.state).cards);
  }
  return { scanned: workspaces.length, created };
}

export function legacyPurchasesForCard(card: { name: string }, legacy: ReturnType<typeof legacyState>) {
  const aliases = new Set([
    key(card.name),
    ...legacy.cards
      .filter((item) => key(item.productName) === key(card.name) || key(item.paymentMethod) === key(card.name))
      .map((item) => key(item.paymentMethod)),
  ]);
  return legacy.transactions.filter((item) => {
    const method = key(item.paymentMethod || item.account);
    const modality = key(item.modality);
    return aliases.has(method) && key(item.type) === 'EXPENSE' && (!modality || modality === 'CREDITO');
  }).map((item) => {
    const amount = legacyCardStatementEffect(item);
    const purchaseDate = text(item.purchaseDate || item.date);
    const statementDate = text(item.date || item.purchaseDate);
    const status = key(item.status || item.situation);
    return {
      id: `legacy-${text(item.id)}`,
      description: text(item.description) || 'Compra no cartão',
      totalAmount: amount,
      purchaseDate,
      statementDate,
      installments: number(item.installments || item.installmentQty) || 1,
      status: 'legacy',
      category: null,
      entries: [] as Array<never>,
      legacyOpen: !['PAID', 'PAGO', 'RECEIVED', 'RECEBIDO', 'RECONCILED', 'CONCILIADO'].includes(status),
    };
  });
}

export async function readCanonicalCardStatements(userId: string, cardId: string, months: string[]) {
  const shared = await sharedCardContext(userId);
  const uniqueMonths = [...new Set(months)].filter((month) => /^\d{4}-(0[1-9]|1[0-2])$/.test(month)).sort();
  if (!uniqueMonths.length) throw new CardDomainError('INVALID_STATEMENT_MONTHS');

  const first = uniqueMonths[0];
  const last = uniqueMonths[uniqueMonths.length - 1];
  const [firstYear, firstMonth] = first.split('-').map(Number);
  const [lastYear, lastMonth] = last.split('-').map(Number);
  const rangeStart = new Date(Date.UTC(firstYear, firstMonth - 1, 1));
  const rangeEnd = new Date(Date.UTC(lastYear, lastMonth, 1));

  const [card, events] = await Promise.all([
    prisma.creditCard.findFirst({
      where: { id: cardId, userId: shared.ownerId },
      include: {
        purchases: {
          where: { status: 'active' },
          include: { entries: true, category: true },
          orderBy: { purchaseDate: 'desc' },
        },
      },
    }),
    prisma.financialEvent.findMany({
      where: {
        userId: shared.ownerId,
        archivedAt: null,
        OR: [
          { date: { gte: rangeStart, lt: rangeEnd } },
          { competence: { in: uniqueMonths } },
        ],
      },
      orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
      include: { paymentMethod: true },
    }),
  ]);
  if (!card) throw new CardDomainError('CARD_NOT_FOUND');

  const aliases = new Set([
    key(card.name),
    ...shared.legacy.cards
      .filter((item) => key(item.productName) === key(card.name) || key(item.paymentMethod) === key(card.name))
      .flatMap((item) => [key(item.paymentMethod), key(item.productName)])
      .filter(Boolean),
  ]);

  const statements = uniqueMonths.map((month) => buildCanonicalCardStatement({
    month,
    closingDay: card.closingDay,
    dueDay: card.dueDay,
    aliases,
    events,
    purchases: card.purchases,
  }));

  return { card, statements };
}

export async function listCards(userId: string, month: string) {
  const shared = await sharedCardContext(userId);
  const [year, monthNumber] = month.split('-').map(Number);
  const monthStart = new Date(Date.UTC(year, monthNumber - 1, 1));
  const monthEnd = new Date(Date.UTC(year, monthNumber, 1));
  const [cards, events] = await Promise.all([
    prisma.creditCard.findMany({
      where: { userId: shared.ownerId, isActive: true },
      orderBy: { createdAt: 'asc' },
      include: {
        purchases: {
          where: { status: 'active' },
          include: { entries: true, category: true },
          orderBy: { purchaseDate: 'desc' },
        },
      },
    }),
    prisma.financialEvent.findMany({
      where: {
        userId: shared.ownerId,
        archivedAt: null,
        OR: [
          { date: { gte: monthStart, lt: monthEnd } },
          { competence: month },
        ],
      },
      orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
      include: { paymentMethod: true },
    }),
  ]);

  return cards.map((card) => {
    const aliases = new Set([
      key(card.name),
      ...shared.legacy.cards
        .filter((item) => key(item.productName) === key(card.name) || key(item.paymentMethod) === key(card.name))
        .flatMap((item) => [key(item.paymentMethod), key(item.productName)])
        .filter(Boolean),
    ]);
    const statement = buildCanonicalCardStatement({
      month,
      closingDay: card.closingDay,
      dueDay: card.dueDay,
      aliases,
      events,
      purchases: card.purchases,
    });

    const entries = card.purchases.flatMap((purchase) => purchase.entries);
    const legacyPurchases = legacyPurchasesForCard(card, shared.legacy);
    const legacyOpen = legacyPurchases.filter((item) => item.legacyOpen);
    const officialOpen = entries
      .reduce((sum, entry) => sum + Math.round(cardInstallmentRemaining(entry)*100), 0);
    const officialStatementOpen = entries
      .filter((entry) => entry.statementMonth === month)
      .reduce((sum, entry) => sum + Math.round(cardInstallmentRemaining(entry)*100), 0);
    const legacyOpenEffect = legacyOpen.reduce((sum, item) => sum + Math.round(Number(item.totalAmount || 0)*100), 0);
    const usedLimitCents = Math.max(0, officialOpen + legacyOpenEffect);
    const creditLimitCents = Math.round(Number(card.creditLimit)*100);
    const usedLimit = usedLimitCents/100;
    const periodLegacy = legacyPurchases.filter((item) => item.statementDate.startsWith(month));

    return {
      ...card,
      purchases: [...card.purchases, ...periodLegacy].sort((a, b) => String(b.purchaseDate).localeCompare(String(a.purchaseDate))),
      usedLimit,
      availableLimit: Math.min(creditLimitCents,creditLimitCents-usedLimitCents)/100,
      statementAmount: statement.netAmount,
      payableStatementAmount: Math.max(0, officialStatementOpen)/100,
      statementCreditBalance: statement.creditBalance,
      statement,
    };
  });
}


export async function enforceCardCreditLimitIncrease(
  tx: Prisma.TransactionClient,
  shared: {ownerId: string; workspaceId: string; legacy: ReturnType<typeof legacyState>},
  card: {id: string; name: string; creditLimit: Prisma.Decimal | number | string},
  increaseCents: number,
  allowOverLimit: boolean,
) {
  if (!Number.isSafeInteger(increaseCents) || increaseCents <= 0) throw new Error('INVALID_CARD_LIMIT_AMOUNT');
    // PT104: a mesma transacao serializavel protege a leitura de todo limite
    // comprometido por parcelas futuras e compras legadas em aberto.
    const [openEntries, controlRows] = await Promise.all([
      tx.cardInstallment.findMany({
        where: { purchase: { cardId: card.id, userId: shared.ownerId, status: 'active' }, status: 'open' },
      }),
      cardLimitPolicyRows(tx, shared.workspaceId, card.id),
    ]);
    const officialCents = openEntries.reduce(
      (sum, entry) => sum + Math.round(cardInstallmentRemaining(entry) * 100), 0,
    );
    const legacyCents = legacyPurchasesForCard(card, shared.legacy)
      .filter((purchase) => purchase.legacyOpen)
      .reduce((sum, purchase) => sum + Math.round(Number(purchase.totalAmount || 0) * 100), 0);
    const committedCents = Math.max(0, officialCents + legacyCents);
    const purchaseCents = increaseCents;
    const mode = effectiveCardLimitMode(controlRows, card.id);
    const decision = cardLimitDecision({
      creditLimitCents: Math.round(Number(card.creditLimit) * 100),
      committedCents,
      purchaseCents,
      mode,
      confirmedOverLimit: allowOverLimit === true,
    });
    if (!decision.allowed) {
      throw new CardDomainError(
        decision.requiresConfirmation ? 'CARD_LIMIT_CONFIRMATION_REQUIRED' : 'CARD_LIMIT_EXCEEDED',
        {
          cardId: card.id, mode,
          creditLimitCents: Math.round(Number(card.creditLimit) * 100),
          committedCents, availableCents: decision.availableCents,
          purchaseCents, excessCents: decision.excessCents,
          action: decision.requiresConfirmation
            ? 'CONFIRM_OVER_LIMIT_PURCHASE'
            : 'PAY_STATEMENT_OR_CORRECT_REGISTERED_LIMIT',
          message: decision.requiresConfirmation
            ? 'A compra excede o limite. Confirme explicitamente para registrar uma compra ja autorizada pelo emissor.'
            : 'O limite disponivel e insuficiente. Libere limite com pagamento confirmado da fatura ou corrija o limite cadastrado.',
        },
      );
    }


  return { decision, mode };
}

export async function createCardPurchaseProtected(userId: string, input: {
  cardId: string;
  categoryId?: string | null;
  description: string;
  notes?: string;
  totalAmount: number;
  purchaseDate: string;
  installments: number;
  operationId?: string;
  allowDuplicate?: boolean;
  allowOverLimit?: boolean;
}, qaContext?:{expectedWorkspaceId:string}) {
  const shared = await sharedCardContext(userId,qaContext?{allowLegacyBootstrap:false}:{});
  if(qaContext&&(!input.operationId||shared.workspaceId!==qaContext.expectedWorkspaceId))throw new CardDomainError('QA_CARD_CONTEXT_MISMATCH');
  const requestHash = input.operationId ? mutationRequestHash({ ...input, operationId: undefined, allowDuplicate: undefined }) : null;

  return serializableFinancialTransaction(async (tx) => {
    if(qaContext){
      const membership=await tx.workspaceMember.findFirst({
        where:{workspaceId:shared.workspaceId,userId,isActive:true,status:'ACTIVE',role:'ADMIN',
          workspace:{isActive:true,ownerId:shared.ownerId}},
        select:{id:true},
      });
      const state=await tx.appState.findUnique({where:{workspaceId:shared.workspaceId},select:{state:true}});
      if(!membership||!state||!isNormalizedPrimary(state.state))throw new CardDomainError('QA_CARD_CONTEXT_MISMATCH');
      const category=await tx.category.findFirst({
        where:{id:input.categoryId??'',isActive:true,type:'expense',OR:[{userId:shared.ownerId},{userId:null}]},
        select:{id:true},
      });
      if(!category)throw new CardDomainError('INVALID_CATEGORY');
    }
    if (input.operationId && requestHash) {
      const previous = await tx.cloudMutationReceipt.findUnique({
        where: { workspaceId_operationId: { workspaceId: shared.workspaceId, operationId: input.operationId } },
      });
      if (previous) {
        if (previous.requestHash !== requestHash) throw new CardDomainError('OPERATION_ID_REUSED');
        if(qaContext){
          const response=previous.response as {id?:unknown}|null;
          if(previous.mutationType!=='CARD_PURCHASE_CREATE'||typeof response?.id!=='string'
            ||!await cardCreateAuditMatches(tx,userId,shared.workspaceId,input.operationId,response.id))
            throw new CardDomainError('OPERATION_ID_REUSED');
        }
        return replayCardMutationResponse(previous.response);
      }
      if (await isConsumedOperationIdentity(tx, shared.workspaceId, input.operationId)) {
        throw new CardDomainError('OPERATION_ID_REUSED');
      }
    }

    const card = await tx.creditCard.findFirst({ where: { id: input.cardId, userId: shared.ownerId, isActive: true } });
    if (!card) throw new CardDomainError('INVALID_CARD');
    if (input.categoryId) {
      const category = await tx.category.findFirst({
        where: { id: input.categoryId, isActive: true, OR: [{ userId: shared.ownerId }, { userId: null }] },
      });
      if (!category) throw new CardDomainError('INVALID_CATEGORY');
    }

    const purchaseDate = new Date(input.purchaseDate);
    if (Number.isNaN(purchaseDate.getTime())) throw new CardDomainError('INVALID_PURCHASE_DATE');

    if (!input.allowDuplicate) {
      const duplicate = await findRecentCardPurchaseDuplicate(tx, {
        userId: shared.ownerId,
        cardId: card.id,
        categoryId: input.categoryId || null,
        description: input.description,
        totalAmount: input.totalAmount,
        purchaseDate: input.purchaseDate,
        installments: input.installments,
      });
      if (duplicate) {
        throw new CardDomainError('POSSIBLE_DUPLICATE', {
          duplicate,
          duplicateWindowSeconds: Math.round(SEMANTIC_DUPLICATE_WINDOW_MS / 1000),
        });
      }
    }

    const { decision, mode } = await enforceCardCreditLimitIncrease(
      tx, shared, card, Math.round(Number(input.totalAmount) * 100), input.allowOverLimit === true,
    );

    const projectedInstallments = cardPurchaseInstallmentRows({
      purchaseDate: input.purchaseDate,
      totalAmount: input.totalAmount,
      installments: input.installments,
      closingDay: card.closingDay,
    });

    const purchase = await tx.cardPurchase.create({
      data: {
        userId: shared.ownerId,
        cardId: card.id,
        categoryId: input.categoryId,
        description: input.description.trim(),
        ...(input.notes!==undefined?{notes:input.notes.trim()||null}:{}),
        totalAmount: input.totalAmount,
        purchaseDate,
        installments: input.installments,
        entries: {
          create: projectedInstallments,
        },
      },
      include: { entries: true, category: true },
    });

    await recordFinancialAudit(tx, {
      actorId: userId,
      entity: 'CardPurchase',
      entityId: purchase.id,
      action: 'CARD_PURCHASE_CREATED',
      before: null,
      after: purchase,
      context: {
        operationId: input.operationId ?? null,
        ownerId: shared.ownerId,
        workspaceId: shared.workspaceId,
        firstStatementMonth: projectedInstallments[0]?.statementMonth,
        duplicateOverride: Boolean(input.allowDuplicate),
        overLimitException: decision.confirmedException
          ? { mode, excessCents: decision.excessCents, availableCentsBefore: decision.availableCents }
          : null,
      },
    });

    const response = { ...purchase, idempotentReplay: false };
    if (input.operationId && requestHash) {
      const state = await tx.appState.findUnique({ where: { workspaceId: shared.workspaceId }, select: { revision: true } });
      await tx.cloudMutationReceipt.create({ data: receiptCreateData({
        workspaceId: shared.workspaceId,
        operationId: input.operationId,
        requestHash,
        mutationType: 'CARD_PURCHASE_CREATE',
        revision: state?.revision || 0,
        response,
      }) });
    }
    return response;
  });
}

export async function payCardStatementProtected(userId: string, cardId: string, month: string, input: {
  accountId?: string | null;
  paymentMethodId?: string | null;
  paidAt: string;
  amount?: number;
  operationId?: string;
}) {
  if (isFutureFinancialDay(input.paidAt)) throw new CardDomainError('FUTURE_PAYMENT_NOT_ALLOWED', { paidAt: input.paidAt.slice(0, 10) });
  const shared = await sharedCardContext(userId);
  const requestHash = input.operationId ? mutationRequestHash({ cardId, month, ...input, operationId: undefined }) : null;

  return serializableFinancialTransaction(async (tx) => {
    if (input.operationId && requestHash) {
      const previous = await tx.cloudMutationReceipt.findUnique({
        where: { workspaceId_operationId: { workspaceId: shared.workspaceId, operationId: input.operationId } },
      });
      if (previous) {
        if (previous.requestHash !== requestHash) throw new CardDomainError('OPERATION_ID_REUSED');
        return replayCardMutationResponse(previous.response);
      }
      if (await isConsumedOperationIdentity(tx, shared.workspaceId, input.operationId)) {
        throw new CardDomainError('OPERATION_ID_REUSED');
      }
    }

    const card = await tx.creditCard.findFirst({ where: { id: cardId, userId: shared.ownerId, isActive: true } });
    if (!card) throw new CardDomainError('CARD_NOT_FOUND');
    const account = input.accountId
      ? await tx.account.findFirst({
        where: { id: input.accountId, userId: shared.ownerId, isActive: true },
        select: { id: true, name: true, type: true, institution: true, openingBalance: true },
      })
      : null;
    if (!account) throw new CardDomainError('INVALID_ACCOUNT');
    if (!isMonetaryAccountType(account.type)) {
      throw new CardDomainError('ACCOUNT_NOT_MONETARY', { accountId: account.id, accountType: account.type });
    }
    const paymentMethod = input.paymentMethodId
      ? await tx.paymentMethod.findFirst({
        where: { id: input.paymentMethodId, userId: shared.ownerId, isActive: true },
        select: { id: true, name: true, type: true },
      })
      : null;
    if (input.paymentMethodId && !paymentMethod) throw new CardDomainError('INVALID_PAYMENT_METHOD');
    if (paymentMethod && key(paymentMethod.type) === 'CREDIT') {
      throw new CardDomainError('INVALID_PAYMENT_METHOD', {
        paymentMethodId: paymentMethod.id,
        reason: 'CREDIT_METHOD_NOT_ALLOWED_FOR_STATEMENT_PAYMENT',
      });
    }
    const sourceCardMethods = new Set([
      key(card.name),
      ...shared.legacy.cards
        .filter((item) => key(item.productName) === key(card.name) || key(item.paymentMethod) === key(card.name))
        .flatMap((item) => [key(item.paymentMethod), key(item.productName)])
        .filter(Boolean),
    ]);
    if (paymentMethod && sourceCardMethods.has(key(paymentMethod.name))) {
      throw new CardDomainError('INVALID_PAYMENT_METHOD', {
        paymentMethodId: paymentMethod.id,
        reason: 'SOURCE_CARD_METHOD_NOT_ALLOWED_FOR_STATEMENT_PAYMENT',
      });
    }

    const entries = await tx.cardInstallment.findMany({
      where: { purchase: { cardId: card.id, userId: shared.ownerId, status: 'active' }, statementMonth: month, status: 'open' },
      orderBy: [{ createdAt: 'asc' }, { purchaseId: 'asc' }, { number: 'asc' }],
    });
    if (!entries.length) throw new CardDomainError('EMPTY_STATEMENT');

    const openAmount = Math.round(entries.reduce((sum, entry) => sum + cardInstallmentRemaining(entry), 0) * 100) / 100;
    const amount = input.amount === undefined ? openAmount : Math.round(Number(input.amount) * 100) / 100;
    if (!Number.isFinite(openAmount) || openAmount <= 0 || !Number.isFinite(amount) || amount <= 0) {
      throw new CardDomainError('CARD_STATEMENT_NOT_PAYABLE', { cardId, month, openAmount, requestedAmount: input.amount ?? null });
    }
    if (Math.round(amount * 100) > Math.round(openAmount * 100)) {
      throw new CardDomainError('AMOUNT_EXCEEDS_OPEN_STATEMENT', { cardId, month, requested: amount, open: openAmount });
    }

    const available = await monetaryAccountBalanceAt(tx, shared.ownerId, account, input.paidAt);
    const protection = paymentBalanceDecision(available, amount);
    if (!protection.allowed) throw new CardDomainError('INSUFFICIENT_MONETARY_BALANCE', { ...protection, accountId: account.id, accountName: account.name, at: input.paidAt.slice(0, 10) });

    // PT98: a backdated statement payment must also preserve every later
    // posted-day balance. Use the same central monetary rule as settlement.
    const paymentCents = Math.round(amount * 100);
    if (!Number.isSafeInteger(paymentCents) || paymentCents <= 0) {
      throw new CardDomainError('CARD_STATEMENT_NOT_PAYABLE');
    }
    let timeline: Awaited<ReturnType<typeof monetaryAccountDebitWindow>>;
    try {
      timeline = await monetaryAccountDebitWindow(tx, shared.ownerId, account, input.paidAt, paymentCents);
    } catch (error) {
      if (error instanceof Error && error.message === 'ACCOUNT_BALANCE_WINDOW_TOO_LARGE') {
        throw new CardDomainError('ACCOUNT_BALANCE_WINDOW_TOO_LARGE');
      }
      throw error;
    }
    if (!timeline.allowed) {
      throw new CardDomainError('INSUFFICIENT_MONETARY_BALANCE', {
        ...protection, accountId: account.id, accountName: account.name,
        at: input.paidAt.slice(0, 10), insufficientDay: timeline.insufficientDay,
      });
    }

    const paidAt = new Date(`${input.paidAt.slice(0, 10)}T12:00:00.000Z`);
    let remainingPaymentCents = Math.round(amount * 100);
    const allocations: Array<{
      installmentId: string;
      purchaseId: string;
      number: number;
      allocated: number;
      closed: boolean;
      partialPaidBefore: number;
      partialPaidAfter: number;
    }> = [];

    for (const entry of entries) {
      if (remainingPaymentCents <= 0) break;
      const entryRemainingCents = Math.round(cardInstallmentRemaining(entry) * 100);
      if (entryRemainingCents <= 0) continue;

      const allocatedCents = Math.min(entryRemainingCents, remainingPaymentCents);
      const partialBeforeCents = Math.max(0, Math.round(Number(entry.partialPaidAmount || 0) * 100));
      const closes = allocatedCents === entryRemainingCents;
      const partialAfterCents = closes ? partialBeforeCents : partialBeforeCents + allocatedCents;
      const updated = await tx.cardInstallment.updateMany({
        where: { id: entry.id, status: 'open', partialPaidAmount: entry.partialPaidAmount },
        data: closes
          ? { status: 'paid', paidAt }
          : { partialPaidAmount: partialAfterCents / 100, paidAt: null },
      });
      if (updated.count !== 1) {
        throw new CardDomainError('STATEMENT_CHANGED_RETRY', {
          installmentId: entry.id,
          expectedPartialPaidAmount: Number(entry.partialPaidAmount || 0),
        });
      }

      allocations.push({
        installmentId: entry.id,
        purchaseId: entry.purchaseId,
        number: entry.number,
        allocated: allocatedCents / 100,
        closed: closes,
        partialPaidBefore: partialBeforeCents / 100,
        partialPaidAfter: partialAfterCents / 100,
      });
      remainingPaymentCents -= allocatedCents;
    }

    if (remainingPaymentCents !== 0) {
      throw new CardDomainError('STATEMENT_CHANGED_RETRY', { remainingPayment: remainingPaymentCents / 100 });
    }

    const remainingStatementAmount = Math.round((openAmount - amount) * 100) / 100;

    const event = await tx.financialEvent.create({ data: {
      userId: shared.ownerId,
      workspaceId: shared.workspaceId,
      description: `Fatura ${card.name} ${month}`,
      type: 'expense',
      status: 'paid',
      date: paidAt,
      competence: input.paidAt.slice(0, 7),
      amount,
      signedAmount: -amount,
      accountId: account.id,
      paymentMethodId: paymentMethod?.id,
    } });

    await tx.ledgerEntry.create({
      data: {
        eventId: event.id,
        date: paidAt,
        accountId: account.id,
        debit: 0,
        credit: amount,
        memo: event.description,
      },
    });

    const response = {
      paid: remainingStatementAmount === 0,
      partial: remainingStatementAmount > 0,
      amount,
      remainingStatementAmount,
      limitReleased: amount,
      eventId: event.id,
      protection: { monetary: true, ...protection, accountId: account.id, at: input.paidAt.slice(0, 10) },
      idempotentReplay: false,
    };

    await recordFinancialAudit(tx, {
      actorId: userId,
      entity: 'CreditCard',
      entityId: card.id,
      action: 'CARD_STATEMENT_PAID',
      before: { card, statementMonth: month, openEntries: entries },
      after: {
        month,
        statementMonth: month,
        installmentIds: allocations.map((item) => item.installmentId),
        paidEntryIds: allocations.filter((item) => item.closed).map((item) => item.installmentId),
        partiallyPaidEntryIds: allocations.filter((item) => !item.closed).map((item) => item.installmentId),
        allocations,
        paidAt: input.paidAt,
        amount,
        remainingStatementAmount,
        eventId: event.id,
        financialEventId: event.id,
        account,
        paymentMethod,
      },
      context: {
        protection: response.protection,
        operationId: input.operationId ?? null,
        ownerId: shared.ownerId,
        workspaceId: shared.workspaceId,
        month,
      }
    });

    if (input.operationId && requestHash) {
      const state = await tx.appState.findUnique({ where: { workspaceId: shared.workspaceId }, select: { revision: true } });
      await tx.cloudMutationReceipt.create({ data: receiptCreateData({
        workspaceId: shared.workspaceId,
        operationId: input.operationId,
        requestHash,
        mutationType: 'CARD_STATEMENT_PAYMENT',
        revision: state?.revision || 0,
        response,
      }) });
    }
    return response;
  });
}
