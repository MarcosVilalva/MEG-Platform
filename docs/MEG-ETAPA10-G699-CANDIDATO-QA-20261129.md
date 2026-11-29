# MEG Finanças Web Evolution | Etapa 10 | Candidato integrado de QA | 29/11/2026

Status: **CÓDIGO DO MARCADOR DE CONFLITO CONSOLIDADO NA BRANCH ISOLADA**, TESTES DE COMPONENTE E INTEGRAÇÃO QA APROVADOS, **PREVIEW PÚBLICA DE GRAVAÇÃO/EDIÇÃO NÃO PUBLICADA**, Issue #699 P0 e Etapa 10 abertas. Sem aprovação visual, merge, deploy ou mudança de produção.

## Identidade e origem
- Repositório: MarcosVilalva/MEG-Platform.
- Base preservada: PR #706 Draft, HEAD `ca7560243856bbfee72384ea739847be1fb090f1`.
- Branch criada **somente para QA**: `stage10/g699-integrated-marker-qa-20261129`. Não cria PR, não realiza merge.
- Comparação da branch contra o HEAD PR706: 2 commits à frente, 0 atrás, exatamente 2 arquivos alterados:
  - `apps/web/src/durable-outbox-store.js`: +20 linhas;
  - `apps/web/src/instant-persistence.js`: +95/-13 linhas.
- O blob Git dos dois arquivos foi comparado com o `git hash-object` do candidato testado no NITROMEG MCP QA: idênticos.
- Fonte original: patch `G699-RECONCILIAR-MARCADOR-20261129.patch` no QA privado, SHA256 `5724fe41e46bfc213ecdf8b7df47bd154eda739c71da51fd776110e4d0be9013`.

## Evidências já verificadas, sem repetição desnecessária
- Teste Node direcionado: 9 verificações PASS; módulo de armazenamento com adaptador simulado: 8 PASS.
- Chromium real + IndexedDB nativo + resposta HTTP 409 em servidor QA local: 7 verificações PASS (API simulada neste ensaio).
- **G699-WEB-API-JWT-PG17-DESCARTAVEL**: 8/8 PASS, com Chromium 159, Fastify, JWT assinado, PostgreSQL 17.12 fictício e gravação idempotente, recuperação após conflito e falhas de transporte. Verificado no log privado `/work/g699-reconciliar-marker-candidate-20261129/g699-web-api-jwt-pg17.run.log`, SHA256 `d80b379949cd63d2077c7860705d0c557d36f2c42c69f8a5a1a891130a1e9112`. O PostgreSQL descartável foi desligado e não está publicado.
- **Build completo da Web** no clone isolado com o patch: `tsc -b && vite build` PASS. Avisos não fatais de assets e chunks grandes.
- Evidências históricas PT63–PT217 e A01–A18 preservadas, sem repetição nesta entrega.

## Limites da conclusão
1. Os testes integrados exercitaram página de ensaio e módulos financeiros, **não a UI inteira** de Novo Lançamento e Editar Lançamento, nem a publicação pública.
2. A Issue #699 P0, compatibilidade das versões antigas Android e demais bloqueios financeiros e de segurança não foram formalmente encerrados.
3. Existe uma coleção de previews Render históricas, mas nenhuma ligada a esta branch + base pública de QA exclusivamente sintética. Usar produção ou QA persistente protegido como backend para validar escritas está proibido.
4. O acesso Vercel atualmente não mostra equipe/projeto disponível. A criação de um ambiente público de QA de ponta a ponta depende de serviço e banco separados, inicialização autorizada do esquema, controles de acesso e inspeção de logs. Não substituir isso por mocks apresentados como gravação confirmada.
5. NENHUM link atual pode ser rotulado honestamente como validação de novas gravações/edições desta branch.

## Próximo gate único
**G699-PREVIEW-FUNCIONAL-ISOLADO**: montar infraestrutura pública de QA **nova, distinta de produção**, com banco próprio contendo apenas dados fictícios, login de teste e backend Fastify, preferencialmente com revisão humana antes de qualquer provisionamento que implique custo/migração/escrita de schema; manter Render/Supabase produtivos e Android intactos. Validar no navegador a UI real de Novo Lançamento e Editar Lançamento, persistência/releitura/edição/estorno na camada canônica, bloqueios financeiros e ausência de duplicidade antes de fornecer URL sem cache para aprovação do usuário. Sem promover QA a produção, sem merge/deploy produtivo.

## Proibições
Não usar URLs produtivas como destino de `VITE_API_URL` da preview. Não ativar endpoints de revisão A17 por padrão, não tocar em dados reais, não manipular bancos protegidos, não alterar Android, não considerar a tela validada sem aprovação explícita.
