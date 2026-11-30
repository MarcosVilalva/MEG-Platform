import { Prisma } from '@meg/database';
import { cardInstallmentRemaining } from '../finance/card-statement-canonical';
import { legacyPurchasesForCard, legacyState } from './service';

type Tx = Prisma.TransactionClient;

/**
 * Shared invariant for BOTH card APIs. A card with unsettled installments
 * (including zero-value open installments) or open legacy purchases cannot
 * be hidden from the payment workflow.
 * Call inside a serializable financial transaction before soft-deactivation.
 */
export class CardOpenObligationsError extends Error {
  readonly code = 'CARD_HAS_OPEN_OBLIGATIONS';
  constructor(readonly details: {
    openInstallments: number;
    openLegacyPurchases: number;
    remainingAmount: number;
  }) {
    super('CARD_HAS_OPEN_OBLIGATIONS');
  }
}

export async function assertCardDeactivationAllowed(
  tx: Tx,
  ownerId: string,
  workspaceId: string,
  card: { id: string; name: string },
) {
  const [entries, appState] = await Promise.all([
    tx.cardInstallment.findMany({
      where: {
        status: 'open',
        purchase: { userId: ownerId, cardId: card.id, status: 'active' },
      },
      select: { id: true, amount: true, partialPaidAmount: true, status: true },
    }),
    tx.appState.findUnique({ where: { workspaceId }, select: { state: true } }),
  ]);
  const legacyOpen = legacyPurchasesForCard(card, legacyState(appState?.state))
    .filter((item) => item.legacyOpen);
  if (!entries.length && !legacyOpen.length) return;
  const cents = entries.reduce(
    (sum, entry) => sum + Math.round(cardInstallmentRemaining(entry) * 100), 0,
  ) + legacyOpen.reduce(
    (sum, item) => sum + Math.round(Number(item.totalAmount || 0) * 100), 0,
  );
  throw new CardOpenObligationsError({
    openInstallments: entries.length,
    openLegacyPurchases: legacyOpen.length,
    remainingAmount: cents / 100,
  });
}
