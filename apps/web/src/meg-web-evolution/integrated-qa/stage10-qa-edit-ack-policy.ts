/**
 * Etapa 10 QA: uma tentativa de edição sem confirmação não autoriza outro POST/PATCH.
 * O formulário deve ficar bloqueado até o usuário conferir o histórico canônico.
 * Não calcula valores, saldos ou status financeiros.
 */
export function stage10QaEditNeedsReadback(error: unknown, requestIssued: boolean): boolean {
  if (!requestIssued) return false;
  if (!error || typeof error !== 'object') return true;
  const status = (error as {status?: unknown}).status;
  if (typeof status !== 'number' || !Number.isInteger(status)) return true;
  // HTTP 409 é conflito permanente; 408, 5xx e falha sem HTTP podem ocorrer
  // depois do commit. Nunca transformar incerteza em uma nova operação.
  if (status === 409 || status === 408 || status >= 500) return true;
  // Erros determinísticos de validação/permissão 4xx não confirmam escrita.
  return !(status >= 400 && status < 500);
}

export const STAGE10_QA_EDIT_READBACK_NOTICE =
  'A resposta da edição não foi confirmada. Novo salvamento bloqueado nesta janela. '
  + 'Feche o editor, atualize o histórico e confira o lançamento pelo identificador '
  + 'antes de qualquer nova tentativa. Não foi iniciado reenvio automático.';
