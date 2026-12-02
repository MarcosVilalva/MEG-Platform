import { samePersistedValue } from './cloud-write-ahead-core.js';

const DB_NAME = 'meg-financas-durable-sync';
const DB_VERSION = 1;
const STORE_NAME = 'pending-outboxes';

function openDatabase() {
  if (!globalThis.indexedDB) return Promise.resolve(null);
  return new Promise((resolve) => {
    const request = globalThis.indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME, { keyPath: 'kind' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
  });
}

export async function readDurableOutbox(kind) {
  const database = await openDatabase();
  if (!database) return null;
  return new Promise((resolve) => {
    const transaction = database.transaction(STORE_NAME, 'readonly');
    const request = transaction.objectStore(STORE_NAME).get(kind);
    request.onsuccess = () => resolve(request.result?.payload || null);
    request.onerror = () => resolve(null);
    transaction.oncomplete = () => database.close();
    transaction.onerror = () => database.close();
  });
}

export async function protectDurableOutbox(kind, payload) {
  const database = await openDatabase();
  if (!database) return { protected: false, unavailable: true };
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    // Resolved identities are retained in an immutable local audit archive.
    // A late callback must not recreate the retired queue or conflict marker.
    if (['transactions','transactions-conflict'].includes(kind) && payload?.operationId) {
      const check=store.get(qaTransactionResolutionKey(payload.operationId));
      check.onsuccess=()=>{
        if (check.result) { transaction.abort(); return; }
        store.put({kind,payload});
      };
      check.onerror=()=>transaction.abort();
    } else store.put({ kind, payload });
    transaction.oncomplete = () => {
      database.close();
      resolve({ protected: true, unavailable: false });
    };
    transaction.onerror = () => {
      database.close();
      reject(transaction.error || new Error('Não foi possível proteger a fila no armazenamento durável.'));
    };
    transaction.onabort = transaction.onerror;
  });
}

export async function deleteDurableOutboxIfIdentity(kind, operationId, generation) {
  const database = await openDatabase();
  if (!database) return false;
  return new Promise((resolve) => {
    let removed = false;
    const transaction = database.transaction(STORE_NAME, 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    const request = store.get(kind);
    request.onsuccess = () => {
      if (request.result?.payload?.operationId !== operationId
        || request.result?.payload?.generation !== generation) return;
      store.delete(kind);
      removed = true;
    };
    transaction.oncomplete = () => { database.close(); resolve(removed); };
    transaction.onerror = () => { database.close(); resolve(false); };
    transaction.onabort = transaction.onerror;
  });
}

export async function deleteDurableOutboxIfGeneration(kind, generation) {
  const database = await openDatabase();
  if (!database) return false;
  return new Promise((resolve) => {
    let removed = false;
    const transaction = database.transaction(STORE_NAME, 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    const request = store.get(kind);
    request.onsuccess = () => {
      if (Number(request.result?.payload?.generation || 0) !== Number(generation || 0)) return;
      store.delete(kind);
      removed = true;
    };
    transaction.oncomplete = () => {
      database.close();
      resolve(removed);
    };
    transaction.onerror = () => {
      database.close();
      resolve(false);
    };
    transaction.onabort = transaction.onerror;
  });
}


/**
 * Leitura estrita para comprovantes financeiros: nunca confundir falha de
 * IndexedDB com ausencia de um registro. O leitor legado permissivo acima
 * permanece inalterado para compatibilidade.
 */
export async function readDurableOutboxStrict(kind) {
  const database = await openDatabase();
  if (!database) throw new Error('DURABLE_OUTBOX_STORAGE_UNAVAILABLE');
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, 'readonly');
    const request = transaction.objectStore(STORE_NAME).get(kind);
    request.onsuccess = () => {
      if (!request.result) return resolve(null);
      if (request.result.payload === null || request.result.payload === undefined) {
        return reject(new Error('DURABLE_OUTBOX_RECORD_CORRUPT'));
      }
      resolve(request.result.payload);
    };
    request.onerror = () => reject(request.error || new Error('DURABLE_OUTBOX_READ_FAILED'));
    transaction.oncomplete = () => database.close();
    transaction.onerror = () => database.close();
    transaction.onabort = () => database.close();
  });
}

/** Remocao atomica SOMENTE da mesma operacao, nunca de outro comprovante. */
export async function deleteDurableOutboxIfOperationId(kind, operationId) {
  if (typeof operationId !== 'string' || !operationId) return false;
  const database = await openDatabase();
  if (!database) throw new Error('DURABLE_OUTBOX_STORAGE_UNAVAILABLE');
  return new Promise((resolve, reject) => {
    let removed = false;
    const transaction = database.transaction(STORE_NAME, 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    const request = store.get(kind);
    request.onsuccess = () => {
      if (request.result?.payload?.operationId !== operationId) return;
      store.delete(kind);
      removed = true;
    };
    request.onerror = () => transaction.abort();
    transaction.oncomplete = () => { database.close(); resolve(removed); };
    transaction.onerror = () => { database.close(); reject(transaction.error || new Error('DURABLE_OUTBOX_DELETE_FAILED')); };
    transaction.onabort = () => { database.close(); reject(transaction.error || new Error('DURABLE_OUTBOX_DELETE_ABORTED')); };
  });
}


export function qaTransactionResolutionKey(operationId) {
  if (typeof operationId !== 'string' || !operationId) throw new Error('QA_RESOLUTION_ID_REQUIRED');
  return 'qa-transaction-resolution:'+operationId;
}

// One IndexedDB transaction: preserve the complete old queue + marker,
// then remove the active durable pair. No deletion if either changed.
export async function archiveQaResolvedTransactionOutbox(plan) {
  if (plan?.protocol!=='meg-qa-legacy-outbox-resolution-v1'
      ||plan?.kind!=='explicit-equivalence-not-original-receipt'
      ||plan.userConfirmed!==true||plan.operationId!==plan.pending?.operationId
      ||plan.operationId!==plan.marker?.operationId||plan.generation!==plan.pending?.generation
      ||plan.generation!==plan.marker?.generation) throw new Error('QA_RESOLUTION_PLAN_INVALID');
  const database=await openDatabase();
  if(!database)throw new Error('QA_RESOLUTION_DURABLE_UNAVAILABLE');
  return new Promise((resolve,reject)=>{
    const transaction=database.transaction(STORE_NAME,'readwrite');
    const store=transaction.objectStore(STORE_NAME);
    const key=qaTransactionResolutionKey(plan.operationId);
    const requests=[store.get('transactions'),store.get('transactions-conflict'),store.get(key)];
    let archived=false,completed=0;
    const checked=()=>{
      completed++;
      if(completed!==3)return;
      if(requests[2].result
        ||!samePersistedValue(requests[0].result?.payload,plan.pending)
        ||!samePersistedValue(requests[1].result?.payload,plan.marker))return;
      store.add({kind:key,payload:plan});
      store.delete('transactions');
      store.delete('transactions-conflict');
      archived=true;
    };
    for(const req of requests){req.onsuccess=checked;req.onerror=()=>transaction.abort();}
    transaction.oncomplete=()=>{database.close();resolve(archived);};
    transaction.onabort=()=>{database.close();reject(transaction.error||new Error('QA_RESOLUTION_ARCHIVE_ABORTED'));};
    transaction.onerror=()=>{};
  });
}
