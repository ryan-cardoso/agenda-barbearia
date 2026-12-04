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
