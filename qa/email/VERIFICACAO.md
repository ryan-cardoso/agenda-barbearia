# Correção da validação de e-mail do lembrete

- A reserva recusa ponto inicial/final, pontos consecutivos, hífen nas extremidades de um rótulo de domínio e espaços ou controles dentro do endereço.
- Mantém endereços usuais com `+`, ponto simples, subdomínio e hífen interno.
- Um endereço inválido já guardado não dispara pedido ao provedor; a tentativa fica como falha. A reserva não é cancelada.
- O adaptador opcional do Apps Script verifica a mesma regra antes da chamada de envio. Para instalações já configuradas, é necessário atualizar o Apps Script que foi instalado. Não foi feito nenhum envio ou alteração em conta externa.
- O teste verifica formato; não verifica se a caixa postal existe.

## Reproduzir

Node.js 24+, na raiz do projeto:

```sh
npm ci
npm test
node qa/email/estresse.mjs resultado-email.json
npm run test:cloudflare
```

`estresse.mjs` gera 10.000 endereços fictícios em dez grupos e exige a mesma decisão no Worker e na função do Apps Script. A suíte de integração verifica a rota da reserva, o estado de um lembrete antigo inválido e o adaptador com serviços simulados.
