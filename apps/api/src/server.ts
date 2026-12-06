import Fastify from 'fastify';
import cors from '@fastify/cors';
import compress from '@fastify/compress';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { prisma } from '@meg/database';
import { config } from './config';
import { registerSecurityHeaders } from './security';
import { isAllowedOrigin, registerStage09PreviewGuard } from './cors';
import { registerAuth } from './plugins/auth';
import { authRoutes } from './modules/auth/routes';
import { financeRoutes } from './modules/finance/routes';
import { financeBulkMutationRoutes } from './modules/finance/event-bulk-routes';
import { financeCommitmentForecastRoutes } from './modules/finance/commitment-forecast-routes';
import { financeBenefitEventRoutes } from './modules/finance/benefit-event-routes';
import { receivableRoutes } from './modules/receivables/routes';
import { cardRoutes } from './modules/cards/routes';
import { cardManagementRoutes } from './modules/cards/management-routes';
import { cardStatementReopenRoutes } from './modules/cards/statement-reopen-routes';
import { cardStatementLifecycleRoutes } from './modules/cards/statement-lifecycle-routes';
import { migrateLegacyCardsForAllWorkspaces } from './modules/cards/service';
import { payableRoutes } from './modules/payables/routes';
import { materializeRecurringExpenses } from './modules/payables/service';
import { repairLegacyImportedEvents } from './modules/imports/repair';
import { appStateRoutes } from './modules/app-state/routes';
import { notificationRoutes } from './modules/notifications/routes';
import { advisorRoutes } from './modules/notifications/advisor-routes';
import { platformAdminRoutes } from './modules/platform-admin/routes';
import { ensureCommercialFoundation } from './modules/platform-admin/service';
import { integrationRoutes } from './modules/integrations/routes';
import { refreshCommercialBillingStatuses } from './modules/billing/service';
import { ensurePrimaryWorkspace } from './modules/workspaces/service';
import {
  activateNormalizationPrimary,
  getNormalizationRuntimeStatus,
  normalizationPreview,
  recordNormalizationRuntimeStatus,
} from './modules/app-state/normalization-migration';
import { reconcilePrimaryAppStateFromNormalized } from './modules/app-state/normalized-primary-writeback';
import { assertOperationIdentityReady } from './modules/app-state/operation-identity-ready';
import { purgeExpiredMutationReceipts } from './modules/app-state/operation-identity-cleanup';

// The unique identity registry is enforced in PostgreSQL. A duplicate receipt
// INSERT rolls back the entire financial transaction and is a permanent 409,
// never a retryable 500. Other HTTP errors keep Fastify-compatible semantics.
function isConsumedIdentityUniqueError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as { code?: string; meta?: { modelName?: string } };
  return e.code === 'P2002' && e.meta?.modelName === 'CloudMutationReceipt';
}

const app = Fastify({
  bodyLimit: 25 * 1024 * 1024,
  logger: {
    level: config.logLevel
  }
});

let dataRepair: { status: 'pending' | 'completed'; scanned: number; repaired: number; issues: number } = {
  status: 'pending', scanned: 0, repaired: 0, issues: 0
};

app.setErrorHandler((error, _request, reply) => {
  if (isConsumedIdentityUniqueError(error)) {
    return reply.status(409).send({ error: 'OPERATION_ID_REUSED', retryable: false });
  }
  const typedError = error instanceof Error ? error : new Error('UNKNOWN_API_ERROR');
  const possibleStatus = (typedError as Error & { statusCode?: unknown }).statusCode;
  const reportedStatus = typeof possibleStatus === 'number' ? possibleStatus : 500;
  const status = reportedStatus >= 400 && reportedStatus < 600 ? reportedStatus : 500;
  if (status >= 500) app.log.error(error, 'Unhandled API error');
  return reply.status(status).send({
    statusCode: status,
    error: status >= 500 ? 'Internal Server Error' : typedError.name,
    message: status >= 500 ? 'Internal Server Error' : typedError.message,
  });
});

registerSecurityHeaders(app);
registerStage09PreviewGuard(app);

await app.register(cors, {
  origin(origin, callback) {
    if (isAllowedOrigin(origin, config.corsOrigins)) {
      callback(null, true);
      return;
    }

    callback(new Error('Origin not allowed by CORS'), false);
  },
  credentials: true
});

// O estado financeiro pode conter milhares de lançamentos. A compressão reduz
// drasticamente o volume transferido para a web e para o aplicativo Android.
await app.register(compress, {
  global: true,
  threshold: 1024
});

