# Agenda de Barbearia

[![CI](https://github.com/ryan-cardoso/agenda-barbearia/actions/workflows/ci.yml/badge.svg)](https://github.com/ryan-cardoso/agenda-barbearia/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Sistema de agendamento web para barbearias (**com suporte a múltiplos barbeiros**) desenvolvido com **JavaScript, HTML e CSS** puros — sem dependência de frameworks no navegador. O mesmo núcleo de agendamento e regras de negócio executa em dois ambientes equivalentes: **Cloudflare Worker com D1** em produção e um servidor **Node.js 24 + `node:sqlite`** para desenvolvimento local e contêineres Docker.

> **Destaques técnicos:** suíte com **1.080 testes automatizados** (0 falhas), validação de corrida de concorrência **10×** no mesmo horário (Node e Miniflare/D1), auditoria de segurança **OWASP Top 10:2025** ([`RELATORIO-SEGURANCA.md`](RELATORIO-SEGURANCA.md) — **risco global BAIXO**), empacotamento **Docker** e este guia com capturas reais de tela.

---

## Índice

- [Funcionalidades](#funcionalidades)
- [Testes: 1.080 automatizados](#testes-1080-automatizados)
- [A corrida de concorrência 10×](#a-corrida-de-concorrência-10)
- [Screenshots](#screenshots)
- [Rodar localmente](#rodar-localmente)
- [Subir com Docker](#subir-com-docker)
- [Integração contínua (CI)](#integração-contínua-ci)
- [Segurança e LGPD](#segurança-e-lgpd)
- [Auditoria de Segurança (Red Team)](#auditoria-de-segurança-red-team)

---

## Funcionalidades

### Para o Cliente (Mobile-First)
- **Agendamento guiado e sem atrito:** fluxo estruturado em etapas (Serviço/Combo → Barbeiro → Data e Horário livre → Nome e Telefone → Confirmação).
- **Tratamento de conflito amigável:** caso dois clientes disputem o mesmo horário simultaneamente, quem perde recebe aviso claro (`409 Conflict`), mantém seus dados preenchidos e tem horários livres próximos destacados imediatamente.
- **Confirmação e WhatsApp (`wa.me/`):** código de reserva exclusivo de alta entropia (formato `BRB-XXXX-XXXX`), download de arquivo de calendário `.ics` e botão direto para confirmar ou tirar dúvidas pelo WhatsApp sem custo com APIs pagas.
- **Minha Reserva (`/minha-reserva`):** página pública onde o próprio cliente consulta ou cancela o atendimento usando código e telefone, com proteção estrita contra enumeração de dados de terceiros.

### Para o Barbeiro e Administração (`/painel`)
- **Gestão de equipe:** cadastro, renomeação e desativação de múltiplos barbeiros preservando o histórico de atendimentos antigos.
- **Agenda diária e semanal:** visualização clara de compromissos com filtros por profissional e por data.
- **Máquina de estados estrita:** transições de ciclo de vida (`Agendado`, `Confirmado`, `Concluído`, `Não Compareceu`, `Cancelado`), onde estados terminais não retrocedem e transições inválidas são rejeitadas com `409`.
- **Bloqueios de expediente:** presets rápidos de `Almoço`, `Folga` e `Bloqueio Geral`, aplicáveis para um profissional específico ou para toda a equipe.
- **Assistente de combos:** criação de pacotes no catálogo somando automaticamente durações e valores de múltiplos serviços, com opção de desconto percentual ou fixo.
- **Painel financeiro e ocupação:** apuração de faturamento realizado, previsão de faturamento futuro, serviços mais demandados e taxa de ocupação real da grade de trabalho.
- **Exportação CSV protegida:** download da agenda em formato compatível com Excel do Brasil (BOM UTF-8 e delimitador `;`) com blindagem ativa contra *CSV Formula Injection*.
- **Conformidade LGPD:** rotina administrativa com confirmação explícita para anonimizar dados de contato de clientes antigos, preservando a integridade das métricas financeiras.

---

## Testes: 1.080 automatizados

A suíte utiliza o executor nativo do Node (`node --test`) e não depende de pacotes npm externos em tempo de execução de teste:

| Bloco | O que valida |
|---|---|
| **Reservas** | Fluxo do cliente, conflito de horário, remarcação, cancelamento, conclusão e *no-show*. |
| **Corrida 10×** | Dez pedidos concorrentes no mesmo barbeiro e horário produzem **1×201** e **9×409**. |
| **Migrações** | A cadeia `0001 → 0002 → 0003 → 0004` é idempotente e preserva dados legados. |
| **Segurança** | XSS tratado como texto, injeção de fórmula em CSV neutralizada, privacidade sem vazar PII, auth *fail-closed* e transições inválidas em `409`. |
| **Painel e lembretes** | Autenticação, preferências de lembrete, opt-in de consentimento e envio atômico sob concorrência. |
| **Recuperação** | Reconexão de rede, rascunhos preservados e integridade de preços após recusa. |

Resultado real da suíte completa (`node --test test/*.test.mjs`):

```text
tests      1080
suites     6
pass       1080
fail       0
cancelled  0
skipped    0
```

Comandos de execução:

```bash
npm ci
npm test                 # 1.080 testes da aplicação (Node 24 + SQLite)
npm run test:cloudflare  # Worker + D1 no emulador Miniflare
```

---

## A corrida de concorrência 10×

O teste garante que **duas pessoas não conseguem reservar horários conflitantes com o mesmo profissional**, mesmo quando dez pedidos chegam exatamente no mesmo milissegundo e com serviços de durações diferentes.

A consistência é garantida por uma estratégia em duas camadas:
1. **Verificação transacional atômica:** escrita condicional (`INSERT ... SELECT`) e locks imediatos (`BEGIN IMMEDIATE` no runtime local Node).
2. **Garantia por triggers de intervalo no banco:** triggers SQLite por `barber_id` que rejeitam qualquer interseção temporal de horários ativos.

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
    Slot{{"10 pedidos simultâneos:<br/>mesmo barbeiro e horário sobreposto"}} --> Lock{"Escrita condicional +<br/>triggers de sobreposição por barbeiro"}
    Lock -->|"1 pedido grava"| OK["HTTP 201<br/>código BRB-XXXX-XXXX"]
    Lock -->|"9 pedidos colidem"| CF["HTTP 409<br/>código slot_conflict"]
    OK --> DB[("1 reserva gravada no banco;<br/>as 9 colidentes são descartadas")]
    CF -.-> DB
```

O teste confirma no banco e na API: exatamente **um** `201`, **nove** `409` com código `slot_conflict`, apenas **uma** reserva ativa para o intervalo, e a retirada imediata do horário ocupado na rota pública `/api/slots`. O mesmo comportamento é validado contra o banco Cloudflare D1 usando o Miniflare (`test/cloudflare-check.mjs`).

---

## Screenshots

Capturas da aplicação em execução com dados demonstrativos fictícios:

**1. Cliente — agenda no desktop**

![Cliente no desktop](docs/screenshots/01_cliente_desktop.png)

**2. Cliente — agenda no celular**

![Cliente no celular](docs/screenshots/02_cliente_mobile.png)

**3. Minha reserva — consulta por código e telefone**

![Minha reserva](docs/screenshots/03_minha_reserva.png)

**4. Painel do barbeiro — visão da agenda e gestão**

![Painel do barbeiro](docs/screenshots/04_painel_barbeiro.png)

---

## Rodar localmente

No Windows, execute o arquivo de lote **`iniciar.bat`** (ele localiza o runtime Node, inicializa a aplicação e abre o navegador automaticamente):

```text
Cliente     : http://127.0.0.1:8787/
Minha       : http://127.0.0.1:8787/minha-reserva
Painel Adm  : http://127.0.0.1:8787/painel
```

Pelo terminal:

```bash
npm ci
npm run dev        # ou: node local/server.mjs
```

Em ambiente local sem `ADMIN_KEY` definida no `.env`, o servidor opera em modo demonstrativo com a chave `piloto-local-chave-de-teste-2026`. Utilize exclusivamente dados fictícios em testes locais.

---

## Subir com Docker

A imagem Docker utiliza base limpa (Node 24 + `node:sqlite`), executa com **usuário sem privilégios de root** e persiste o banco SQLite em um volume isolado:

```bash
docker compose up --build      # http://127.0.0.1:8787
```

O contêiner exige a definição de uma `ADMIN_KEY` forte (24+ caracteres) no arquivo `.env`: ao vincular na interface `0.0.0.0`, o servidor recusa a inicialização caso a chave padrão de demonstração esteja ativa, prevenindo a exposição involuntária do painel administrativo. O arquivo `.dockerignore` impede que arquivos locais de banco, testes e documentação interna entrem na imagem.

---

## Integração contínua (CI)

O fluxo de automação em **`.github/workflows/ci.yml`** é executado em `push` e `pull_request` na branch `main`:
- **Privilégios mínimos:** opera estritamente com `permissions: contents: read`.
- **Validação de testes:** executa `npm ci`, a suíte com os 1.080 testes da aplicação e o emulador Miniflare para Cloudflare Worker/D1.
- **Validação de imagem:** constrói o contêiner Docker e realiza teste de integridade (*smoke test*) na rota `/api/public`.

---

## Segurança e LGPD

- **Autenticação *fail-closed*:** todas as rotas administrativas exigem cookie de sessão assinado com HMAC. Sessões expiradas ou inválidas são sumariamente rejeitadas com `401`.
- **Proteção contra XSS:** nomes de clientes, serviços e anotações são renderizados via nós de texto do DOM (`textContent`); a interface não utiliza `innerHTML`, `document.write` nem `eval`.
- **Proteção contra CSV Formula Injection:** na exportação de relatórios, qualquer célula iniciada pelos caracteres `=`, `+`, `-`, `@`, `\t` ou `\r` recebe o prefixo `'` (apóstrofo), prevenindo execução arbitrária de fórmulas no Microsoft Excel e similares.
- **Proteção contra enumeração (LGPD):** a busca em `/minha-reserva` exige a combinação de código e telefone correspondente, retornando respostas de erro opacas e padronizadas para consultas incorretas.
- **Isolamento de dados locais:** o arquivo de banco SQLite local é armazenado no diretório `local/data/` (ignorado pelo git).

---

## Auditoria de Segurança (Red Team)

O projeto foi submetido a uma auditoria estática e dinâmica estruturada segundo o **OWASP Top 10:2025**. O relatório completo com metodologia, evidências de requisição e resultado dos testes está documentado em:

📄 **[`RELATORIO-SEGURANCA.md`](RELATORIO-SEGURANCA.md)**

- **Resultado geral:** 0 vulnerabilidades críticas, 0 altas, 1 média (**corrigida e retestada**), 3 baixas e 10 notas informativas de boas práticas.
- **Classificação de risco residual:** **BAIXO**.
- **Apontamento remediado (MED-01):** implementação de bloqueio no servidor para impedir escuta em interfaces de rede públicas (`0.0.0.0`) quando configurado com a credencial padrão de teste.
