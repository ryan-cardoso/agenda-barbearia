# Agenda de Barbearia

Piloto de agenda web para uma barbearia e um profissional. Feito com **JavaScript, HTML e CSS**. O ambiente de testes usa **Node.js 24**, **SQLite** e o emulador **Miniflare** para validar o Worker e o D1.

## O que a aba Actions mostra

Abra **Actions → Testes da Agenda de Barbearia** e selecione uma execução. O resumo informa os dois blocos e a contagem dos testes Node:

- **Aplicação:** fluxo de reserva, concorrência pelo mesmo horário, expediente, remarcação, bloqueio, cancelamento, login, consentimento, Pix registrado sem cobrança e lembretes.
- **Miniflare:** executa o Worker com D1 emulado. Aplica as migrações, abre as páginas, simula reserva simultânea, testa o painel e confirma que o lembrete simulado não é duplicado.

O workflow roda em mudanças na branch `main`, pull requests e sob demanda. **Não publica** a agenda, não precisa de segredos e não envia WhatsApp ou e-mail a destinatários reais. O teste opcional de navegador não integra esse workflow; também não se testa entrega real, recebimento de Pix ou uso em aparelho físico.

## Rodar localmente

```bash
npm ci
npm test
npm run test:cloudflare
```

Veja [o guia do piloto](LEIA-ME.md) para experimentar localmente e [a verificação anterior](VERIFICACAO.md) para entender a diferença entre teste automatizado, navegador e operação real.
