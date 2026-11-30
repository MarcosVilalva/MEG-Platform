# MEG Finanças Web Evolution | Etapa 10 | Gate de migração e rollback MEG-IDEMPOTENCY-V1 | 30/11/2026

**Situação:** ensaio em PostgreSQL 17 descartável aprovado no QA. **NÃO é autorização de migração produtiva, merge, deploy, reativação do cliente legado ou encerramento da Issue #699.**

## Fontes verificadas e decisões existentes

- Repositório oficial: `MarcosVilalva/MEG-Platform`. Trabalho isolado na branch `stage10/issue699-idempotency-v1-android-qa-20261130`.
- Política aprovada: recibo completo com TTL configurado em 45 dias; identidade HMAC mínima persistente durante a vida do workspace; proteção transacional contra reuso mesmo após expurgo físico. Não há prova de limpeza automática ativa em produção.
- Implementação QA existente: `packages/database/prisma/stage10-issue699-operation-identity-v1.activation.qa.sql`, `apps/api/g699-operation-identity-backfill.qa.ts`, `apps/api/src/modules/app-state/mutation-receipt.ts`, `apps/api/src/modules/app-state/operation-identity-ready.ts`.
- Evidência integrada anterior: GitHub Actions run `46339613406`, Phoenix real Android WebView → Fastify/JWT → PG17 descartável com perda de resposta após HTTP 201 e replay idempotente, PASS no escopo testado.
- Issue #699, comentários e checkpoint oficial preservados. Android estável, APK708 instalada, `main` e ambientes produtivos não alterados.

## Novo ensaio executado

**Script:** `scripts/meg-stage10-issue699-migration-rollback-disposable.qa.py`.

Ambiente: um **novo cluster PostgreSQL 17**, em `127.0.0.1:55642/meg_g699_migration_sandbox`, criado em diretório temporário exclusivo. Estrutura copiada por `pg_dump --schema-only` do banco QA sintético identificado explicitamente por diretório de dados, porta, nome, papel e e-mails fictícios. **Nenhum dado do QA original foi copiado ou modificado.** O cluster temporário foi interrompido e eliminado ao final. Nenhuma fonte protegida ou produtiva foi acessada.

| Contrato ensaiado | Resultado |
|---|---|
| Nova base PG17 sem usuários, workspace ou recibos | PASS |
| Ativação recusada sem guarda da chave HMAC | PASS |
| Backfill interrompido: ativação recusada até cobrir todos os recibos | PASS |
| Falha injetada após DDL em transação: rollback de todas as triggers da ativação | PASS |
| Retomada manual do backfill fictício e ativação transacional dos cinco guards | PASS |
| Expurgo físico de recibo e reuso da identidade na nova gravação: recusado | PASS |
| Impedimento de exclusão manual do marcador e rotação silenciosa de chave | PASS |
| Exclusão do workspace fictício elimina seus recibos e marcadores | PASS |
| Gate composto de interrupção, recuperação e rollback | PASS |

Testes negativos adicionais PASS: flag de isolamento ausente e `NODE_ENV=production` recusados antes de qualquer cluster; diretório temporário removido e porta `55642` fechada após execução.

**Limite metodológico:** o backfill interrompido e retomado foi simulado em SQL para caracterizar o contrato. Isso não comprova desempenho, operação batch, travas e tempos do script de migração em uma base histórica volumosa ou com concorrência real. A simulação de falha no DDL só garante rollback integral quando a ativação ocorre **explicitamente dentro de uma transação**, como no ensaio.

## Plano técnico de integração e rollback, sem execução em produção

