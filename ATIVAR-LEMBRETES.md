# Ativar lembretes automáticos

A tela **Lembretes automáticos** oferece **Desativado**, **E-mail** e **WhatsApp Business oficial**. Os canais ficam indisponíveis até configurar as credenciais. O dono escolhe um canal por vez; cada cliente decide se quer receber. O botão de resumo no WhatsApp (enviado pelo cliente) e o arquivo de calendário funcionam independentemente dessa configuração.

O Cloudflare Cron gera a fila de envios a cada minuto. O envio é programado para **60 minutos antes**, no horário da Bahia, e acontece na próxima execução do agendador. Uma reserva feita com menos de uma hora de antecedência não gera lembrete. Remarcar atualiza o horário do lembrete e cancelar antes do envio remove o pendente; não é possível recolher uma mensagem já enviada. Se houver uma interrupção, o app tolera um pequeno atraso e não repete automaticamente um envio de resultado incerto. O painel indica os estados, inclusive falhas.

## E-mail sem contratar plano
Uma conta Google comum pode usar Apps Script e MailApp dentro das cotas gratuitas. O lembrete sai da conta que autorizar o script; prefira uma conta da barbearia. A quota de envio e as regras da conta Google se aplicam, e o recebimento na caixa de entrada não é garantido.
1. Em https://script.google.com, crie um projeto e cole o conteúdo de **integrations/google-mail.gs**.
2. Em **Configurações do projeto → Propriedades do script**, crie **REMINDER_SECRET**. Use um valor aleatório longo, diferente da chave do painel, e guarde-o no seu gerenciador de senhas. Não o inclua no código, nem envie em chat.
3. Em **Implantar → Nova implantação → App da Web**, escolha **Executar como eu** e acesso **Qualquer pessoa**, se a conta permitir. O endpoint rejeita chamadas não assinadas; não desative essa validação. Autorize a permissão de enviar e-mail. Copie a URL de produção terminada em "/exec".
4. Na conta Cloudflare, defina como segredos do Worker **REMINDER_EMAIL_URL** (URL acima) e **REMINDER_EMAIL_SECRET** (mesmo valor da propriedade do Google). Pode-se usar o painel Cloudflare ou **npx wrangler secret put NOME_DO_SEGREDO** e digitar o valor no prompt.
5. No painel do barbeiro, escolha **E-mail** e salve. Antes de divulgar, teste com um endereço próprio e consentimento.

## WhatsApp Business oficial (opcional; pode ter cobrança)
Não é o QR do WhatsApp Web. O responsável autoriza o número na plataforma oficial da Meta; o acesso não exige que o barbeiro entregue login ou código ao desenvolvedor. Essa versão usa configuração por conta, não um fluxo de autorização embutido no site. O uso do mesmo número no celular depende da elegibilidade da conta e do fluxo de coexistência da Meta. Para manter o custo zero, deixe este canal desativado enquanto não tiver confirmado as condições.
1. Configure um número comercial na WhatsApp Business Platform, gere um token de envio com as permissões adequadas e obtenha o **Phone Number ID**. O número digitado no painel para o botão de resumo não é, por si só, uma autorização de envio.
2. Solicite aprovação do modelo **Utility**, em português do Brasil, por exemplo **lembrete_corte**. No corpo, use cinco variáveis posicionais nesta ordem: nome do cliente, serviço, barbearia, data, hora. Exemplo: "Olá, {{1}}! Seu horário de {{2}} na {{3}} é em {{4}}, às {{5}}. Este é um lembrete da sua reserva." Os nomes e o texto devem passar pela aprovação da Meta.
3. Revise o preço e os limites da conta. Somente se aceitar as condições, configure os segredos do Worker **WHATSAPP_ACCESS_TOKEN**, **WHATSAPP_PHONE_NUMBER_ID**, **WHATSAPP_TEMPLATE_NAME**, **WHATSAPP_API_VERSION** (por exemplo, a versão indicada na configuração oficial da Meta, no formato vXX.0) e **REMINDER_WHATSAPP_ENABLED** com o valor "true". Não coloque token no HTML ou no ZIP.
4. No painel, escolha **WhatsApp Business oficial**. Faça um teste consentido antes de expor a opção ao público. Os testes incluídos não enviam mensagens reais.

Fontes: https://developers.cloudflare.com/workers/configuration/cron-triggers/ · https://developers.google.com/apps-script/guides/services/quotas · https://developers.facebook.com/documentation/business-messaging/whatsapp/overview/ · https://business.whatsapp.com/products/platform-pricing
