/**
 * Etapa 10 / #699. Restauração explícita exclusivamente em QA.
 * A cópia local identifica o lançamento; não é fonte de valores financeiros.
 * O servidor restaura o registro arquivado por identidade e revisão.
 */
const PROTOCOL = 'meg-explicit-legacy-restore-qa-v1';
const CONFIRMATION = 'CONFIRMAR_RESTAURACAO_EXPLICITA';
const present = value => typeof value === 'string' && value.trim() !== '';
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const timestamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
const revision = value => Number.isSafeInteger(value) && value >= 0;
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
function fail(code) { throw new Error(code); }
function validState(state) {
  if (!present(state?.workspace?.id) || !revision(state?.revision)
      || state?.protectedLocal === true || state?.normalizedPrimary !== true
      || state?.dataSource !== 'normalized' || state?.integrity?.reconciled !== true
      || !Array.isArray(state?.state?.transactions)) fail('RESTORE_QA_CANONICAL_STATE_INVALID');
  return state;
}
function rows(state, legacyId) {
  return state.state.transactions.filter(row => row?.id === legacyId);
}
function validIntent(value, scope) {
  const b = value?.body;
  return value?.protocol === PROTOCOL && same(value.scope, scope)
    && present(value.legacyId) && uuid(b?.operationId) && value.operationId === b.operationId && present(b?.eventId)
    && revision(b?.expectedRevision) && timestamp(b?.expectedArchivedAt)
    && timestamp(b?.expectedUpdatedAt) && b?.confirmation === CONFIRMATION
    && Object.keys(b).length === 6;
}
function emptyResult(extra = {}) {
  return {restored: [], restoredCount: 0, skippedExisting: [], conflicts: [], ...extra};
}
export async function restoreExplicitLegacyQa({
  legacyId, actorId, apiOrigin, request, readState, confirm, safetySnapshot,
  readJournal, writeJournal, clearJournal, withLock, newOperationId, assertSession,
}) {
  if (!present(actorId) || !present(apiOrigin) || (legacyId !== null && !present(legacyId)))
    fail('RESTORE_QA_CONTEXT_REQUIRED');
  return withLock('meg-stage10-legacy-restore:' + apiOrigin + ':' + actorId, async () => {
    assertSession();
    const initial = validState(await readState());
    assertSession();
    const scope = {actorId, apiOrigin, workspaceId: initial.workspace.id};
    const kind = 'stage10-legacy-restore:' + [apiOrigin, actorId, scope.workspaceId].map(encodeURIComponent).join(':');
    let intent = await readJournal(kind);
    if (intent !== null) {
      if (!validIntent(intent, scope)) fail('RESTORE_QA_JOURNAL_INVALID');
      if (legacyId !== null && intent.legacyId !== legacyId) fail('RESTORE_QA_PREVIOUS_OPERATION_PENDING');
      if (!confirm('Há uma restauração pendente do registro ' + intent.legacyId
        + '. Retomar somente a mesma solicitação, com a mesma identidade, sem criar outra operação?'))
        return emptyResult({cancelled: true});
    } else {
      if (legacyId === null) return emptyResult({noPending: true});
      if (rows(initial, legacyId).length) return emptyResult({skippedExisting: [legacyId]});
      const path = '/app-state/legacy-restore/' + encodeURIComponent(legacyId);
      const p = await request(path, {method:'GET'});
      if (!p.ok) fail('RESTORE_QA_PREVIEW_REFUSED_' + p.status);
      const preview = await p.json();
      assertSession();
      if (preview?.protocol !== PROTOCOL || preview.eligible !== true
          || preview.legacyTransactionId !== legacyId || !present(preview.eventId)
          || preview.expectedRevision !== initial.revision
          || !timestamp(preview.expectedArchivedAt) || !timestamp(preview.expectedUpdatedAt))
        fail('RESTORE_QA_PREVIEW_NOT_ELIGIBLE_OR_STALE');
      if (!confirm('Restaurar o registro arquivado ' + legacyId + ' na base QA?\n\n'
          + 'Será recuperado o conteúdo original mantido pelo servidor, e não os valores da cópia local. '
          + 'Arquivado em: ' + preview.expectedArchivedAt + '.'))
        return emptyResult({cancelled: true});
      if (!await safetySnapshot()) fail('RESTORE_QA_SAFETY_SNAPSHOT_REQUIRED');
      const fresh = validState(await readState());
      assertSession();
      if (fresh.workspace.id !== scope.workspaceId || fresh.revision !== preview.expectedRevision
          || rows(fresh, legacyId).length) fail('RESTORE_QA_CONTEXT_CHANGED_BEFORE_RESERVATION');
      const operationId = newOperationId();
      if (!uuid(operationId)) fail('RESTORE_QA_SECURE_ID_REQUIRED');
      intent = {protocol:PROTOCOL, scope, legacyId, operationId, body:{
        operationId, eventId:preview.eventId, expectedRevision:preview.expectedRevision,
        expectedArchivedAt:preview.expectedArchivedAt, expectedUpdatedAt:preview.expectedUpdatedAt,
        confirmation:CONFIRMATION,
      }};
      await writeJournal(kind, intent);
      if (!same(await readJournal(kind), intent)) fail('RESTORE_QA_JOURNAL_NOT_CONFIRMED');
    }
    const before = validState(await readState());
    assertSession();
    if (before.workspace.id !== scope.workspaceId) fail('RESTORE_QA_WORKSPACE_CHANGED');
    const path = '/app-state/legacy-restore/' + encodeURIComponent(intent.legacyId);
    const response = await request(path, {method:'POST', body:JSON.stringify(intent.body)});
    if (!response.ok) fail('RESTORE_QA_NOT_CONFIRMED_HTTP_' + response.status);
    const ack = await response.json();
    assertSession();
    if (ack?.protocol !== PROTOCOL || ack.id !== intent.body.eventId
        || ack.legacyTransactionId !== intent.legacyId || ack.operationId !== intent.body.operationId
        || ack.archived !== false || ack.revision !== intent.body.expectedRevision + 1)
      fail('RESTORE_QA_RECEIPT_MISMATCH');
    const after = validState(await readState());
    assertSession();
    const canonical = rows(after, intent.legacyId);
    if (after.workspace.id !== scope.workspaceId || after.revision < ack.revision || canonical.length !== 1)
      fail('RESTORE_QA_READBACK_NOT_CONFIRMED');
    if (!same(await readJournal(kind), intent) || !await clearJournal(kind, intent.body.operationId))
      fail('RESTORE_QA_JOURNAL_CLEAR_NOT_CONFIRMED');
    return {restoredCount:1, restored:canonical, skippedExisting:[], conflicts:[], revision:after.revision};
  });
}