if (!config.isProduction) {
  await app.register(swagger, {
    openapi: {
      info: {
        title: 'MEG Platform API',
        description: 'API da MEG Platform — Project Phoenix',
        version: '1.3.0'
      }
    }
  });

  await app.register(swaggerUi, {
    routePrefix: '/docs'
  });
}

await registerAuth(app);

app.get('/health', async (_request, reply) => {
  const normalization = getNormalizationRuntimeStatus();
  reply.header('Cache-Control', 'no-store');
  return {
    status: 'ok',
    financialReady: normalization.status === 'completed' && normalization.primary && normalization.reconciled,
  };
});

app.get('/ready', async (_request, reply) => {
  reply.header('Cache-Control', 'no-store');
  try {
    await prisma.$queryRaw`SELECT 1`;
    return { status: 'ready' };
  } catch (error) {
    app.log.error(error, 'Database readiness check failed');
    return reply.status(503).send({ status: 'unavailable' });
  }
});

await app.register(authRoutes, { prefix: '/auth' });
await app.register(financeRoutes, { prefix: '/finance' });
await app.register(financeBulkMutationRoutes, { prefix: '/finance' });
await app.register(financeCommitmentForecastRoutes, { prefix: '/finance' });
await app.register(financeBenefitEventRoutes, { prefix: '/finance' });
await app.register(receivableRoutes, { prefix: '/receivables' });
await app.register(cardRoutes, { prefix: '/cards' });
await app.register(cardStatementReopenRoutes, { prefix: '/cards' });
await app.register(cardStatementLifecycleRoutes, { prefix: '/cards' });
await app.register(cardManagementRoutes, { prefix: '/cards-management' });
await app.register(payableRoutes, { prefix: '/payables' });
await app.register(appStateRoutes, { prefix: '/app-state' });
await app.register(notificationRoutes, { prefix: '/notifications' });
await app.register(advisorRoutes, { prefix: '/notifications' });
await app.register(platformAdminRoutes, { prefix: '/platform-admin' });
await app.register(integrationRoutes, { prefix: '/integrations' });

const shutdown = async (signal: string) => {
  app.log.info({ signal }, 'Graceful shutdown started');
  await app.close();
  process.exit(0);
};

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

