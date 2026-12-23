# Agenda de Barbearia

Piloto de agenda web para uma barbearia e um barbeiro. Feito com **JavaScript, HTML e CSS** puros — sem framework no navegador. O mesmo núcleo de reserva roda em dois ambientes equivalentes: um **Worker Cloudflare com D1** em produção e um servidor **Node.js 24 + SQLite** para desenvolvimento local e demonstração.

> **Fase 4 · status:** suíte completa com **1.080 testes automatizados** (0 falhas), incluindo a **corrida de concorrência 10×** no mesmo horário, empacotamento **Docker**, **CI com o mínimo de privilégio** e este guia com screenshots reais.

## Índice

- [Testes: 1.080 automatizados](#testes-1080-automatizados)
- [A corrida de concorrência 10×](#a-corrida-de-concorrência-10)
- [Screenshots](#screenshots)
- [Rodar localmente](#rodar-localmente)
- [Subir com Docker](#subir-com-docker)
- [Integração contínua (CI)](#integração-contínua-ci)
- [Segurança e LGPD](#segurança-e-lgpd)

## Testes: 1.080 automatizados

A suíte usa o encadeador de testes nativo do Node (`node --test`) e não depende de nenhum pacote npm em tempo de teste. Cobertura, da reserva ao painel:

| Bloco | O que valida |
| --- | --- |
| Reservas | fluxo do cliente, conflito de horário, remarcação, cancelamento, conclusão e *no-show*. |
| Corrida 10× | dez pedidos simultâneos no mesmo barbeiro/horário produzem **1×201** e **9×409**. |
| Migrações | a cadeia `0001→0002→0003→0004` é idempotente e preserva dados legados. |
| Segurança | XSS tratado como texto, injeção de fórmula em CSV neutralizada, privacidade sem vazar PII, auth *fail-closed* e transições inválidas em `409`. |
| Painel e lembretes | login que revela o painel, preferências de lembrete, opt-in de consentimento e envio único sob concorrência. |
| Recuperação | reconexão, rascunhos preservados e reprodução de preços após recusa. |

Resultado real da última execução (`node --test test/*.test.mjs`):

```text
tests      1080
suites     6
pass       1080
fail       0
cancelled  0
skipped    0
```

Para rodar:

```bash
npm ci
npm test                 # 1.080 testes da aplicação (Node 24 + SQLite)
npm run test:cloudflare  # Worker + D1 no emulador Miniflare
```

## A corrida de concorrência 10×

O teste mais importante da Fase 4 garante que **duas pessoas não conseguem reservar o mesmo horário**, mesmo quando dez pedidos chegam ao mesmo tempo. A trava é o índice `UNIQUE (barber_id, day, start_min)` no banco: o primeiro pedido a gravar vence, os outros nove são rejeitados sem gravar nada.

```mermaid
flowchart TD
    R1[Pedido 1] --> Slot
    R2[Pedido 2] --> Slot
    R3[Pedido 3] --> Slot
    R4[Pedido 4] --> Slot
    R5[Pedido 5] --> Slot
    R6[Pedido 6] --> Slot
    R7[Pedido 7] --> Slot
    R8[Pedido 8] --> Slot
    R9[Pedido 9] --> Slot
    R10[Pedido 10] --> Slot
    Slot{{"10 pedidos simultâneos:<br/>mesmo barbeiro e mesmo horário"}} --> Lock{"Trava UNIQUE no SQLite<br/>barber_id + day + start_min"}
    Lock -->|"1 pedido vence"| OK["HTTP 201<br/>código BRB-XXXX-XXXX"]
    Lock -->|"9 pedidos perdem"| CF["HTTP 409<br/>código slot_conflict"]
    OK --> DB[("1 reserva ativa no banco;<br/>as 9 perdidas não gravam nada")]
    CF -.-> DB
```

O teste afirma, no banco e na grade pública: exatamente **um** `201`, **nove** `409` com código `slot_conflict`, **uma** reserva ativa para o dia e horário, e o horário vencedor **some** da grade `/api/slots` enquanto o vizinho continua livre. O mesmo cenário é repetido contra o D1 no Miniflare (`test/cloudflare-check.mjs`).

## Screenshots

Quatro telas reais da demo rodando localmente (dados fictícios):

**1. Cliente — agenda no desktop**

![Cliente no desktop](docs/screenshots/01_cliente_desktop.png)

**2. Cliente — agenda no celular**

![Cliente no celular](docs/screenshots/02_cliente_mobile.png)

**3. Minha reserva — consulta por código e telefone**

![Minha reserva](docs/screenshots/03_minha_reserva.png)

**4. Painel do barbeiro — reservas do dia**

![Painel do barbeiro](docs/screenshots/04_painel_barbeiro.png)

## Rodar localmente

Jeito mais simples no Windows (dá dois cliques em **`iniciar.bat`** — ele encontra o Node, sobe o servidor e abre o navegador):

```text
Cliente  : http://127.0.0.1:8787/
Minha    : http://127.0.0.1:8787/minha-reserva
Painel   : http://127.0.0.1:8787/painel
```

Pelo terminal, em qualquer sistema:

```bash
npm ci
npm run dev        # ou: node local/server.mjs
```

Sem `ADMIN_KEY` no `.env`, a demo usa a chave fixa de teste `piloto-local-chave-de-teste-2026`. **Use apenas dados fictícios.**

## Subir com Docker

A imagem é mínima (Node 24 + `node:sqlite`, sem dependências npm em runtime), roda com **usuário sem privilégio** e guarda o SQLite em um **volume persistente**:

```bash
docker compose up --build      # http://127.0.0.1:8787
```

O container exige `ADMIN_KEY` no `.env` (copie de `.env.example` e defina uma chave forte com 24+ caracteres): como ele escuta em `0.0.0.0`, sem chave própria o servidor recusa subir, evitando expor a chave demo pública na rede. Para demo apenas em `127.0.0.1`, rode `node local/server.mjs` direto. O `.dockerignore` impede que segredos, testes, documentação e bancos locais entrem na imagem.

## Integração contínua (CI)

O workflow **`.github/workflows/ci.yml`** roda em push/PR na `main` e sob demanda, com **`permissions: contents: read`** (mínimo privilégio) e duas tarefas:

- **Testes Node e integração Miniflare/D1** — `npm ci`, os 1.080 testes e o Worker+D1 no emulador, publicando a contagem no resumo da execução.
- **Build da imagem Docker** — compila a imagem e faz um *smoke test* na rota `/api/public`.

O workflow **não publica** a agenda, **não precisa de segredos** e não envia WhatsApp ou e-mail a destinatários reais.

## Segurança e LGPD

- **Auth *fail-closed*:** toda a área administrativa devolve `401` sem sessão válida; sessão expirada com assinatura HMAC válida ainda é recusada.
- **XSS:** payloads em nome de cliente, serviço e motivo de bloqueio são sempre tratados como texto; nenhum arquivo de interface usa `innerHTML`/`eval`.
- **CSV:** campos que começariam com fórmula (`=`, `+`, `-`, `@`) são neutralizados com aspa de proteção.
- **Privacidade:** a grade pública e o *lookup* nunca vazam dados de terceiros; erros de consulta são indistinguíveis (anti-enumeração).
- **Dados:** o banco local fica em `local/data/` (ignorado pelo git); no Docker, em um volume. Migrações idempotentes preservam o histórico.

---

Veja [o guia do piloto](LEIA-ME.md) para experimentar localmente e [a verificação anterior](VERIFICACAO.md) para entender a diferença entre teste automatizado, navegador e operação real.