# Relatório de Segurança — Agenda da Barbearia

> Aviso: análise assistida por IA + scripts passivos **não substituem** pentest
> profissional contínuo nem monitoramento. Este relatório é um ponto de partida.
>
> Regra de redação aplicada: valores completos de chaves/tokens **nunca** são
> reproduzidos; segredos aparecem mascarados (`**** (len=N)`).

## 1. Resumo executivo

- **Aplicação / versão / commit:** `agenda-barbearia` — Cloudflare Worker + D1
  (produção) e Node.js 24 + `node:sqlite` (local/Docker). Branch `main`,
  commit `ed9b2df` ("feat: fase 4"), remote `github.com/ryan-cardoso/agenda-barbearia`.
- **Escopo testado:** todo o código-fonte do repositório local (100% lido),
  histórico git (5 commits locais + objetos das branches remotas `qa/*` no pack),
  configurações (Docker, CI, wrangler), dependências (lockfile) e integrações
  (Google Apps Script, WhatsApp Business). Sem acesso a produção/remoto.
- **Período dos testes:** 22/12/2026.
- **Autorização:** o usuário (Ryan Cardoso, dono do repositório — identidade
  confirmada nos metadados git) autorizou no chat, em 22/12/2026, auditoria local
  completa com testes ativos não destrutivos em localhost.
- **Resultado geral:** **0 crítica, 0 alta, 1 média (corrigida e retestada), 3 baixas, 10 informativas.**
- **Verificação dinâmica (22/12/2026):** com Node 24.24.0 e Git 2.56.0 fornecidos pelo
  usuário — suíte `node --test`: **1080/1080 passando**; 30 testes dinâmicos em
  localhost (banco temporário, dados fictícios): todos os comportamentos de segurança
  confirmados; `headers-check.ps1`: headers críticos OK. Detalhes no anexo.
- **Risco global: Baixo.** O código está em nível acima da média para um projeto
  desse porte: SQL 100% parametrizado, comparações em tempo constante, fail-closed,
  CSP estrita, CSRF por Origin + SameSite, rate limiting atômico, triggres de
  integridade no banco, trilha de auditoria LGPD e suíte própria com 1.080 testes.

## 2. Metodologia

**Fases executadas:**

1. **Reconhecimento** — stack, rotas, superfícies (API pública, admin, webhooks,
   cron, CI/CD, integrações), fluxo de dados.
2. **SAST (OWASP Top 10:2025)** — leitura integral de `src/worker.mjs`,
   `src/reminders.mjs`, `src/reports.mjs`, `src/time.mjs`, `local/server.mjs`,
   `public/*` (3 HTML + 4 mjs), `migrations/*` (4), `integrations/google-mail.gs`,
   `Dockerfile`, `docker-compose.yml`, `.github/workflows/ci.yml`, docs e testes.
3. **Dependências/supply chain** — revisão do `package-lock.json` + consulta a
   Snyk/Aikido/npmscan para `wrangler@4.170.0`, `esbuild@0.28.2`, `workerd`,
   `unenv`, `miniflare`, `youch`.
4. **Segredos** — varredura regex no working tree (`secret-scan.ps1` da skill) +
   varredura **manual de todos os objetos git** (68 loose + 170 do pack, 380 KB
   descomprimidos) com scanner próprio em C#/PowerShell (zlib/DeflateStream),
   incluindo validação de entropia e comparação com fixtures conhecidos.
5. **Auth/sessão/CSRF, controle de acesso, SSRF, injeção, upload, lógica/LGPD,
   frontend, borda/proxy, banco** — conforme checklist da skill.

**Limitações (importante):**

- A auditoria inicial (estática) foi conduzida **sem runtime** nesta máquina; o
  reteste de 22/12/2026 usou **Node.js 24.24.0 e Git 2.56.0** fornecidos pelo
  usuário (caminhos em `.cache\codex-runtimes\...`): suíte `node --test`
  (**1080/1080**), testes dinâmicos em localhost (banco temporário, porta 8790,
  dados fictícios) e `headers-check.ps1` contra `127.0.0.1`.
- **npm/npx e Docker continuam indisponíveis** (o Node fornecido não traz `npm.cmd`;
  não há Docker): `npm ci`, `npm audit` e `npm run test:cloudflare` (Miniflare/D1)
  não puderam rodar localmente sem download de pacotes do registry — registrado a
  pedido do usuário. O CI já executa `test:cloudflare` a cada push; `npm audit` foi
  suprido por revisão do lockfile + Snyk/Aikido/npmscan.
