import { appendTransactionActivities } from './activity-log-core.js';
import {
  applyTransactionOperations,
  buildTransactionOperations,
  hasTransactionOperations,
  mergeTransactionOutbox,
  normalizeTransactionOutbox,
  verifyMutationConfirmation,
  samePersistedValue,
  verifyTransactionOperations,
} from './cloud-write-ahead-core.js';
import {
  changedStateProperties,
  matchesStateProperties,
  stateProperties,
} from './cloud-state-properties-core.js';
import { installCloudMutationGuard } from './cloud-mutation-guard.js';
import {
  emptyStateOutbox,
  emptyTransactionOutbox,
  normalizeStateOutbox,
  reconcileStateOutboxes,
  reconcileTransactionOutboxes,
} from './durable-outbox-core.js';
import {
  deleteDurableOutboxIfGeneration,
  deleteDurableOutboxIfIdentity,
  protectDurableOutbox,
  readDurableOutbox,
  readDurableOutboxStrict,
  qaTransactionResolutionKey,
  archiveQaResolvedTransactionOutbox,
} from './durable-outbox-store.js';
import { decideLegacyOutboxRejection } from './cloud-outbox-conflict-policy.js';
import './activity-history.js';
import {stage10QaLegacyResolutionRequested,stage10QaLegacyResolutionEnabled,
  planArchivedOutboxResolution,resolutionConfirmationText} from './stage10-legacy-outbox-resolution-qa.js';

const STATE_KEY = 'meg-financas-state-v4-paid-fixes';
const REVISION_KEY = 'meg-cloud-revision-v1';
const ACCESS_KEY = 'meg-access-token';
const OUTBOX_KEY = 'meg-cloud-transaction-outbox-v1';
const OUTBOX_RECOVERY_KEY = 'meg-cloud-transaction-outbox-recovery-v1';
const OUTBOX_CONFLICT_KEY = 'meg-cloud-transaction-outbox-conflict-v1';
const OUTBOX_CONFLICT_KIND = 'transactions-conflict';
const STATE_OUTBOX_KEY = 'meg-cloud-state-properties-outbox-v1';
const STATE_OUTBOX_CONFLICT_KEY = 'meg-cloud-state-properties-outbox-conflict-v1';
const STATE_OUTBOX_CONFLICT_KIND = 'state-properties-conflict';
const ACTIVITY_MIGRATION_KEY = 'meg-cloud-activity-outbox-migrated-v1';
const API_URL = import.meta.env?.VITE_API_URL || 'http://localhost:3333';
const FAILURE_NOTICE_INTERVAL_MS = 30_000;
const OUTBOX_RETRY_MS = 2_000;

let pendingImmediateState = null;
let immediateSaveRunning = false;
let outboxReplayRunning = false;
let lastFailureNoticeAt = 0;
let outboxRetryTimer = null;
let persistenceBlocker = null;
let publishingConfirmedState = false;
let durableHydrationRunning = true;
let durableStorageUnavailable = false;
let durableWriteBarrier = Promise.resolve();
let durableWriteFailure = null;
let unpersistedOutboxConflict = null;
let unpersistedStateOutboxConflict = null;
const qaRecoveryRequested=stage10QaLegacyResolutionRequested();
let qaLeaseActive=!qaRecoveryRequested;
let qaResolutionRunning=false;
let qaResolutionRestartRequired=false;
// Recovery-only QA: only one participating tab may access the legacy writers.
// No lease => no local financial mutation or network replay.
const qaLeaseReady=qaRecoveryRequested?new Promise(resolve=>{
  if(!stage10QaLegacyResolutionEnabled()||!globalThis.navigator?.locks){resolve(false);return;}
  navigator.locks.request('meg-stage10-legacy-recovery-exclusive-v1',{mode:'exclusive',ifAvailable:true},lock=>{
    if(!lock){resolve(false);return;}
    qaLeaseActive=true;resolve(true);
    return new Promise(()=>{}); // released when this disposable page closes
  }).catch(()=>resolve(false));
}):Promise.resolve(true);

function qaFinancialWriteAllowed(){
  return !qaRecoveryRequested||(qaLeaseActive&&!qaResolutionRunning&&!qaResolutionRestartRequired);
}

async function recoverQaResolvedMirror(){
  const rawPending=localStorage.getItem(OUTBOX_KEY);
  const rawMarker=localStorage.getItem(OUTBOX_CONFLICT_KEY);
  const pending=parseJson(rawPending), marker=parseJson(rawMarker);
  const operationId=pending?.operationId||marker?.operationId;
  if(!operationId)return false;
  const archived=await readDurableOutboxStrict(qaTransactionResolutionKey(operationId));
  if(!archived)return false;
  if(archived.protocol!=='meg-qa-legacy-outbox-resolution-v1'||archived.userConfirmed!==true
    ||archived.kind!=='explicit-equivalence-not-original-receipt'||archived.operationId!==operationId
    ||(rawPending!==null&&!samePersistedValue(pending,archived.pending))
    ||(rawMarker!==null&&!samePersistedValue(marker,archived.marker))
    ||await readDurableOutboxStrict('transactions')!==null
    ||await readDurableOutboxStrict(OUTBOX_CONFLICT_KIND)!==null
    ||localStorage.getItem(OUTBOX_KEY)!==rawPending
    ||localStorage.getItem(OUTBOX_CONFLICT_KEY)!==rawMarker)
    throw new Error('QA_RESOLUTION_MIRROR_DIVERGED');
  // Exclusive participating-tab lease + exact mirrors. A crash between
  // removals is recovered from the durable archive, never from a new PATCH.
  localStorage.removeItem(OUTBOX_KEY);
  localStorage.removeItem(OUTBOX_CONFLICT_KEY);
  unpersistedOutboxConflict=null;
  return true;
}


function isFinancialState(value) {
  return Boolean(value && typeof value === 'object' && Array.isArray(value.transactions));
}

function parseJson(value) {
  try {
    return JSON.parse(value || 'null');
  } catch {
    return null;
  }
}

function sameValue(left, right) {
  if (left === right) return true;
  try {
    return JSON.stringify(left) === JSON.stringify(right);
  } catch {
    return false;
  }
}

function sameTransactions(left, right) {
  if (!Array.isArray(left?.transactions) || !Array.isArray(right?.transactions)) return false;
  return sameValue(left.transactions, right.transactions);
}

function financialPayload(state) {
  if (!state || typeof state !== 'object') return state;
  const { activityLog: _activityLog, ...payload } = state;
  return payload;
}

