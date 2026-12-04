# Verificação · agenda com lembretes automáticos

- **22 testes automatizados passaram.** Cobriram concorrência de reservas, duração, papel do pagamento Pix, autenticação, privacidade, consentimento, agendamento para uma hora antes, remarcação, cancelamento, desativação, tentativa única, assinatura do e-mail e montagem da mensagem oficial do WhatsApp.
- **Worker e D1 passaram no Miniflare.** As duas migrações, as telas e o painel responderam; uma sobreposição foi recusada, o cancelamento liberou o período e duas execuções concorrentes do agendador resultaram em um único envio simulado.
- **Wrangler:** a migração adicional foi aplicada localmente e o pacote de publicação foi validado com `--dry-run`. Nada foi publicado.
- A primeira versão foi conferida também no navegador: duas abas tentaram 10h, apenas uma reservou 10h–11h. O WhatsApp abriu apenas como link com resumo, sem envio, o calendário foi baixado e o painel registrou Pix separadamente do recebimento.
- Não foram usados endereços nem números reais no teste dos lembretes. Google e Meta foram simulados. Credenciais, autorização da conta e verificação de entrega real ficam para a ativação.
