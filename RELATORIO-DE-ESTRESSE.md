# Agenda de Barbearia: estresse de agenda e lembretes

Verificação em **Node.js 24** com servidor local, dados fictícios, relógios controlados e provedores simulados. A integração usa **Miniflare**, com Worker, migrações e banco **D1 emulado**, sem dados ou credenciais de produção.

| Cenário | Defeito ou risco verificado | Comportamento esperado |
|---|---|---|
| 15 clientes tentam o mesmo corte | Uma reserva não pode ficar duplicada sob disputa. | Um HTTP 201 e quatorze HTTP 409; só um registro ativo. |
| Duas remarcações leem a mesma versão | Antes, ambas devolviam HTTP 200 e a última sobrescrevia a primeira. | Uma confirma e a outra devolve HTTP 409; uma sessão antiga precisa atualizar o painel. |
| Cancelar e marcar Pix como recebido ao mesmo tempo | As duas operações não podem deixar como recebido um atendimento cancelado. | Só uma vence; o registro e o painel ficam coerentes. |
| Seleção de lembrete seguida de atraso | Antes, o agendador poderia chamar o provedor mesmo após a janela de tolerância. | Verifica o relógio na disputa e novamente antes de preparar o envio. Atrasos acima de 12 minutos tornam o item ignorado, sem chamar o provedor. |
| Confirmação do provedor após o início da execução | Antes, o horário de aceite era registrado como o começo do agendador. | Guarda o horário do aceite simulado, sem confundi-lo com entrega no celular ou no e-mail. |
| Lembrete antes da meia-noite e reserva no dia seguinte | Antes, o e-mail dizia “hoje” e exibia uma data futura. | Mensagem com a data absoluta, sem “hoje”. |
| Calendário na Bahia | Virada de mês e de dia, 29/02 e janela de 28 dias. | Respeita a data local e as bordas da janela. |

## Resultado local

- **31 testes Node passaram**, incluindo 9 cenários da suíte de estresse. A integração adicional com D1 emulado confere disputa de reservas e remarcações, migrações, painel, cancelamento e lembrete único.
- `node --test --test-reporter=tap test/*.test.mjs` executa os testes automatizados sem dependências externas de aplicação.
- `npm ci` seguido de `npm run test:cloudflare` executa a integração emulada.
- Não houve implantação, cobrança Pix, envio real ou validação em aparelho. Operações já entregues ao provedor não podem ser desfeitas; uma resposta ambígua continua sem repetição automática.

## Matriz adicional de 1.000 casos automatizados

Esta rodada adiciona **1.000 casos nomeados** à suíte anterior, totalizando **1.031 testes Node**. Os casos são combinações diferentes de entradas e invariantes, determinísticas: não se contam como casos novas execuções da mesma entrada. Os cálculos de referência não chamam a implementação que está sendo testada.

| Família | Novos casos | Como foi testado |
|---|---:|---|
| Expediente e pausas | 240 | 12 expedientes × 20 posições e durações. Comparação minuto a minuto com o conjunto de minutos disponíveis, incluindo abertura, fechamento, pausa e fronteiras. |
| Calendário e fuso da Bahia | 240 | 20 datas-base × 12 deslocamentos, incluindo ano bissexto e viradas de mês/ano, horário Bahia e janela inclusive de 28 dias. Dia da semana conferido com um cálculo gregoriano independente. |
| Configuração de lembretes | 240 | 20 datas e horas × 12 condições de antecedência, configuração do canal, consentimento ou validade do contato. O horário esperado é calculado em milissegundos UTC. |
| Integridade no SQLite | 120 | 12 intervalos × 10 operações reais de banco sobre inserção, sobreposição, fronteiras, remoção lógica, reativação e remarcação. |
| Agenda HTTP local | 100 | 10 expedientes × 10 cenários com diferentes durações e bloqueios; comparação da resposta real da API com a grade de minutos calculada no teste. |
| Estado do agendador | 60 | 10 reservas × 6 cenários entre antecipação, tolerância, atraso, recusa e timeout do provedor. Estado persistido, conteúdo sintético e ausência de segunda tentativa são conferidos. |

### Falha reproduzida e corrigida

Na primeira rodada, **980 passaram e 20 falharam**. As 20 falhas eram o **mesmo defeito**, reproduzido em 20 horários distintos: uma reserva feita **exatamente 60 minutos antes** era marcada como sem lembrete, embora a descrição só excluísse reservas feitas com **menos** de uma hora. A comparação agora inclui o instante exato; uma reserva realizada um milissegundo depois continua inelegível. Após a correção, **1.031 passaram**, sem falhas, cancelamentos ou testes ignorados. A integração Miniflare/D1 foi executada à parte e também passou; não foi somada aos 1.031 testes.

Os testes não medem desempenho de produção. Usam agenda local, intervalos sintéticos, bancos descartáveis e provedores simulados. O emulador não substitui validar uma integração de e-mail ou WhatsApp ativo, e não houve envio real.