- O histórico git foi varrido com scanner próprio (zlib/DeflateStream, sem binário
  git) **e** com o git real (`secret-scan.ps1 -Git`), com a mesma conclusão. Cobertura:
  todos os objetos loose e do pack; objetos delta varridos como fluxo bruto
  (suficiente para detectar segredos inseridos/removidos).
- `secret-scan.ps1` e o scanner próprio usam **regex** e não substituem
  gitleaks/trufflehog.

## 3. Achados

### [MED-01] `docker compose` padrão expõe a chave demo pública em 0.0.0.0
- **Severidade**: Média
- **Categoria**: A02 Security Misconfiguration (deploy)
- **Local**: `docker-compose.yml:10-15`, `Dockerfile:21`, `local/server.mjs:117-131`
- **Descrição**: sem `.env` com `ADMIN_KEY`, o container sobe com a chave fixa de
  demo (`pilot**** (len=32)`, pública no README/LEIA-ME/`iniciar.bat`) escutando em
  `HOST=0.0.0.0` e publicada em `8787:8787` (todas as interfaces do host). Em um
  VPS ou rede compartilhada, qualquer pessoa alcança o painel e autentica com a
  chave pública: vê nomes/telefones de clientes, exporta CSV, cancela/move reservas,
  altera serviços e expediente.
- **Evidência**:
  ```
  docker-compose.yml: ADMIN_KEY: ${ADMIN_KEY:-}   (vazio → demo)
  Dockerfile:        ENV HOST=0.0.0.0 PORT=8787
  server.mjs:        key=demoKey, demo=true → ALLOW_DEMO_KEY='true' → keyOk()=true
  ```
  Mitigações já existentes: `productionAdminKey()` recusa a chave demo em modo
  não-demo; no Worker de produção a chave demo só funciona com o segredo
  `ALLOW_DEMO_KEY` explicitamente definido; docs avisam "somente experimentação
  local". Ainda assim, o padrão publicar em todas as interfaces é um footgun.
- **Impacto**: exposição do painel admin (PII de clientes) se o compose rodar em
  máquina exposta sem `.env`.
- **Remediação** (aplicada a opção 1):
  1. Em `server.mjs`, recusar subir quando `ADMIN_KEY` não for válida **e** `HOST`
     não for loopback (`127.0.0.1`/`localhost`/`[::1]`/`::1`);
  2. comentário do `docker-compose.yml` atualizado (ADMIN_KEY obrigatória no
     container); smoke test do CI agora passa `ADMIN_KEY` sintética;
  3. seção Docker do README atualizada (chave obrigatória; demo loopback via
     `node local/server.mjs`).
- **Status**: **Corrigido (22/12/2026)** — diff: `local/server.mjs` (+9),
  `docker-compose.yml`, `.github/workflows/ci.yml`, `README.md`.
- **Reteste**: 22/12/2026 — (a) `HOST=0.0.0.0` sem chave → **recusado, exit 1**,
  mensagem clara; (b) `HOST=0.0.0.0` + `ADMIN_KEY` própria → sobe e responde 200;
  (c) demo loopback inalterada: suíte completa **1080/1080** + testes dinâmicos OK. ✅

### [LOW-01] Ausência de HSTS (`Strict-Transport-Security`)
- **Severidade**: Baixa
- **Categoria**: A02 Security Misconfiguration
- **Local**: `src/worker.mjs:5-8` (`pageHeaders`)
- **Descrição**: as páginas não enviam `Strict-Transport-Security`. Em
  `workers.dev`/domínio próprio todo o tráfego já é HTTPS, mas sem HSTS um
  downgrade inicial (primeiro acesso http) não é protegido pelo navegador.
- **Remediação**: habilitar "Always Use HTTPS" + HSTS no painel Cloudflare (edge)
  ou adicionar o header no Worker:
  `Strict-Transport-Security: max-age=31536000; includeSubDomains`
  (somente em produção; inválido em http local).
- **Status**: Aberto. **Reteste**: pendente.