function safeClone(state) {
  try {
    return structuredClone(state);
  } catch {
    try {
      return JSON.parse(JSON.stringify(state));
    } catch {
      return state;
    }
  }
}

function wait(ms) {
  return new Promise((resolve) => globalThis.setTimeout(resolve, ms));
}

function setSyncStatus(message) {
  const status = globalThis.document?.querySelector?.('#cloudSyncStatus');
  if (status) status.textContent = message;
}

function notifyActivityUpdated() {
  try {
    window.dispatchEvent(new CustomEvent('meg:activity-log-updated'));
  } catch {}
}

function notifyPendingFailure(error) {
  const now = Date.now();
  if (now - lastFailureNoticeAt < FAILURE_NOTICE_INTERVAL_MS) return;
  lastFailureNoticeAt = now;
  window.MEG_APP?.showToast?.(
    'Salvamento pendente',
    error instanceof Error
      ? `${error.message} O lançamento e seu histórico continuam protegidos neste aparelho e serão reenviados automaticamente.`
      : 'A nuvem ainda não confirmou o lançamento e seu histórico. Ambos continuam protegidos neste aparelho e serão reenviados automaticamente.',
    'error',
  );
}

function createOperationId() {
  return globalThis.crypto?.randomUUID?.()
    || `meg-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function showPersistenceBlocker(message = 'Gravando e confirmando na base...') {
  if (!globalThis.document?.body) return;
  if (!persistenceBlocker) {
    persistenceBlocker = document.createElement('div');
    persistenceBlocker.id = 'megPersistenceBlocker';
    persistenceBlocker.setAttribute('role', 'status');
    persistenceBlocker.setAttribute('aria-live', 'assertive');
    persistenceBlocker.style.cssText = 'position:fixed;right:18px;bottom:18px;z-index:2147483646;width:min(420px,calc(100vw - 36px));pointer-events:none;';
    persistenceBlocker.innerHTML = '<div style="padding:18px;border:1px solid #285365;border-radius:16px;background:#0b2632;color:#fff;box-shadow:0 16px 45px rgba(0,0,0,.35)"><strong style="display:block;font-size:16px;margin-bottom:7px">Sincronizando com a nuvem</strong><p data-persistence-message style="margin:0;color:#b8d5df;line-height:1.45"></p><small style="display:block;margin-top:9px;color:#70d8c8">A próxima alteração será liberada após a confirmação da base.</small></div>';
    document.body.appendChild(persistenceBlocker);
  }
  const text = persistenceBlocker.querySelector('[data-persistence-message]');
  if (text) text.textContent = message;
  window.MEG_CLOUD_MUTATION_GUARD?.setVisualPending?.(true);
}

function hidePersistenceBlocker() {
  persistenceBlocker?.remove();
  persistenceBlocker = null;
  if (!window.MEG_CLOUD_MUTATION_GUARD?.pending?.()) window.MEG_CLOUD_MUTATION_GUARD?.setVisualPending?.(false);
}

function readOutbox() {
  const value = parseJson(globalThis.localStorage?.getItem?.(OUTBOX_KEY));
  if (!value || typeof value !== 'object') return emptyTransactionOutbox();
  const normalized = normalizeTransactionOutbox(value);
  if (!sameValue(value, normalized) && !qaRecoveryRequested) {
    try {
      localStorage.setItem(OUTBOX_RECOVERY_KEY, JSON.stringify({ savedAt: new Date().toISOString(), original: value }));
      localStorage.setItem(OUTBOX_KEY, JSON.stringify(normalized));
    } catch {}
  }
  return normalized;
}

function readStateOutbox() {
  const value = parseJson(globalThis.localStorage?.getItem?.(STATE_OUTBOX_KEY));
  return normalizeStateOutbox(value);
}

// A recusa de propriedades permanece vinculada a generation/operationId.
// Marcador inválido, armazenamento inacessível ou mudança inesperada falham fechados.
function readStateOutboxConflict(pending = readStateOutbox()) {
  if (unpersistedStateOutboxConflict?.code === 'STATE_OUTBOX_CONFLICT_STORES_DIVERGED') {
    return unpersistedStateOutboxConflict;
  }
  let raw;
  try { raw = globalThis.localStorage?.getItem?.(STATE_OUTBOX_CONFLICT_KEY) ?? null; }
  catch { return { code: 'STATE_OUTBOX_CONFLICT_STORAGE_UNAVAILABLE' }; }
  if (!hasStateOutbox(pending)) {
    return raw !== null || unpersistedStateOutboxConflict
      ? { code: 'STATE_OUTBOX_CONFLICT_PENDING_MISSING' } : null;
  }
  if (raw === null) return unpersistedStateOutboxConflict;
  const marker = parseJson(raw);
  if (!marker || typeof marker !== 'object' || Array.isArray(marker)
    || typeof marker.code !== 'string' || !marker.code
    || typeof marker.operationId !== 'string' || !Number.isSafeInteger(marker.generation)) {
    return { code: 'STATE_OUTBOX_CONFLICT_MARKER_INVALID' };
  }
  if (marker.operationId !== pending.operationId || marker.generation !== pending.generation) {
    return { code: 'STATE_OUTBOX_CONFLICT_GENERATION_CHANGED' };
  }
  return marker;
}

async function parkStateOutboxConflict(pending, code) {
  const marker = {
    operationId: pending.operationId, generation: pending.generation,
    code, detectedAt: new Date().toISOString(),
  };
  unpersistedStateOutboxConflict = marker;
  try { globalThis.localStorage?.setItem?.(STATE_OUTBOX_CONFLICT_KEY, JSON.stringify(marker)); } catch {}
  setSyncStatus('Sincronizacao de cadastros bloqueada por conflito. Dados locais preservados.');
  showPersistenceBlocker(parkedOutboxMessage(code));
  window.MEG_APP?.showToast?.('Sincronizacao requer revisao',
    'A alteracao foi preservada sem reenvio automatico.', 'warning');
  try { window.dispatchEvent(new CustomEvent('meg:cloud-sync-needs-resolution', {
    detail: { kind: 'state-properties', code, generation: pending.generation },
  })); } catch {}
  // A copia IndexedDB permite restaurar o bloqueio caso localStorage se perca.
  // Se nao houver IndexedDB, o bloqueio local permanece e o risco sera reportado.
  await protectOutbox(STATE_OUTBOX_CONFLICT_KIND, marker);
}

function enqueueDurableWrite(task) {
  durableWriteBarrier = durableWriteBarrier.catch(() => undefined).then(async () => {
    try {
      const result = await task();
      durableWriteFailure = null;
      return result;
    } catch (error) {
      durableWriteFailure = error;
      throw error;
    }
  });
  durableWriteBarrier.catch(() => undefined);
  return durableWriteBarrier;
}

async function protectOutbox(kind, value) {
  const result = await protectDurableOutbox(kind, value);
  if (result.unavailable) durableStorageUnavailable = true;
  return result;
}

async function initializeDurableOutboxes() {
  try {
    if(qaRecoveryRequested){
      if(!await qaLeaseReady){
        unpersistedOutboxConflict={code:'TRANSACTION_CONFLICT_QA_LEASE_UNAVAILABLE'};
        return;
      }
      try{
        await recoverQaResolvedMirror();
        // Compare raw copies BEFORE the old merge/normalization routine.
        // In recovery QA a divergent pair is evidence, never a new operation.
        const raw=localStorage.getItem(OUTBOX_KEY),local=parseJson(raw);
        const rawMarker=localStorage.getItem(OUTBOX_CONFLICT_KEY),marker=parseJson(rawMarker);
        const [durable,conflict]=await Promise.all([
          readDurableOutboxStrict('transactions'),readDurableOutboxStrict(OUTBOX_CONFLICT_KIND)]);
        if((raw!==null&&(!local||!samePersistedValue(local,normalizeTransactionOutbox(local))))
          ||(durable!==null&&!samePersistedValue(durable,normalizeTransactionOutbox(durable)))
          ||(local&&durable&&!samePersistedValue(local,durable))
          ||(rawMarker!==null&&!marker)||(marker&&conflict&&!samePersistedValue(marker,conflict)))
          throw new Error('QA_RESOLUTION_ORIGINAL_STORES_DIVERGED');
        const effective=local||durable, effectiveMarker=marker||conflict;
        if(effectiveMarker&&(!effective||effectiveMarker.operationId!==effective.operationId
          ||effectiveMarker.generation!==effective.generation))
          throw new Error('QA_RESOLUTION_ORIGINAL_IDENTITY_DIVERGED');
      }
      catch(error){
        unpersistedOutboxConflict={code:'TRANSACTION_CONFLICT_QA_RESOLUTION_MIRROR'};
        return;
      }
    }
    const [durableTransactions, durableState, durableStateConflict, durableConflictInspection] = await Promise.all([
      readDurableOutbox('transactions'),
      readDurableOutbox('state-properties'),
      readDurableOutbox(STATE_OUTBOX_CONFLICT_KIND),
      readDurableOutboxStrict(OUTBOX_CONFLICT_KIND)
        .then(value => ({ available: true, value }))
        .catch(() => ({ available: false, value: null })),
    ]);
    const transactions = reconcileTransactionOutboxes(readOutbox(), durableTransactions);
    const state = reconcileStateOutboxes(readStateOutbox(), durableState);
    if (hasTransactionOperations(transactions)) {
      localStorage.setItem(OUTBOX_KEY, JSON.stringify(transactions));
      await protectOutbox('transactions', transactions);
    }
    if (hasStateOutbox(state)) {
      localStorage.setItem(STATE_OUTBOX_KEY, JSON.stringify(state));
      await protectOutbox('state-properties', state);
    }
    // O bloqueio de uma recusa definitiva precisa sobreviver ao mesmo reinicio
    // que reidrata o outbox financeiro. Nunca escolher entre copias divergentes.
    const transactionLocalRaw = localStorage.getItem(OUTBOX_CONFLICT_KEY);
    const transactionLocalConflict = parseJson(transactionLocalRaw);
    // Uma falha de leitura nao equivale a ausencia de marcador.
    // Impedir novos reenvios ate que uma reinicializacao verifique a identidade.
    if (!durableConflictInspection.available) {
      unpersistedOutboxConflict = {
        code: 'TRANSACTION_CONFLICT_DURABLE_UNAVAILABLE',
        operationId: transactions.operationId, generation: transactions.generation,
      };
    } else {
      const durableConflict = durableConflictInspection.value;
      if (durableConflict !== null) {
        if (transactionLocalRaw === null) {
          localStorage.setItem(OUTBOX_CONFLICT_KEY, JSON.stringify(durableConflict));
        } else if (!sameValue(transactionLocalConflict, durableConflict)) {
          unpersistedOutboxConflict = {
            code: 'TRANSACTION_CONFLICT_STORES_DIVERGED',
            operationId: transactions.operationId, generation: transactions.generation,
          };
        }
      } else if (transactionLocalRaw !== null) {
        // Marcador local antigo: exigir persistencia e readback antes de liberar
        // qualquer acesso ao writer. A identidade e validada por readOutboxConflict.
        const marker = readOutboxConflict(transactions);
        if (marker && marker.code !== 'TRANSACTION_CONFLICT_MARKER_INVALID') {
          const protectedCopy = await protectOutbox(OUTBOX_CONFLICT_KIND, transactionLocalConflict);
          const copied = await readDurableOutbox(OUTBOX_CONFLICT_KIND);
          if (!protectedCopy.protected || !sameValue(copied, transactionLocalConflict)) {
            unpersistedOutboxConflict = {
              code: 'TRANSACTION_CONFLICT_DURABLE_UNAVAILABLE',
              operationId: transactions.operationId, generation: transactions.generation,
            };
          }
        }
      }
    }
    // Nunca recuperar o outbox duravel sem recuperar tambem a recusa definitiva.
    const localRaw = localStorage.getItem(STATE_OUTBOX_CONFLICT_KEY);
    const localConflict = parseJson(localRaw);
    if (durableStateConflict) {
      if (localRaw === null) {
        localStorage.setItem(STATE_OUTBOX_CONFLICT_KEY, JSON.stringify(durableStateConflict));
      } else if (!sameValue(localConflict, durableStateConflict)) {
        // Nao escolher silenciosamente uma das duas identidades conflitantes.
        unpersistedStateOutboxConflict = { code: 'STATE_OUTBOX_CONFLICT_STORES_DIVERGED' };
      }
    } else if (localRaw !== null && localConflict
      && typeof localConflict.code === 'string' && localConflict.code) {
      await protectOutbox(STATE_OUTBOX_CONFLICT_KIND, localConflict);
    }
  } finally {
    durableHydrationRunning = false;
  }
}

const durableReadyPromise = initializeDurableOutboxes();

async function awaitDurableProtection() {
  await durableReadyPromise;
  if(!qaFinancialWriteAllowed())throw new Error('QA_RECOVERY_WRITE_BLOCKED');
  await durableWriteBarrier.catch(() => undefined);
  if (durableWriteFailure && !durableStorageUnavailable) throw durableWriteFailure;
}

function hasStateOutbox(value = readStateOutbox()) {
  return Boolean(value.properties && Object.keys(value.properties).length > 0);
}

function persistStateOutbox(properties) {
  if(qaRecoveryRequested)throw new Error('QA_RECOVERY_OUTBOX_BLOCKED');
  const current = readStateOutbox();
  if (readStateOutboxConflict(current)) {
    throw new Error('STATE_OUTBOX_REQUIRES_MANUAL_RESOLUTION');
  }
  const next = {
    generation: current.generation + 1,
    operationId: createOperationId(),
    properties: { ...(current.properties || {}), ...stateProperties(properties) },
    updatedAt: new Date().toISOString(),
  };
  localStorage.setItem(STATE_OUTBOX_KEY, JSON.stringify(next));
  enqueueDurableWrite(() => protectOutbox('state-properties', next));
  return next;
}

function ensureStateOutboxOperationId(value) {
  if (value.operationId) return value;
  const next = { ...value, generation: value.generation + 1, operationId: createOperationId() };
  localStorage.setItem(STATE_OUTBOX_KEY, JSON.stringify(next));
  enqueueDurableWrite(() => protectOutbox('state-properties', next));
  return next;
}

function clearStateOutboxIfGeneration(generation) {
  const latest = readStateOutbox();
  if (latest.generation !== generation) return false;
  localStorage.removeItem(STATE_OUTBOX_KEY);
  enqueueDurableWrite(() => deleteDurableOutboxIfGeneration('state-properties', generation));
  return true;
}

function persistOutbox(operations) {
  if(qaRecoveryRequested)throw new Error('QA_RECOVERY_OUTBOX_BLOCKED');
  if (!hasTransactionOperations(operations) || !globalThis.localStorage?.setItem) return readOutbox();
  const current = readOutbox();
  const merged = mergeTransactionOutbox(current, operations);
  // Uma segunda captura da MESMA intencao nao pode criar nova chave de
  // idempotencia. So um payload efetivamente diferente inicia operacao nova.
  if (current.operationId
    && sameValue(current.upserts, merged.upserts)
    && sameValue(current.deletes, merged.deletes)
    && sameValue(current.activities, merged.activities)) return current;
  const next = {
    generation: current.generation + 1,
    operationId: createOperationId(),
    ...merged,
    updatedAt: new Date().toISOString(),
  };
  localStorage.setItem(OUTBOX_KEY, JSON.stringify(next));
  enqueueDurableWrite(() => protectOutbox('transactions', next));
  return next;
}


// O marcador contem somente identidade e erro, nunca valores financeiros.
function readOutboxConflict(pending = readOutbox()) {
  let raw;
  try { raw = globalThis.localStorage?.getItem?.(OUTBOX_CONFLICT_KEY) ?? null; }
  catch { return { code: 'TRANSACTION_CONFLICT_STORAGE_UNAVAILABLE' }; }
  const marker = unpersistedOutboxConflict || (raw === null ? null : parseJson(raw));
  if (raw !== null && !marker) return { code: 'TRANSACTION_CONFLICT_MARKER_INVALID' };
  if (!marker) return null;
  if (typeof marker !== 'object' || Array.isArray(marker)
    || typeof marker.code !== 'string' || !marker.code
    || typeof marker.operationId !== 'string' || !marker.operationId
    || !Number.isSafeInteger(marker.generation) || marker.generation < 1) {
    return { code: 'TRANSACTION_CONFLICT_MARKER_INVALID' };
  }
  if (!hasTransactionOperations(pending)
    || marker.operationId !== pending.operationId
    || marker.generation !== pending.generation) {
    return { code: 'TRANSACTION_CONFLICT_IDENTITY_MISMATCH' };
  }
  return marker;
}

// Somente a acao manual de tentar novamente pode retirar o bloqueio;
// a copia duravel da mesma identidade deve ser removida PRIMEIRO.
async function clearOutboxConflict(pending) {
  const marker = readOutboxConflict(pending);
  if (!marker) return;
  // Marcadores de falha interna ou copias divergentes exigem saneamento
  // canonico; o retry manual nao pode apagar provas de identidade divergente.
  if (marker.code.startsWith('TRANSACTION_CONFLICT_')) {
    throw new Error(marker.code);
  }
  if (marker.operationId !== pending.operationId || marker.generation !== pending.generation) {
    throw new Error('TRANSACTION_CONFLICT_IDENTITY_MISMATCH');
  }
  const deleted = await deleteDurableOutboxIfIdentity(
    OUTBOX_CONFLICT_KIND, pending.operationId, pending.generation,
  );
  if (!deleted) throw new Error('TRANSACTION_CONFLICT_DURABLE_CLEAR_UNCONFIRMED');
  localStorage.removeItem(OUTBOX_CONFLICT_KEY);
  unpersistedOutboxConflict = null;
}

function parkedOutboxMessage(code = '') {
  return 'A base recusou esta operacao (' + code + '). O lancamento permanece protegido neste aparelho. A sincronizacao automatica foi suspensa; e necessaria resolucao antes de reenviar.';
}

async function parkOutboxConflict(pending, code) {
  const marker = {
    generation: pending.generation, operationId: pending.operationId,
    code, detectedAt: new Date().toISOString(),
  };
  // Publicar o bloqueio ANTES de qualquer await: timers e callbacks nao
  // podem reenviar a operacao enquanto IndexedDB faz o commit.
  unpersistedOutboxConflict = marker;
  localStorage.setItem(OUTBOX_CONFLICT_KEY, JSON.stringify(marker));
  setSyncStatus('Sincronizacao bloqueada por conflito financeiro. Dados locais protegidos.');
  showPersistenceBlocker(parkedOutboxMessage(code));
  window.MEG_APP?.showToast?.('Sincronizacao requer revisao',
    'A operacao foi preservada, mas nao pode ser reenviada automaticamente.', 'warning');
  try { window.dispatchEvent(new CustomEvent('meg:cloud-sync-needs-resolution', {
    detail: { code, generation: pending.generation },
  })); } catch {}
  const saved = await protectOutbox(OUTBOX_CONFLICT_KIND, marker);
  const readback = await readDurableOutbox(OUTBOX_CONFLICT_KIND);
  if (!saved.protected || !sameValue(readback, marker)) {
    throw new Error('TRANSACTION_CONFLICT_DURABLE_NOT_CONFIRMED');
  }
}

function ensureOutboxOperationId(value) {
  if (value.operationId) return value;
  const next = { ...value, generation: value.generation + 1, operationId: createOperationId() };
  localStorage.setItem(OUTBOX_KEY, JSON.stringify(next));
  enqueueDurableWrite(() => protectOutbox('transactions', next));
  return next;
}

function clearOutboxIfGeneration(generation) {
  const latest = readOutbox();
  if (latest.generation !== generation) return false;
  if (readOutboxConflict(latest)) return false;
  localStorage.removeItem(OUTBOX_KEY);
  enqueueDurableWrite(() => deleteDurableOutboxIfGeneration('transactions', generation));
  if (!pendingImmediateState && !immediateSaveRunning && !hasStateOutbox()) hidePersistenceBlocker();
  return true;
}

function seedCachedActivitiesOnce() {
  if (!globalThis.localStorage?.getItem || localStorage.getItem(ACTIVITY_MIGRATION_KEY)) return;
  const cachedState = parseJson(localStorage.getItem(STATE_KEY));
  const activities = Array.isArray(cachedState?.activityLog)
    ? cachedState.activityLog.filter((item) => typeof item?.id === 'string' && item.id).slice(0, 500)
    : [];
  if (activities.length) persistOutbox({ upserts: [], deletes: [], activities });
  localStorage.setItem(ACTIVITY_MIGRATION_KEY, new Date().toISOString());
}

function authenticatedHeaders() {
  const token = globalThis.sessionStorage?.getItem?.(ACCESS_KEY);
  return token ? { Authorization: `Bearer ${token}` } : null;
}

function isCloudSessionReady() {
  return Boolean(authenticatedHeaders() && window.MEG_CLOUD?.apiUrl);
}

async function cloudRequest(path, options = {}) {
  const headers = authenticatedHeaders();
  if (!headers) throw new Error('A sessão ainda não está pronta para confirmar o lançamento.');
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timeout = globalThis.setTimeout?.(() => controller?.abort(), 15_000);
  const separator = path.includes('?') ? '&' : '?';
  const confirmedPath = `${path}${separator}megCloudConfirmation=1`;
  try {
    return await fetch(`${window.MEG_CLOUD?.apiUrl || API_URL}${confirmedPath}`, {
      ...options,
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
        ...(options.headers || {}),
      },
      signal: controller?.signal,
      cache: 'no-store',
    });
  } finally {
    if (timeout) globalThis.clearTimeout?.(timeout);
  }
}

async function readRemoteState() {
  const response = await cloudRequest('/app-state');
  if (!response.ok) throw new Error(`A nuvem não confirmou a leitura do lançamento (${response.status}).`);
  const payload = await response.json();
  return {
    state: payload?.state && typeof payload.state === 'object' ? payload.state : { transactions: [], budgets: {} },
    revision: Number(payload?.revision || 0),
  };
}

function restoreConfirmedOperationsToUi(remoteState, operations) {
  const current = window.MEG_APP?.getStateRef?.() || window.MEG_APP?.getState?.();
  const base = isFinancialState(current) ? current : remoteState;
  const restored = applyTransactionOperations(base, operations);
  if (!verifyTransactionOperations(base, operations)) {
    localStorage.setItem(STATE_KEY, JSON.stringify(restored));
    window.MEG_REAL_STATE = restored;
    window.MEG_APP?.replaceState?.(restored);
    window.MEG_NATIVE_NOTIFICATIONS?.sync?.(restored);
    notifyActivityUpdated();
  }
}

function publishCloudConfirmation(remote, operations) {
  if (Number.isFinite(remote.revision)) localStorage.setItem(REVISION_KEY, String(remote.revision));
  restoreConfirmedOperationsToUi(remote.state, operations);
  setSyncStatus(`Confirmado na nuvem ${new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`);
  try {
    window.dispatchEvent(new CustomEvent('meg:cloud-save-confirmed', {
      detail: {
        verified: true,
        upserts: operations.upserts.length,
        deletes: operations.deletes.length,
        activities: Array.isArray(operations.activities) ? operations.activities.length : 0,
      },
    }));
  } catch {}
}

function publishStatePropertiesConfirmation(remote) {
  if (Number.isFinite(remote.revision)) localStorage.setItem(REVISION_KEY, String(remote.revision));
  publishingConfirmedState = true;
  try {
    localStorage.setItem(STATE_KEY, JSON.stringify(remote.state));
    window.MEG_REAL_STATE = remote.state;
    window.MEG_CLOUD?.acceptConfirmedState?.(remote);
    window.MEG_APP?.replaceState?.(remote.state);
  } finally {
    publishingConfirmedState = false;
  }
  window.MEG_NATIVE_NOTIFICATIONS?.sync?.(remote.state);
  setSyncStatus(`Confirmado na nuvem ${new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`);
  try {
    window.dispatchEvent(new CustomEvent('meg:cloud-save-confirmed', {
      detail: { verified: true, properties: true },
    }));
  } catch {}
}

async function ensureOutboxConfirmed() {
  if(qaRecoveryRequested)return false;
  await awaitDurableProtection();
  if (outboxReplayRunning) return false;
  const initial = readOutbox();
  if (!hasTransactionOperations(initial)) return true;
  const blocked = readOutboxConflict(initial);
  if (blocked) {
    setSyncStatus('Sincronizacao bloqueada por conflito financeiro.');
    showPersistenceBlocker(parkedOutboxMessage(blocked.code));
    return false;
  }
  if (!isCloudSessionReady() || navigator.onLine === false) {
    return false;
  }

  outboxReplayRunning = true;
  try {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const pending = ensureOutboxOperationId(readOutbox());
      if (!hasTransactionOperations(pending)) return true;
      const remote = await readRemoteState();

      if (verifyTransactionOperations(remote.state, pending)) {
        window.MEG_CLOUD?.acceptConfirmedState?.(remote);
        publishCloudConfirmation(remote, pending);
        if (clearOutboxIfGeneration(pending.generation)) return true;
        continue;
      }

      setSyncStatus('Confirmando lançamento e histórico no banco...');
      showPersistenceBlocker('Enviando o lançamento e aguardando o recibo definitivo do banco...');
      const response = await cloudRequest('/app-state/transactions', {
        method: 'PATCH',
        body: JSON.stringify({
          operationId: pending.operationId,
          expectedRevision: remote.revision,
          upserts: pending.upserts,
          deletes: pending.deletes,
          activities: pending.activities,
        }),
      });
      const rejected = [400, 403, 404, 409, 422].includes(response.status)
        ? await response.json().catch(() => null) : null;
      const decision = decideLegacyOutboxRejection(response.status, rejected);
      if (decision.action === 'manual-resolution-required') {
        await parkOutboxConflict(pending, decision.code);
        return false;
      }
      if (response.status === 409) continue;
      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        throw new Error(`O banco recusou a confirmação do lançamento (${response.status})${detail ? `: ${detail.slice(0, 180)}` : ''}`);
      }

      const receipt = await response.json();
      if (verifyMutationConfirmation(receipt?.confirmation, pending)) {
        const confirmedState = applyTransactionOperations(remote.state, pending);
        const confirmed = { state: confirmedState, revision: Number(receipt.revision || receipt.confirmation.revision || remote.revision) };
        window.MEG_CLOUD?.acceptConfirmedState?.(confirmed);
        publishCloudConfirmation(confirmed, pending);
        if (clearOutboxIfGeneration(pending.generation)) return true;
        continue;
      }

      // Compatibilidade durante a implantação: versões antigas da API ainda
      // não retornam recibo atômico. Nelas, confirme pela fonte de verdade sem
      // comparar a ordem das chaves do JSONB.
      const confirmed = await readRemoteState();
      if (!verifyTransactionOperations(confirmed.state, pending)) {
        throw new Error('O banco ainda não emitiu o recibo definitivo desta gravação. O MEG continuará tentando sem liberar uma nova operação.');
      }
      window.MEG_CLOUD?.acceptConfirmedState?.(confirmed);
      publishCloudConfirmation(confirmed, pending);
      if (clearOutboxIfGeneration(pending.generation)) return true;
    }
    return !hasTransactionOperations(readOutbox());
  } finally {
    outboxReplayRunning = false;
  }
}

async function ensureStateOutboxConfirmed() {
  if(qaRecoveryRequested)return false;
  await awaitDurableProtection();
  const initial = readStateOutbox();
  const blocked = readStateOutboxConflict(initial);
  if (blocked) {
    setSyncStatus('Sincronizacao de cadastros bloqueada por conflito.');
    showPersistenceBlocker(parkedOutboxMessage(blocked.code));
    return false;
  }
  if (!hasStateOutbox(initial)) return true;
  if (!isCloudSessionReady() || navigator.onLine === false) return false;

  for (let attempt = 0; attempt < 4; attempt += 1) {
    const pending = ensureStateOutboxOperationId(readStateOutbox());
    if (!hasStateOutbox(pending)) return true;
    const remote = await readRemoteState();
    if (matchesStateProperties(remote.state, pending.properties)) {
      publishStatePropertiesConfirmation(remote);
      if (clearStateOutboxIfGeneration(pending.generation)) return true;
      continue;
    }

    setSyncStatus('Salvando configurações e cadastros na nuvem...');
    showPersistenceBlocker('Enviando a alteração e aguardando a releitura confirmada da base...');
    const response = await cloudRequest('/app-state/properties', {
      method: 'PATCH',
      body: JSON.stringify({
        operationId: pending.operationId,
        expectedRevision: remote.revision,
        properties: pending.properties,
      }),
    });
    const rejected = [400, 403, 404, 409, 422].includes(response.status)
      ? await response.json().catch(() => null) : null;
    const decision = decideLegacyOutboxRejection(response.status, rejected);
    if (decision.action === 'manual-resolution-required') {
      await parkStateOutboxConflict(pending, decision.code);
      return false;
    }
    if (response.status === 409) continue;
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new Error(`A base recusou a confirmação da alteração (${response.status})${detail ? `: ${detail.slice(0, 180)}` : ''}`);
    }
    const receipt = await response.json().catch(() => ({}));
    if (receipt.operationId && receipt.operationId !== pending.operationId) {
      throw new Error('O recibo retornado pela base não corresponde à alteração enviada.');
    }
    const confirmed = await readRemoteState();
    if (!matchesStateProperties(confirmed.state, pending.properties)) {
      throw new Error('A alteração foi recebida, mas a releitura da base ainda não confirmou todos os dados.');
    }
    publishStatePropertiesConfirmation(confirmed);
    if (clearStateOutboxIfGeneration(pending.generation)) return true;
  }
  return !hasStateOutbox();
}

function scheduleOutboxRetry(delay = OUTBOX_RETRY_MS) {
  if(qaRecoveryRequested)return;
  if (readOutboxConflict() || readStateOutboxConflict() || outboxRetryTimer
    || (!hasTransactionOperations(readOutbox()) && !hasStateOutbox())) return;
  outboxRetryTimer = globalThis.setTimeout?.(() => {
    outboxRetryTimer = null;
    if (readOutboxConflict() || readStateOutboxConflict()) return;
    flushImmediateSave()
      .then(() => {
        if (hasTransactionOperations(readOutbox()) || hasStateOutbox() || pendingImmediateState) {
          scheduleOutboxRetry(Math.min(delay * 2, 30_000));
        }
      })
      .catch((error) => {
        setSyncStatus('Salvamento protegido, aguardando nova confirmação...');
        if (isCloudSessionReady()) notifyPendingFailure(error);
        scheduleOutboxRetry(Math.min(delay * 2, 30_000));
      });
  }, delay);
}

async function flushImmediateSave() {
  await durableReadyPromise;
  if(qaRecoveryRequested||!qaFinancialWriteAllowed())return;
  const blocked = readOutboxConflict() || readStateOutboxConflict();
  if (blocked) {
    setSyncStatus('Sincronizacao bloqueada por conflito financeiro.');
    showPersistenceBlocker(parkedOutboxMessage(blocked.code));
    return;
  }
  if (immediateSaveRunning || (!pendingImmediateState && !hasTransactionOperations(readOutbox()) && !hasStateOutbox())) return;
  const cloud = window.MEG_CLOUD;
  if (!cloud?.saveNow || !isCloudSessionReady()) return;

  immediateSaveRunning = true;
  try {
    if (hasTransactionOperations(readOutbox())) {
      const confirmed = await ensureOutboxConfirmed();
      if (!confirmed) {
        scheduleOutboxRetry();
        return;
      }
    }

    if (hasStateOutbox()) {
      const confirmed = await ensureStateOutboxConfirmed();
      if (!confirmed) {
        scheduleOutboxRetry();
        return;
      }
    }
    pendingImmediateState = null;
  } catch (error) {
    setSyncStatus('Aguardando confirmação segura do banco...');
    showPersistenceBlocker('A conexão ainda não confirmou a gravação. O MEG continuará tentando automaticamente, sem liberar outra operação.');
    notifyPendingFailure(error);
    scheduleOutboxRetry();
  } finally {
    immediateSaveRunning = false;
  }

  if (!hasTransactionOperations(readOutbox()) && !hasStateOutbox() && !pendingImmediateState) {
    hidePersistenceBlocker();
    setSyncStatus(`Salvo na base ${new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`);
    try { window.dispatchEvent(new CustomEvent('meg:cloud-save-confirmed', { detail: { verified: true } })); } catch {}
  }
}

function scheduleImmediateSave(state, operations, propertyChanges = {}) {
  if (!isFinancialState(state)) return;
  if (hasTransactionOperations(operations)) {
    persistOutbox(operations);
    showPersistenceBlocker('O lançamento foi protegido neste aparelho e está sendo confirmado na base...');
  }
  if (Object.keys(propertyChanges).length > 0) {
    persistStateOutbox(propertyChanges);
    showPersistenceBlocker('A alteração foi protegida neste aparelho e está sendo confirmada na nuvem...');
  }
  pendingImmediateState = safeClone(state);
  const schedule = typeof queueMicrotask === 'function'
    ? queueMicrotask
    : (callback) => Promise.resolve().then(callback);
  schedule(() => {
    if (window.MEG_CLOUD?.saveNow) flushImmediateSave().catch(() => undefined);
    else scheduleOutboxRetry(500);
  });
}

// Explicit local resolution of an archived-event conflict. No writer call.
async function resolveArchivedQaOutbox(){
  if(!qaRecoveryRequested||!stage10QaLegacyResolutionEnabled())throw new Error('QA_RESOLUTION_LOCAL_ONLY');
  await awaitDurableProtection();
  if(qaResolutionRunning||qaResolutionRestartRequired)throw new Error('QA_RESOLUTION_ALREADY_RUNNING');
  qaResolutionRunning=true;
  let archived=false;
  try{
    const token=sessionStorage.getItem(ACCESS_KEY),actorId=window.MEG_CLOUD?.user?.id;
    const apiUrl=String(window.MEG_CLOUD?.apiUrl||'').replace(/\/$/,'');
    const api=new URL(apiUrl);
    if(api.protocol!=='http:'||!['localhost','127.0.0.1'].includes(api.hostname)
      ||api.pathname!=='/'||api.username||api.password||api.search||api.hash)
      throw new Error('QA_RESOLUTION_LOOPBACK_API_REQUIRED');
    function assertIdle(){
      if(!token||!actorId||sessionStorage.getItem(ACCESS_KEY)!==token
        ||window.MEG_CLOUD?.user?.id!==actorId
        ||String(window.MEG_CLOUD?.apiUrl||'').replace(/\/$/,'')!==apiUrl
        ||!qaLeaseActive||pendingImmediateState||outboxReplayRunning||immediateSaveRunning
        ||hasStateOutbox()||readStateOutboxConflict()
        ||window.MEG_CLOUD?.qaLegacyWriterIdle?.()!==true)
        throw new Error('QA_RESOLUTION_SESSION_OR_OTHER_WRITER_BUSY');
    }
    async function plan(){
      assertIdle();
      const pending=parseJson(localStorage.getItem(OUTBOX_KEY));
      const marker=parseJson(localStorage.getItem(OUTBOX_CONFLICT_KEY));
      if(!samePersistedValue(readOutboxConflict(pending),marker))
        throw new Error('QA_RESOLUTION_CONFLICT_DIVERGED');
      const [durablePending,durableMarker,response]=await Promise.all([
        readDurableOutboxStrict('transactions'),readDurableOutboxStrict(OUTBOX_CONFLICT_KIND),
        cloudRequest('/app-state',{method:'GET'})]);
      if(!response.ok)throw new Error('QA_RESOLUTION_CANONICAL_READ_FAILED');
      const remote=await response.json();
      assertIdle();
      return planArchivedOutboxResolution({pending,marker,durablePending,durableMarker,remote,actorId,apiOrigin:api.origin});
    }
    const before=await plan();
    if(!window.confirm(resolutionConfirmationText(before)))return {cancelled:true};
    const after=await plan();
    if(!samePersistedValue(before,after))throw new Error('QA_RESOLUTION_CHANGED_AFTER_CONFIRMATION');
    assertIdle();
    if(!samePersistedValue(parseJson(localStorage.getItem(OUTBOX_KEY)),after.pending)
      ||!samePersistedValue(parseJson(localStorage.getItem(OUTBOX_CONFLICT_KEY)),after.marker))
      throw new Error('QA_RESOLUTION_LOCAL_MIRROR_CHANGED');
    const record={...after,userConfirmed:true,resolvedAt:new Date().toISOString()};
    if(!await archiveQaResolvedTransactionOutbox(record))throw new Error('QA_RESOLUTION_DURABLE_COMPARE_FAILED');
    archived=true;qaResolutionRestartRequired=true;
    await recoverQaResolvedMirror();
    setSyncStatus('Fila arquivada por equivalência confirmada. Reinicie a página.');
    return {resolved:true,operationId:after.operationId,revision:after.canonicalRevision};
  }catch(error){
    if(archived)qaResolutionRestartRequired=true;
    throw error;
  }finally{qaResolutionRunning=false;}
}

function installStorageBridge() {
  if (typeof window === 'undefined' || typeof Storage === 'undefined') return;
  if (window.__MEG_INSTANT_PERSISTENCE_INSTALLED__) return;
  window.__MEG_INSTANT_PERSISTENCE_INSTALLED__ = true;
  installCloudMutationGuard();

  const nativeSetItem = Storage.prototype.setItem;
  const nativeGetItem = Storage.prototype.getItem;

  Storage.prototype.setItem = function instantPersistentSetItem(key, rawValue) {
    let value = rawValue;
    let stateForImmediateSave = null;
    let transactionOperations = { upserts: [], deletes: [], activities: [] };
    let propertyChanges = {};

    if (this === window.localStorage && key === STATE_KEY && !publishingConfirmedState) {
      const previousState = parseJson(nativeGetItem.call(this, key));
      const incomingState = parseJson(rawValue);
      const appState = window.MEG_APP?.getStateRef?.();

      const localAppWrite = isFinancialState(incomingState)
        && isFinancialState(appState)
        && sameTransactions(incomingState, appState);
      const changedLocally = localAppWrite
        && !sameValue(financialPayload(previousState), financialPayload(incomingState));

      if (changedLocally) {
        if(qaRecoveryRequested)
          throw new Error('QA_RECOVERY_LOCAL_WRITE_BLOCKED');
        const nextState = appendTransactionActivities(
          previousState,
          incomingState,
          window.MEG_CLOUD?.user || {},
        );
        transactionOperations = buildTransactionOperations(previousState, nextState);
        propertyChanges = changedStateProperties(previousState, nextState);
        if (Array.isArray(nextState?.activityLog)) {
          appState.activityLog = nextState.activityLog;
          value = JSON.stringify(nextState);
          notifyActivityUpdated();
        }
        stateForImmediateSave = appState;
      }
    }

    const result = nativeSetItem.call(this, key, value);
    if (stateForImmediateSave) {
      const persistedState = parseJson(nativeGetItem.call(this, STATE_KEY));
      scheduleImmediateSave(isFinancialState(persistedState) ? persistedState : stateForImmediateSave, transactionOperations, propertyChanges);
    }
    return result;
  };

  // Na primeira abertura desta versão, preserve qualquer histórico que ainda
  // exista no WebView antes que uma leitura da nuvem possa substituir o cache.
  if(!qaRecoveryRequested)seedCachedActivitiesOnce();

  window.addEventListener('online', () => {
    if (pendingImmediateState || hasTransactionOperations(readOutbox()) || hasStateOutbox()) {
      flushImmediateSave().catch(() => scheduleOutboxRetry());
    }
  });
  window.addEventListener('meg:cloud-ready', () => {
    if (hasTransactionOperations(readOutbox()) || hasStateOutbox()) {
      showPersistenceBlocker('Sessão iniciada. Confirmando os dados protegidos na base...');
      flushImmediateSave().catch(() => scheduleOutboxRetry());
    }
  });
  window.addEventListener('focus', () => {
    if (hasTransactionOperations(readOutbox()) || hasStateOutbox()) flushImmediateSave().catch(() => scheduleOutboxRetry());
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && (hasTransactionOperations(readOutbox()) || hasStateOutbox())) {
      flushImmediateSave().catch(() => scheduleOutboxRetry());
    }
  });
  window.addEventListener('pagehide', () => {
    if (pendingImmediateState&&!qaRecoveryRequested) window.MEG_CLOUD?.saveState?.(pendingImmediateState);
  });
  window.addEventListener('meg:cloud-action-started', () => {
    showPersistenceBlocker('Ação enviada. Aguardando a confirmação da nuvem...');
    setSyncStatus('Sincronizando com a nuvem...');
  });
  window.addEventListener('meg:cloud-network-idle', () => {
    if (!pendingImmediateState && !hasTransactionOperations(readOutbox()) && !hasStateOutbox()) hidePersistenceBlocker();
  });
  window.addEventListener('meg:cloud-action-blocked', () => {
    window.MEG_APP?.showToast?.('Aguarde a confirmação', 'A ação anterior ainda está sendo sincronizada com a nuvem.', 'warning');
  });

  window.MEG_INSTANT_PERSISTENCE = {
    pending: () => Boolean(qaRecoveryRequested || !qaFinancialWriteAllowed() || durableHydrationRunning || pendingImmediateState || immediateSaveRunning || hasTransactionOperations(readOutbox()) || hasStateOutbox() || outboxReplayRunning),
    outbox: () => safeClone(readOutbox()),
    conflict: () => safeClone(readOutboxConflict()),
    async retryBlocked() {
      if(qaRecoveryRequested)throw new Error('QA_RECOVERY_USE_EXPLICIT_RESOLUTION');
      if (!readOutboxConflict()) return false;
      await clearOutboxConflict(readOutbox());
      await flushImmediateSave();
      return !hasTransactionOperations(readOutbox()) && !hasStateOutbox();
    },
    resolveArchivedQa:resolveArchivedQaOutbox,
    async qaRecoveryReady(){
      await awaitDurableProtection();
      if(!qaRecoveryRequested||!qaFinancialWriteAllowed()
        ||unpersistedOutboxConflict?.code?.startsWith('TRANSACTION_CONFLICT_QA_'))
        throw new Error('QA_RECOVERY_WRITE_BLOCKED');
      return true;
    },
    stateOutbox: () => safeClone(readStateOutbox()),
    hasProtectedState: () => hasStateOutbox(),
    durableStorage: () => durableStorageUnavailable ? 'local-fallback' : 'indexeddb',
    async flush() {
      if(qaRecoveryRequested)throw new Error('QA_RECOVERY_USE_EXPLICIT_RESOLUTION');
      const blocked = readOutboxConflict();
      if (blocked) throw new Error(parkedOutboxMessage(blocked.code));
      const deadline = Date.now() + 120_000;
      showPersistenceBlocker('Aguardando o recibo definitivo da base de dados...');
      while (Date.now() < deadline) {
        const parked = readOutboxConflict();
        if (parked) throw new Error(parkedOutboxMessage(parked.code));
        if (!immediateSaveRunning) await flushImmediateSave();
        if (!outboxReplayRunning && hasTransactionOperations(readOutbox())) {
          await ensureOutboxConfirmed().catch(() => false);
        }
        if (hasStateOutbox()) await ensureStateOutboxConfirmed().catch(() => false);
        if (!hasTransactionOperations(readOutbox()) && !hasStateOutbox() && !pendingImmediateState && !immediateSaveRunning && !outboxReplayRunning) {
          await window.MEG_CLOUD?.flush?.({ immediate: true, throwOnError: true });
          hidePersistenceBlocker();
          return true;
        }
        await wait(250);
      }
      throw new Error('A confirmação segura excedeu dois minutos. A operação permanece bloqueada e será reenviada automaticamente.');
    },
  };

  if (hasTransactionOperations(readOutbox()) || hasStateOutbox()) {
    scheduleOutboxRetry(600);
  }
  durableReadyPromise.then(() => {
    if (hasTransactionOperations(readOutbox()) || hasStateOutbox()) scheduleOutboxRetry(100);
  });
}

installStorageBridge();
