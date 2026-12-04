# Agenda da Barbearia · Piloto
Aplicativo web para um profissional, construído com Cloudflare Workers e D1. Sem Supabase e sem integração de pagamentos.

## Testar no Windows, sem criar conta Cloudflare
1. Instale o **Node.js 24 ou mais recente** caso o computador ainda não tenha.
2. Extraia todo o ZIP e abra **TESTAR-NO-WINDOWS.cmd**.
3. Abra http://127.0.0.1:8787 para reservar e http://127.0.0.1:8787/painel para gerenciar.
4. No painel de teste, use a chave **piloto-local-chave-de-teste-2026**. Essa chave é só do simulador local. Feche a janela do terminal para parar.

Alternativa pelo terminal: `npm run dev`. Esse modo não requer instalar dependências npm: usa SQLite e executa o mesmo Worker e as mesmas migrações, sem internet. A demonstração fica **só neste computador** e preserva as reservas de teste em `local/data/demo.sqlite`. Use dados fictícios. O WhatsApp inicial é um número de demonstração, sem destinatário real; não aperte Enviar.

### Teste sugerido
Escolha **Corte adulto** (60 min) às 10h com **Pix**. O período 10h–11h deixa de aparecer para novas reservas e o valor aparece como **A receber**. A confirmação independe de tocar no botão do WhatsApp. O painel pode confirmar o recebimento, remarcar, cancelar ou bloquear períodos. Para conferir simultaneidade, deixe duas abas preparadas no mesmo horário e confirme nas duas.

Se mudar o expediente ou a pausa e a mudança afetar um corte já confirmado, a semana não será alterada. Remarque ou cancele o corte no painel e salve o expediente novamente.

Se o catálogo não abrir por falha de conexão, o cliente pode usar **Tentar de novo**. Se o preço ou a duração mudar durante a reserva, o site mostra os dados atualizados e pede que o cliente escolha o horário novamente antes de confirmar.

No painel, espere o novo dia carregar antes de adicionar um encaixe ou bloqueio. Salvar uma seção não limpa rascunhos de outras seções que não mudaram no servidor.

Se o painel confirmar que uma ação foi salva, mas avisar que a tela ficou desatualizada, clique em **Atualizar agenda** em vez de lançar o encaixe de novo.

O cliente pode salvar o corte como arquivo `.ics` com alerta de uma hora. O aplicativo de calendário e suas permissões determinam se ele notificará. Remarcar no site não atualiza automaticamente um evento já importado. Para lembretes automáticos por e-mail ou WhatsApp, veja **ATIVAR-LEMBRETES.md**. Os envios ficam desativados até o dono configurar e escolher um canal.

## Preparar publicação na Cloudflare
Não é necessário domínio ou plano pago para o piloto. O deploy é separado da demonstração, usa a conta Cloudflare do responsável pelo projeto e está sujeito às cotas de Workers e D1 gratuitos. Confira as cotas e exportação/recuperação antes de oferecer o serviço como agenda única.

1. Rode `npm ci` e `npx wrangler login`; aprove no navegador, sem compartilhar senha ou códigos.
2. Crie o D1 com `npx wrangler d1 create agenda-barbearia`. Se solicitado, mantenha o plano gratuito. Copie o ID do banco e substitua o UUID de exemplo em `wrangler.jsonc`. Confirme se o nome/binding são `agenda-barbearia` e `DB`.
3. Aplique a migração com `npx wrangler d1 migrations apply agenda-barbearia --remote` e publique o Worker com `npx wrangler deploy`.
4. Defina o segredo com `npx wrangler secret put ADMIN_KEY`. Digite uma chave forte e única (24 caracteres ou mais, idealmente gerada por um gerenciador), nunca a chave da demo. Sem o segredo, o login e novas reservas ficam fechados. Use o endereço HTTPS que o Wrangler devolver.
5. No painel, personalize nome, endereço, serviços, pausas e o número comercial antes de repassar o link. Teste primeiro com dados fictícios e em duas sessões. Para automação nativa de saudação, copie o texto do painel e cole no seu WhatsApp Business. Não há integração com a conta.

O escopo é de **uma barbearia e um profissional**, com horários na Bahia, agenda pública de 28 dias e inícios a cada 15 minutos. Encaixes e bloqueios manuais compartilham a mesma agenda. O site público nunca lista nomes, telefones ou reservas de outros clientes. Antes de colocar dados reais, defina com o barbeiro quem terá acesso e por quanto tempo os contatos ficarão guardados. Planeje retenção e backup antes de operar em escala.

## Testes
- `npm test`: testes automatizados de agendamento, concorrência HTTP, intervalos sobrepostos, expediente, bloqueio, remarcação, cancelamento, login, privacidade e pagamentos.
- `npm run test:cloudflare`: após `npm ci`, valida a migração, as páginas e uma disputa real no runtime local da Cloudflare.
- `npx wrangler d1 migrations apply agenda-barbearia --local`: aplica no emulador sem alterar a conta remota.
- `npx wrangler dev --local`: emulador oficial. Para habilitar o painel neste modo, coloque uma chave de teste longa em um arquivo local `.dev.vars` no formato `ADMIN_KEY=...` (não compartilhe o arquivo).