### [LOW-02] Logout não revoga a sessão no servidor (janela de até 12 h)
- **Severidade**: Baixa
- **Categoria**: A07 Authentication Failures
- **Local**: `src/worker.mjs:37-43,590-604`
- **Descrição**: a sessão é um token HMAC stateless (`exp.nonce.sig`, 12 h).
  `/api/admin/logout` limpa o cookie, mas o token continuaria válido até expirar
  se já tiver sido copiado (ex.: computador compartilhado na barbearia). Roteação
  de `ADMIN_KEY` invalida todas as sessões (mecanismo existente).
- **Remediação**: aceito como design (app mono-usuário) ou adicionar allowlist de
  nonce revogado em D1/TTL curto. Documentar que trocar a `ADMIN_KEY` derruba
  todas as sessões.
- **Status**: Aberto (baixo). **Reteste**: n/a.

### [LOW-03] Auditoria/alerta cobre só anonimização LGPD
- **Severidade**: Baixa
- **Categoria**: A09 Security Logging and Alerting Failures
- **Local**: `migrations/0004_fase3.sql`, `src/worker.mjs:434-464`
- **Descrição**: `audit_log` registra apenas `anonymize`. Ações administrativas
  sensíveis (cancelar, remarcar, alterar expediente/serviços/preços, bloquear,
  exportar CSV) não geram trilha; falhas de login/429 não geram alerta nem
  escalonamento (apém do rate limit por IP).
- **Remediação**: opcional — estender `audit_log` para outras ações admin e/ou
  alerta (ex.: e-mail/Worker de notificação após N 401/429). Para 1 barbeiro,
  risco aceitável; manter ciente.
- **Status**: Aberto (baixo). **Reteste**: n/a.

### [INF-01..08] Informativas

| ID | Observação | Local |
| --- | --- | --- |
| INF-01 | GitHub Actions fixadas por tag (`checkout@v4`, `setup-node@v4`) em vez de SHA — hardening sugerido pela skill; risco baixo (reputação/compromisso de tag) | `.github/workflows/ci.yml:28-33,72-74` |
| INF-02 | `wrangler@4.170.0` sem advisory conhecida (Snyk/Aikido: 0 vulns; GHSA-36p8-mvp6-cv38 de command injection foi corrigida em 4.59.1 — versão não afetada). Há 4.176.0 disponível; atualizar por rotina, não por urgência | `package.json:14` |
| INF-03 | `esbuild@0.28.2` sem advisory nesta versão; o problema CWE-59 reported em 12/2026 afeta `esbuild --serve` (dev server), não usado aqui (wrangler só faz bundle; app não tem `node_modules` em runtime) | lockfile |
| INF-04 | README afirma trava `UNIQUE (barber_id, day, start_min)`; na verdade é um índice **não único** + trigger `booking_no_overlap_insert/update` (por barbeiro). O trigger é mais forte (cobre sobreposição, não só início exato) — corrigir o texto | `README.md:51` vs `migrations/0003_barbers.sql:90-110` |
| INF-05 | Sem política de retenção/purga de reservas antigas (docs já mandam "planeje retenção e backup antes de operar em escala"); considerar job anual de anonimização/apagação | `LEIA-ME.md:34` |
| INF-06 | `/api/slots` e `/api/public` sem rate limit (leituras públicas — scraping possível, mas os dados já são públicos; `/api/book` tem 16/h) | `src/worker.mjs:564-565` |
| INF-07 | Com `TRUST_PROXY=true`, rate limit e CSRF confiam em `X-Forwarded-For/Host` — exige proxy que sanitize esses headers. Padrão `false` é seguro; documentado no `.env.example` | `src/worker.mjs:61-73,84-93` |
| INF-08 | `workerd`/`esbuild`/`unenv` rodam postinstall que baixa binários (padrão do ecossistema, fixados por integridade no lockfile; só dev/deploy, nunca em runtime do app) | `package-lock.json` |
| INF-09 | Header `Permissions-Policy` ausente (hardening: restringe câmera/microfone/geolocalização do navegador) — apontado pelo `headers-check.ps1` | `src/worker.mjs:5-8` |
| INF-10 | CSP sem `object-src 'none'` explícito (`default-src 'self'` já cobre objetos da mesma origem; explícito seria mais estrito) — apontado pelo `headers-check.ps1` | `src/worker.mjs:6` |

## 4. Boas práticas observadas (não "conserte" o que está certo)

