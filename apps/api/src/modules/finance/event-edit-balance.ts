import { Prisma } from '@meg/database';
import {
  isMonetaryAccountType,
  isPostedFinancialStatus,
  monetaryAccountBalanceAt,
} from './monetary-protection';

type Tx = Prisma.TransactionClient;
type Amount = Prisma.Decimal | number | string;

export type BalanceEventVersion = {
  accountId: string | null;
  date: Date;
  status: string;
  signedAmount: Amount;
  archivedAt: Date | null;
};

export class FinancialBalanceMutationError extends Error {
  constructor(
    readonly code: 'INSUFFICIENT_ACCOUNT_BALANCE' | 'ACCOUNT_BALANCE_WINDOW_TOO_LARGE',
    readonly details?: { accountId?: string; insufficientDay?: string },
  ) {
    super(code);
  }
}

function day(date: Date) {
  const iso = date.toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) throw new Error('INVALID_FINANCIAL_DATE');
  return iso;
}

function cents(value: Amount) {
  const amount = Math.round(Number(value) * 100);
  if (!Number.isSafeInteger(amount)) throw new Error('INVALID_FINANCIAL_AMOUNT');
  return amount;
}

function posted(event: BalanceEventVersion) {
  return !event.archivedAt && isPostedFinancialStatus(event.status);
}

/**
 * Validate proposed generic mutations BEFORE they are committed, using the
 * same account balance authority as the canonical payment writer.
 *
 * Each delta is applied on its own effective day. Checking every subsequent
 * posted day protects against backdated edits, disappearing historical income,
 * account moves, and a batch of individually affordable but jointly
 * unaffordable edits. Everything runs in the caller's SERIALIZABLE transaction.
 */
export async function assertEventMutationsPreserveMonetaryBalance(
  tx: Tx,
  ownerId: string,
  changes: readonly { before: BalanceEventVersion; after: BalanceEventVersion }[],
) {
  if (!changes.length) return;
  const ids = [...new Set(changes.flatMap(({ before, after }) =>
    [before.accountId, after.accountId].filter((id): id is string => Boolean(id))))];
  if (!ids.length) return;
  const accounts = await tx.account.findMany({
    where: { userId: ownerId, id: { in: ids } },
    select: { id: true, type: true, openingBalance: true },
  });

  let checkedDays = 0;
  for (const account of accounts) {
    if (!isMonetaryAccountType(account.type)) continue;
    const adjustments = new Map<string, number>();
    const adjust = (date: Date, amount: number) => {
      const key = day(date);
      adjustments.set(key, (adjustments.get(key) || 0) + amount);
    };
    for (const { before, after } of changes) {
      if (before.accountId === account.id && posted(before)) {
        adjust(before.date, -cents(before.signedAmount));
      }
      if (after.accountId === account.id && posted(after)) {
        adjust(after.date, cents(after.signedAmount));
      }
    }
    for (const [key, value] of adjustments) if (value === 0) adjustments.delete(key);
    if (!adjustments.size) continue;

    const earliest = [...adjustments.keys()].sort()[0];
    const existing = await tx.financialEvent.findMany({
      where: {
        userId: ownerId, accountId: account.id, archivedAt: null,
        status: { in: ['paid', 'reconciled', 'confirmed'] },
        date: { gte: new Date(earliest + 'T00:00:00.000Z') },
      },
      select: { date: true, signedAmount: true },
      orderBy: { date: 'asc' },
      take: 10001,
    });
    if (existing.length > 10000) {
      throw new FinancialBalanceMutationError('ACCOUNT_BALANCE_WINDOW_TOO_LARGE');
    }

    const existingByDay = new Map<string, number>();
    for (const row of existing) {
      const key = day(row.date);
      existingByDay.set(key, (existingByDay.get(key) || 0) + cents(row.signedAmount));
    }
    const futureDays = [...new Set([...existingByDay.keys(), ...adjustments.keys()])].sort();
    checkedDays += futureDays.length;
    if (checkedDays > 250) {
      throw new FinancialBalanceMutationError('ACCOUNT_BALANCE_WINDOW_TOO_LARGE');
    }

    const previous = new Date(new Date(earliest + 'T00:00:00.000Z').getTime() - 86400000);
    if (Number.isNaN(previous.getTime())) throw new Error('INVALID_FINANCIAL_DATE');
    let priorCents = cents(await monetaryAccountBalanceAt(
      tx, ownerId, account, day(previous),
    ));
    let cumulativeAdjustment = 0;
    for (const key of futureDays) {
      priorCents += existingByDay.get(key) || 0;
      cumulativeAdjustment += adjustments.get(key) || 0;
      // An already-invalid legacy account may be repaired by a positive
      // adjustment. Never allow the proposed mutation to worsen its deficit.
      if (cumulativeAdjustment < 0 && priorCents + cumulativeAdjustment < 0) {
        throw new FinancialBalanceMutationError('INSUFFICIENT_ACCOUNT_BALANCE', {
          accountId: account.id,
          insufficientDay: key,
        });
      }
    }
  }
}