1. **Inventário read-only antes de decidir pela ativação.** Levantar contagem e integridade de `CloudMutationReceipt`, marcadores existentes, workspaces, violações de HMAC, versões de chaves, escritores financeiros e histórico de purga. Investigar se existiram recibos removidos antes da implantação da proteção. Não inventar nem inferir operações históricas ausentes.
2. **Gate de bloqueio para história não reconstruível.** Identidades cujos recibos já foram excluídos antes da política não podem ser reconstruídas somente a partir da tabela atual. Se não existir fonte histórica independente, impedir declaração de cobertura completa e submeter estratégia explícita de risco antes de liberar escrita.
3. **Backup/recuperação e reversão.** Exigir backup verificável, hash, teste de restauração em infraestrutura autorizada, plano de janela de manutenção e responsáveis. Não usar backups de usuários reais no QA atual.
4. **Fase aditiva.** Aplicar tabelas/colunas compatíveis, fixar material HMAC e sua impressão digital, backfill por lotes com verificação de integridade; congelar gravações durante a janela que exija snapshot consistente. Cada recibo deve ter marcador correspondente; os marcadores não contêm payload, valor, conta, categoria ou `operationId` em texto.
5. **Ativação atômica.** Aplicar `activation.qa.sql` somente como referência técnica para uma futura migração revisada, dentro de uma transação. Exigir preflight completo, integridade cruzada, cinco triggers ativas, código servidor compatível e gate `assertOperationIdentityReady`; abortar sem ativar escrita se qualquer verificação falhar.
6. **Rollback seguro.** Se o lançamento precisar ser revertido, **interromper novas gravações**, manter tabelas, triggers, chaves e marcadores de identidade, e restaurar apenas software comprovadamente compatível com essa política. Não desativar guardas nem apagar marcadores para recuperar disponibilidade. Um executável anterior que não grava os campos HMAC poderá falhar fechado, mas **não é versão segura para restabelecer escrita**.
7. **Canário e observabilidade.** Somente depois de aprovações específicas, executar via ambiente de homologação autorizado testes para cada escritor, replay após falha, expurgo, concorrência e acesso multi-dispositivo. Monitorar conflitos `OPERATION_ID_REUSED`, erro de chave, tentativas de purga e divergência entre eventos, ledger e recibos. Rollout produtivo não autorizado.
8. **Retenção e privacidade.** Submeter retenção de 45 dias do recibo e duração do marcador à revisão LGPD/privacidade. Comprovar exclusão de marcadores na eliminação definitiva do workspace; diferenciar exigência legal de decisão técnica. Não ativar expurgo automático em produção sem desenho aprovado.
9. **Rotação HMAC.** Não trocar chave silenciosamente: o marcador guarda somente digest e não permite reconstruir a identidade original sem fonte adicional. Exigir projeto próprio de transição de versões de chave/dupla verificação, com revisão de segurança. Até lá, guarda imutável e falha fechada.

## Matriz de pendências reais da Issue #699

| Trilha | Evidência | Estado para integração |
|---|---|---|
| Política anti-reuso pós-expurgo, HTTP/JWT/PG17 e Android Phoenix com resposta perdida | GitHub run `46339613406` | **Aprovado no escopo QA** |
| Recuperação de backfill e rollback transacional de ativação | Ensaio PG17 recém-executado | **Aprovado no escopo sintético; não liberado para produção** |
| RLS nas tabelas de identidade | Gate PG17 QA de 30/11 preservado | **Aprovado no escopo QA** |
| Outbox/HTTP 409 do cliente Web legado e sobreposição das PRs #702/#705 | Testes de caracterização e protótipo IndexedDB já existentes | **Integração da candidata e compatibilidade entre versões ainda pendentes** |
| APK708 Phoenix instalada em dispositivo real, accepted/confirmed e protocolo de atualização/rollback | Caracterização histórica e QA APK isolada | **Não homologada no aparelho instalado** |
| Histórico de operações antes da implantação e eventuais recibos já expurgados | Sem inventário real autorizado | **Bloqueio de cobertura histórica** |
| Retenção, LGPD, rotação de chave, backup/recuperação reais | Política técnica aprovada, revisão não encerrada | **Pendentes de governança e aprovação** |
| Aprovação visual, integração entre PRs e merge/deploy | Não houve aprovação explícita | **Bloqueados** |

## Próximo gate recomendado

Examinar e integrar **somente na branch QA** o marcador durável do cliente legado Web e harmonizar o tratamento de 409 entre as PRs sobrepostas #702/#705, sem alterar Phoenix Android estável. Para a migração, consolidar um runner CI próprio e isolado, sem reiniciar toda a suíte Android já aprovada. Nenhuma alteração produtiva está autorizada.

**Saúde do chat:** Atenção. Preservar este gate e os checkpoints PT63–PT217, sem refazer testes encerrados.