**A01 Controle de acesso**
- Toda `/api/admin/*` exige `signedIn()` com **fail-closed** (exceção ⇒ 401/500, nunca libera).
- Lookup/cancelamento do cliente exigem código **e** telefone (comparação HMAC em tempo
  constante); erro genérico único ⇒ sem enumeração; telefone nunca vai para URL.
- Sem SSRF: `emailUrl()` faz allowlist estrita (`https` + `script.google.com` +
  `/macros/s/<id>/exec`); WhatsApp só `graph.facebook.com` com versão/ID validados.
- Sem open redirect (nenhum parâmetro de redirect).

**A02 Configuração**
- CSP estrita (`script-src 'self'`, sem `unsafe-inline`), `X-Content-Type-Options`,
  `X-Frame-Options: DENY`, `frame-ancestors 'none'`, `base-uri 'none'`, `form-action 'self'`.
- Sem CORS habilitado (same-origin); sem reflexão de Origin.
- Cookies `HttpOnly` + `SameSite=Strict` + `Secure` (exceto http em localhost);
  `Max-Age` 12 h; logout limpa cookie.
- Erros genéricos; log só do `name` do erro (sem stack/PII/segredo); corpo limitado a
  8 KB com verificação de content-length **e** do stream (chunked); 415/413/400 seguros.

**A03 Supply chain**
- **Zero dependências npm em runtime** (só `wrangler` dev); imagem Docker sem `node_modules`;
  lockfile commitado com integridade; `npm ci` no CI.
- CI com `permissions: contents: read`, `persist-credentials: false`, resultados via `env`
  (sem interpolar `github.event.*` em `run:` — commentado no próprio workflow), sem segredos.

**A04 Criptografia**
- `ADMIN_KEY` ≥ 24 chars; chave demo bloqueada em produção (`productionAdminKey` + `keyOk`
  + `ALLOW_DEMO_KEY`); comparações em tempo constante (`eq`) para sessão, login e telefone.
- HMAC-SHA256 (sessões, rate-limit, telefone, webhook de e-mail); `crypto.getRandomValues`
  para códigos (40 bits: 8×5) e nonces; sessão `exp.nonce.sig` com nonce único por login.

**A05 Injeção**
- SQL 100% parametrizado; `IN (...)` montado só com placeholders.
- XSS: frontend todo via `textContent`/`createElement` (helper `node()`); zero
  `innerHTML`/`eval`/`document.write`; sem script inline; links externos com
  `rel="noopener noreferrer"`; CSP bloqueia inline.
- CSV: células iniciadas por `= + - @ \t \r` neutralizadas com `'`; campos com `";CR/LF`
  entre aspas; BOM UTF-8 + `;` (Excel pt-BR).
- Path traversal: `resolve` + `startsWith(root+sep)` + allowlist de extensão
  (`.html/.css/.mjs`); `decodeURIComponent` com try/catch.
- Prototype pollution: sem merge/clone profundo de input; `Object.hasOwn` em mapas de
  rótulos (`labels`, `presetNames`).
- CRLF/header: `line()` remove controles; e-mail validado RFC-style no Worker **e** no
  Apps Script; assunto sem `\r\n`; cookie nunca recebe input do usuário.
- ICS com escape RFC 5545 + folding; wa.me com `encodeURIComponent` + dígitos validados.
- Sem funcionalidade de upload (superfície inexistente).

**A06 Design/LGPD**
- Preço/duração **sempre** do banco (INSERT…SELECT revalida `cents/minutes`; `quoteCents`
  é só UX) — cliente não manipula valor.
- Dupla reserva impossível: trigger no banco (por barbeiro) + guards no INSERT + retry
  de colisão de código + teste de corrida 10×; remarcação com trava otimista
  (`reminder_version`).
- Rate limits atômicos (`ON CONFLICT … RETURNING`): book 16/h, login 8/15min,
  lookup 10/15min, cancel 6/15min, por IP assinado (HMAC).
- LGPD: endpoint de anonimização (id/código/telefone) com `audit_log`; PII fora de logs
  e URLs; consulta por POST; grade pública nunca expõe terceiros; consentimento
  obrigatório para lembrete (`consent===true`).

**A07/A08/A10**
- CSRF: toda mutação é POST + checagem de `Origin` contra origem efetiva
  (`PUBLIC_ORIGIN`/TRUST_PROXY) + SameSite=Strict.
