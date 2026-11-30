import { Prisma, prisma } from '@meg/database';
import { legacyOpeningBalanceFallbackTotal } from './opening-balance';
import { resolveWorkspaceContext } from '../workspaces/service';
import { isBenefitFinancialEvent, isPostedFinancialStatus } from './monetary-protection';

function normalizeText(value: unknown) {
  return String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().trim();
}

function normalizedSource(rawData: unknown) {
  if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) return null;
  return new Map(Object.entries(rawData as Record<string, unknown>).map(([key, value]) => [normalizeText(key).replace(/[^A-Z0-9]/g, ''), value]));
}

function sourceDetails(...rawSources: unknown[]) {
  const sources = rawSources.map(normalizedSource).filter((source): source is Map<string, unknown> => Boolean(source));
  if (!sources.length) return null;

  const read = (...keys: string[]) => {
    for (const source of sources) {
      for (const key of keys) {
        const value = source.get(key);
        if (value !== null && value !== undefined && String(value).trim()) return String(value).trim();
      }
    }
    return '';
  };

  return {
    weekday: read('WEEKDAY', 'DIASEMANA'),
    launchType: read('LAUNCHTYPE', 'TPLANCAMENTO', 'TIPOLANCAMENTO'),
    expenseClass: read('EXPENSECLASS', 'CLASSIFICATION', 'CLASSIFICACAODADESPESA', 'CLASSIFICAODADESPESA'),
    group: read('GROUP', 'GRUPO', 'CATEGORY'),
    paymentMethod: read('PAYMENTMETHOD', 'FORMADEPAGAMENTO', 'ACCOUNT'),
    situation: read('SITUATION', 'SITUACAO', 'STATUS'),
    modality: read('MODALITY', 'MODALIDADE', 'MODADLIDADE'),
    observations: read('OBSERVATIONS', 'OBSERVACOES', 'NOTES')
  };
}

function monthRange(month: string) {
  const [year, monthNumber] = month.split('-').map(Number);
  return {
    start: new Date(Date.UTC(year, monthNumber - 1, 1)),
    end: new Date(Date.UTC(year, monthNumber, 1))
  };
}

function round(value: number) {
  return Math.round(value * 100) / 100;
}

export async function listPhoenixFinancialEventsForMonth(userId: string, month: string) {
  const { start, end } = monthRange(month);
  const context = await resolveWorkspaceContext(userId);
  const dataOwnerId = context.workspace.ownerId;
  const items = await prisma.financialEvent.findMany({
    where: { userId: dataOwnerId, archivedAt: null, date: { gte: start, lt: end } },
    orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
    include: {
      account: true,
      category: true,
      paymentMethod: true,
      importedRow: { select: { rowNumber: true, rawData: true } }
    }
  });

  const mapped = items.map((item) => ({
    ...item,
    sourceRowNumber: item.importedRow?.rowNumber ?? null,
    sourceDetails: sourceDetails(item.sourcePayload, item.importedRow?.rawData),
    importedRow: undefined
  }));

  return { items: mapped, total: mapped.length, page: 1, pageSize: mapped.length };
}

export async function getPhoenixBenefitSummary(userId: string, month: string) {
  const { start, end } = monthRange(month);
  const context = await resolveWorkspaceContext(userId);
  const dataOwnerId = context.workspace.ownerId;
  const [openingBalance, allEvents, monthEvents] = await prisma.$transaction(async (tx) => Promise.all([
    // A catalog opening event replaces the account field. Do not sum both.
    legacyOpeningBalanceFallbackTotal(tx, dataOwnerId, ['benefit']),
    tx.financialEvent.findMany({
      where: { userId: dataOwnerId, archivedAt: null, date: { lt: end } },
      select: {
        description: true,
        type: true,
        status: true,
        signedAmount: true,
        account: { select: { type: true } },
        paymentMethod: { select: { name: true } }
      }
    }),
    tx.financialEvent.findMany({
      where: { userId: dataOwnerId, archivedAt: null, date: { gte: start, lt: end } },
      select: {
        description: true,
        type: true,
        status: true,
        signedAmount: true,
        account: { select: { type: true } },
        paymentMethod: { select: { name: true } }
      }
    })
  ]), { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  const realized = allEvents.filter((event) => isBenefitFinancialEvent(event) && isPostedFinancialStatus(event.status));
  const realizedMonth = monthEvents.filter((event) => isBenefitFinancialEvent(event) && isPostedFinancialStatus(event.status));
  const balance = realized.reduce((sum, event) => sum + Number(event.signedAmount), openingBalance);
  const credits = realizedMonth.reduce((sum, event) => sum + Math.max(0, Number(event.signedAmount)), 0);
  const used = realizedMonth.reduce((sum, event) => sum + Math.max(0, -Number(event.signedAmount)), 0);

  return {
    month,
    balance: round(balance),
    credits: round(credits),
    used: round(used)
  };
}