try {
  // Activated identity protection is required before ANY financial HTTP write.
  // A missing trigger or unexpectedly rotated HMAC key prevents startup.
  if (config.isProduction || process.env.MEG_OPERATION_IDENTITY_ENFORCE_QA === '1') {
    await assertOperationIdentityReady();
  }
  await app.listen({ port: config.port, host: config.host });
  // Abra a porta HTTP primeiro: health/login não devem esperar rotinas de
  // manutenção, principalmente depois de um cold start do plano gratuito.
  void Promise.all([
    ensureCommercialFoundation(),
    refreshCommercialBillingStatuses()
  ]).catch((error) => app.log.error(error, 'Background commercial maintenance failed'));

  async function runFinancialMaintenance(label: string) {
    const [recurring, cards] = await Promise.all([
      materializeRecurringExpenses(),
      migrateLegacyCardsForAllWorkspaces(),
    ]);
    if (label === 'startup' || recurring.processed || recurring.created || cards.created) {
      app.log.info({ recurring, cards, label }, 'Financial compatibility maintenance completed');
    }
  }

  void runFinancialMaintenance('startup')
    .catch((error) => app.log.error(error, 'Financial compatibility startup maintenance failed'));

  let financialMaintenanceRunning = false;
  const financialMaintenanceTimer = setInterval(() => {
    if (financialMaintenanceRunning) return;
    financialMaintenanceRunning = true;
    void runFinancialMaintenance('periodic')
      .catch((error) => app.log.error(error, 'Financial compatibility periodic maintenance failed'))
      .finally(() => { financialMaintenanceRunning = false; });
  }, 6 * 60 * 60 * 1000);
  financialMaintenanceTimer.unref();

  // The 45-day receipt-body window must actually be enforced. The durable
  // operation identity is stored separately and survives this cleanup.
  // Activation is mandatory in production and explicit in isolated QA only.
  if (config.isProduction || process.env.MEG_OPERATION_IDENTITY_ENFORCE_QA === '1') {
    let receiptSweepRunning = false;
    const sweepReceipts = async () => {
      if (receiptSweepRunning) return;
      receiptSweepRunning = true;
      try {
        // Bounded work to avoid monopolizing the API at cold start.
        const result = await purgeExpiredMutationReceipts(200);
        if (result.purged) app.log.info(result, 'Expired receipt bodies purged; identities retained');
      } catch (error) {
        app.log.error(error, 'Identity-protected receipt purge failed closed');
      } finally { receiptSweepRunning = false; }
    };
    void sweepReceipts();
    const receiptPurgeTimer = setInterval(() => void sweepReceipts(), 6 * 60 * 60 * 1000);
    receiptPurgeTimer.unref();
  }

  void ensurePrimaryWorkspace()
    .then(async (workspace) => {
      if (!workspace) return null;
      const startupPreview = await normalizationPreview(workspace.id, workspace.ownerId);
      if (startupPreview.primary) {
        await reconcilePrimaryAppStateFromNormalized(workspace.id);
      }
      let result: Awaited<ReturnType<typeof activateNormalizationPrimary>> | null = null;
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        try {
          result = await activateNormalizationPrimary(workspace.id, workspace.ownerId, { automatic: true });
          break;
        } catch (error) {
          const retryable = error instanceof Error && error.message === 'NORMALIZATION_REVISION_CONFLICT';
          if (!retryable || attempt === 3) throw error;
          await new Promise((resolve) => setTimeout(resolve, attempt * 500));
        }
      }
      if (!result) throw new Error('NORMALIZATION_ACTIVATION_EMPTY_RESULT');
      const blockedByRollback = Boolean('blockedByRollback' in result && result.blockedByRollback);
      recordNormalizationRuntimeStatus({
        status: blockedByRollback ? 'rollback-protected' : result.primary ? 'completed' : 'fallback',
        primary: result.primary,
        reconciled: result.reconciled,
        count: result.normalized.count,
        reason: blockedByRollback ? 'ADMIN_ROLLBACK' : result.primary ? null : 'NORMALIZED_PRIMARY_INACTIVE',
      });
      app.log.info({
        mode: result.mode,
        reconciled: result.reconciled,
        count: result.normalized.count,
        fingerprint: result.normalized.fingerprint,
        blockedByRollback,
      }, 'Normalized financial source startup check completed');
      return result;
    })
    .catch((error) => {
      recordNormalizationRuntimeStatus({ status: 'fallback', primary: false, reconciled: false, count: 0, reason: error instanceof Error ? error.message : 'NORMALIZATION_STARTUP_FAILED' });
      app.log.error(error, 'Normalized financial source remained on AppState fallback');
    });
  let normalizationAuditRunning = false;
  const normalizationAuditTimer = setInterval(() => {
    if (normalizationAuditRunning) return;
    normalizationAuditRunning = true;
    void ensurePrimaryWorkspace()
      .then(async (workspace) => {
        if (!workspace) throw new Error('NORMALIZATION_SOURCE_NOT_FOUND');
        const preview = await normalizationPreview(workspace.id, workspace.ownerId);
        if (preview.mode === 'app-state-rollback') {
          recordNormalizationRuntimeStatus({ status: 'rollback-protected', primary: false, reconciled: preview.reconciled, count: preview.normalized.count, reason: 'ADMIN_ROLLBACK' });
          return;
        }
        if (!preview.primary || !preview.reconciled) {
          recordNormalizationRuntimeStatus({ status: 'fallback', primary: false, reconciled: false, count: preview.normalized.count, reason: 'PERIODIC_RECONCILIATION_FAILED' });
          app.log.warn({ sourceCount: preview.source.validCount, normalizedCount: preview.normalized.count }, 'Periodic normalized financial source audit detected a divergence');
          return;
        }
        recordNormalizationRuntimeStatus({ status: 'completed', primary: true, reconciled: true, count: preview.normalized.count, reason: null });
      })
      .catch((error) => {
        recordNormalizationRuntimeStatus({ status: 'fallback', primary: false, reconciled: false, reason: error instanceof Error ? error.message : 'PERIODIC_NORMALIZATION_AUDIT_FAILED' });
        app.log.error(error, 'Periodic normalized financial source audit failed');
      })
      .finally(() => { normalizationAuditRunning = false; });
  }, 15 * 60 * 1000);
  normalizationAuditTimer.unref();
  if (config.runLegacyRepair) {
    void repairLegacyImportedEvents()
      .then((repairResult) => {
        dataRepair = { status: 'completed', ...repairResult };
        app.log.info(dataRepair, 'Optional legacy import repair completed');
      })
      .catch((error) => {
        app.log.error(error, 'Optional legacy import repair failed without stopping the API');
      });
  } else {
    dataRepair = { status: 'completed', scanned: 0, repaired: 0, issues: 0 };
    app.log.info('Legacy import repair disabled; simple cloud state is authoritative');
  }
} catch (error) {
  app.log.error(error);
  process.exit(1);
}