- Webhook (Apps Script): HMAC + janela ±180 s + idempotência por cache (900 s) +
  comparação em tempo constante + validação de campos; lock do script.
- Fail-closed em todo ponto (config ausente ⇒ 503; auth inválida ⇒ 401; trigger aborta).
- Timeouts (`AbortSignal.timeout(16000)`) e estados `failed/skipped` no agendador de
  lembretes (sem retry infinito, sem fail-open); claim atômico por `reminder_version`.
- Sem ReDoS: regex simples/ancoradas, input limitado (8 KB, campos com `slice`).
- Banco: CHECK constraints (enums/faixas), triggers de sobreposição, FKs, índices parciais.

**Frontend/borda**
- Tokens só em cookie HttpOnly (nada em `localStorage`); TRUST_PROXY=false por padrão;
  server local apaga `cf-connecting-ip`/XFF quando não confiado; origem do cookie
  deriva de `PUBLIC_ORIGIN`/URL real.

## 5. Recomendações prioritárias

1. ~~[MED-01]~~ **Concluído (22/12/2026):** servidor recusa `HOST` não-loopback sem
   `ADMIN_KEY` válida; compose/CI/README atualizados; retestado (3 cenários, ver MED-01).
2. ~~Passe dinâmico~~ **Concluído (22/12/2026):** `node --test` **1080/1080**, testes
   de rotas em localhost e `headers-check.ps1` executados (anexo). Pendente apenas o
   que exige `npm` (indisponível): `npm ci`, `npm audit`, `npm run test:cloudflare` —
   o CI cobre `test:cloudflare` a cada push.
3. [INF-01] Fixar actions por SHA (`actions/checkout@<sha> # v4`) e [INF-02] atualizar
   `wrangler` por rotina na próxima janela de dependências.
4. [LOW-01] Ligar HSTS/Always-HTTPS no edge Cloudflare ao publicar; considerar
   [INF-09] `Permissions-Policy` e [INF-10] `object-src 'none'` no mesmo passe.
5. [INF-04] Corrigir o texto do README (trigger ≠ índice UNIQUE) para não induzir
   manutenção errada.

## 6. Privacidade / LGPD

- **PII tratados**: nome, telefone, e-mail de lembrete, código de reserva; valores
  financeiros. Aparição: banco (necessário), CSV admin (negócio, autenticado),
  e-mail/WhatsApp de lembrete (consentimento explícito `consent===true`, revogável
  por cancelamento/remarcação/anonimização).
- **Não aparece em**: logs (só `name` do erro), URLs (lookup por POST; telefone
  comparado via HMAC sem persistir na URL), mensagens de erro (genéricas), grade
  pública (só 1º nome do dono da reserva, após código+telefone).
- **Anonimização**: `/api/admin/anonymize` (id/código/telefone) substitui cliente por
  "Cliente anonimizado", limpa telefone/e-mail e cancela lembretes pendentes, com
  `audit_log`. Preserva valores/serviço/data para estatística.
- **Retenção**: sem purga automática (INF-05); docs orientam planejar retenção/backup
  antes de dados reais. Sugerir política formal (ex.: anonimizar após 12-24 meses).
- **Apps Script/WhatsApp**: segredos só em env/propriedades do script; token WhatsApp
  nunca vai ao cliente (teste dedicado no `reminder.test.mjs`); URL do Apps Script com
  allowlist no Worker.

## 7. Anexos

**Comandos/ferramentas executados (sem segredos):**
- Leitura integral de 27 arquivos (src, public, migrations, local, integrations, CI, docs).
- `secret-scan.ps1` (skill) no working tree: 17 hits — todos fixtures de teste
  (`chave-sintetica-apenas-para-testes`, `token-ficticio-para-testes-locais`,
  `chave-cloudflare-teste-local-2026`, etc.).
