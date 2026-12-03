import { samePersistedValue, verifyTransactionOperations } from './cloud-write-ahead-core.js';

const ARCHIVED = 'NORMALIZATION_ARCHIVED_EVENT_REQUIRES_RESTORE';
const present = v => typeof v === 'string' && v.trim().length > 0;
const object = v => v && typeof v === 'object' && !Array.isArray(v);
const requireThat = (ok,code) => { if (!ok) throw new Error(code); };
const unique = list => Array.isArray(list) && list.every(x=>object(x)&&present(x.id))
  && new Set(list.map(x=>x.id)).size===list.length;

export function stage10QaLegacyResolutionRequested() {
  return import.meta.env?.VITE_STAGE10_LEGACY_RESTORE_QA === 'true';
}

export function stage10QaLegacyResolutionEnabled() {
  if (!stage10QaLegacyResolutionRequested() || !import.meta.env?.DEV
      || typeof window==='undefined' || !['localhost','127.0.0.1'].includes(window.location.hostname)) return false;
  return true;
}

// A consulta não é um recibo do PATCH original. Compara apenas o estado
// atual canônico. Uma retirada da fila é uma decisão explícita, auditável.
export function planArchivedOutboxResolution({pending,marker,durablePending,durableMarker,remote,actorId,apiOrigin}) {
  requireThat(present(actorId)&&present(apiOrigin),'QA_RESOLUTION_SESSION_REQUIRED');
  requireThat(object(pending)&&present(pending.operationId)&&Number.isSafeInteger(pending.generation)&&pending.generation>0,
    'QA_RESOLUTION_OUTBOX_INVALID');
  requireThat(object(marker)&&marker.code===ARCHIVED&&marker.operationId===pending.operationId
    &&marker.generation===pending.generation,'QA_RESOLUTION_ARCHIVED_CONFLICT_REQUIRED');
  requireThat(samePersistedValue(pending,durablePending)&&samePersistedValue(marker,durableMarker),
    'QA_RESOLUTION_STORAGE_DIVERGENCE');
  requireThat(unique(pending.upserts)&&pending.upserts.length===1&&Array.isArray(pending.deletes)
    &&pending.deletes.length===0&&unique(pending.activities),'QA_RESOLUTION_SINGLE_ARCHIVED_UPSERT_REQUIRED');
  requireThat(remote?.protectedLocal!==true&&remote?.normalizedPrimary===true&&remote?.dataSource==='normalized'&&remote?.integrity?.reconciled===true
    &&present(remote.workspace?.id)&&present(remote.workspace?.name)&&Number.isSafeInteger(remote.revision)
    &&remote.revision>=0&&unique(remote.state?.transactions)&&Array.isArray(remote.state?.activityLog??[])
    &&unique(remote.state.activityLog??[]),'QA_RESOLUTION_CANONICAL_READ_REQUIRED');
  requireThat(verifyTransactionOperations(remote.state,pending),'QA_RESOLUTION_CONTENT_OR_HISTORY_DIFFERS');
  return {protocol:'meg-qa-legacy-outbox-resolution-v1',kind:'explicit-equivalence-not-original-receipt',
    scope:{actorId,apiOrigin,workspaceId:remote.workspace.id,workspaceName:remote.workspace.name},
    originalProvenance:'unknown-legacy-requires-user-confirmation',
    canonicalRevision:remote.revision,operationId:pending.operationId,generation:pending.generation,
    pending:structuredClone(pending),marker:structuredClone(marker)};
}

export function resolutionConfirmationText(plan) {
  return 'A fila antiga não registra o workspace de origem. Confira se ela pertence ao espaço atual.\n'
    +'Espaço: '+plan.scope.workspaceName+' ('+plan.scope.workspaceId+')\n'
    +'Revisão canônica: '+plan.canonicalRevision+'\n\n'
    +'O conteúdo do lançamento e todo o histórico pendente coincidem com a base atual. '
    +'A operação original será mantida em arquivo local de resolução, sem reenviar e sem declarar que seu PATCH foi aceito.\n\n'
    +JSON.stringify(plan.pending,null,2)
    +'\n\nConfirme somente se reconhece a origem e a retirada da fila.';
}