- Scanner git próprio (PowerShell + C#/Add-Type, zlib via DeflateStream): 68 objetos
  loose + pack `792d659d…` (170 objetos: 16 commits, 30 trees, 47 blobs, 77 ofs-delta;
  380.508 bytes descomprimidos) — 10 hits, todos em blobs de teste/docs
  (`test/cloudflare-check.mjs` versões antigas, `matriz-estresse`, `reliability`,
  `google-mail.gs`), entropia 3,3–3,8 bits/char (fixtures legíveis, não credenciais),
  incluindo falsos positivos de expressões de código (`secret = PropertiesService…`).
  **Conclusão: nenhum segredo real no histórico.**
- `.git/config`: remote sem credencial embutida; `.gitignore` cobre `.env`, bancos
  SQLite, `.dev.vars*`; `.dockerignore` exclui segredos/docs/testes da imagem.
- Consulta web: Snyk/Aikido/npmscan/GHSA para wrangler 4.170.0, esbuild 0.28.2.

**Reteste dinâmico (22/12/2026, Node 24.24.0 + Git 2.56.0 fornecidos pelo usuário):**

- `node --test test/*.test.mjs` → **1080 tests, 1080 pass, 0 fail** (6 suites, ~22 s),
  executado após a correção do MED-01.
- Testes de rotas em localhost (Node 24 + `fetch`, banco temporário, porta 8790,
  dados fictícios): **28 PASS diretos + 2 artefatos de teste resolvidos a favor do app**:
  - `POST /api/admin/data` sem sessão → **401** com `Origin` same-origin e **403** sem
    `Origin` (CSRF dispara antes da auth — fail-closed em ambas as camadas); o teste
    esperava 401 no caso sem Origin (expectativa do teste estava errada, app correto).
  - `export.csv` → BOM presente nos **bytes brutos** (`EF BB BF`) + `text/csv;
    charset=utf-8` + `Content-Disposition: attachment` com filename seguro; `res.text()`
    remove o BOM por padrão (TextDecoder), o que mascarava a checagem.
  - Confirmados ao vivo: CSP sem `unsafe-inline`, `nosniff`, `X-Frame-Options: DENY`,
    `Referrer-Policy: no-referrer`, sem `Server`/`X-Powered-By`; login demo → cookie
    `HttpOnly`+`SameSite=Strict` (sem `Secure` em http local, como esperado); admin
    401 sem sessão; CSRF 403 (Origin forâneo e ausente); reserva 201 + código BRB e
    conflito 409 `slot_conflict` no mesmo horário (trigger do banco); lookup código+
    telefone 200 e telefone errado 404 genérico **sem PII**; rate limit de login
    8/900 s → `401×7, 429`; traversal `%2e%2e` e `..%2f` → 404; `/styles.css` → 200;
    logout → `Max-Age=0`.
- `headers-check.ps1 -Url http://127.0.0.1:8794/ -TestCorsReflection` → CSP/nosniff/
  DENY/no-referrer OK; HSTS N/A (http local); `Permissions-Policy` ausente (INF-09);
  `object-src 'none'` ausente (INF-10); Origin de teste **não** refletido (sem CORS);
  sem exposure de `Server`/`X-Powered-By`.
- MED-01 retestado em 3 cenários: recusa (exit 1) sem chave em `0.0.0.0`; sobe com
  chave própria em `0.0.0.0`; demo loopback intacta (suíte 1080/1080).
- `secret-scan.ps1 -Git` (git 2.56.0) no repositório → 46 hits mascarados no histórico,
  todos os valores já classificados na varredura manual como fixtures de teste
  (entropia 3,3–3,8 bits/char; contextos de código de teste). **Nenhum segredo real.**

**Status OWASP Top 10:2025 (resumo):**

| Categoria | Status |
| --- | --- |
| A01 Broken Access Control / SSRF / Open Redirect | ✅ ok |
| A02 Security Misconfiguration | ✅ MED-01 corrigido/retestado; LOW-01 (HSTS) pendente |
| A03 Supply Chain / CI-CD | ✅ ok (INF-01..03) |
| A04 Cryptographic Failures | ✅ ok (LOW-02 janela de sessão) |
| A05 Injection / XSS / Prototype Pollution / CSV | ✅ ok |
| A06 Insecure Design / LGPD | ✅ ok (INF-05 retenção) |
| A07 Authentication Failures | ✅ ok (LOW-02) |
| A08 Integrity (webhook/DB) | ✅ ok |
| A09 Logging & Alerting | ⚠️ LOW-03 |
| A10 Exceptional Conditions / ReDoS / fail-open | ✅ ok (fail-closed) |

*Relatório gerado em 22/12/2026. Após correções, reexecutar as fases aplicáveis e
atualizar o status de cada achado (seção "Reteste").*