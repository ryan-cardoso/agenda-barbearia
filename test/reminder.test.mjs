import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHmac} from 'node:crypto';
import {localApp,demoKey} from '../local/server.mjs';
import {today,addDays,weekday} from '../src/time.mjs';
import {emailAddress,bookingTime,configuredChannels,chooseReminder,processReminders,sendReminder} from '../src/reminders.mjs';
const cfg={
  REMINDER_EMAIL_URL:'https://script.google.com/macros/s/FICTICIO/exec',
  REMINDER_EMAIL_SECRET:'chave-exclusiva-de-teste-sem-envio',
  WHATSAPP_PHONE_NUMBER_ID:'1234567',WHATSAPP_ACCESS_TOKEN:'token-ficticio-para-testes-locais',
  WHATSAPP_TEMPLATE_NAME:'lembrete_corte',WHATSAPP_API_VERSION:'v27.0',REMINDER_WHATSAPP_ENABLED:'true'
};
async function setup(t,config=cfg){
  const app=localApp({config}),origin=await app.listen();t.after(()=>app.close());
  let day=addDays(today().day,1);if(weekday(day)===0)day=addDays(day,1);
  const at=bookingTime(day,600)-3600_000;
  const post=(p,v,c)=>fetch(origin+p,{method:'POST',headers:{origin,'content-type':'application/json',...(c?{cookie:c}:{})},body:JSON.stringify(v)});
  const cookie=(await post('/api/admin/login',{key:demoKey})).headers.get('set-cookie').split(';')[0];
  const mode=c=>post('/api/admin/reminders',{channel:c},cookie);
  const sample={serviceId:1,day,start:600,name:'João Teste',phone:'73999990000',payment:'pix'};
  const reminder={channel:'email',consent:true,email:'joao@example.test'};
  const info=id=>app.env.DB.sql.prepare("SELECT * FROM bookings WHERE id=?").get(id);
  const sent=[];
  const send=async(url,req)=>{sent.push({url,req,json:JSON.parse(req.body)});return Response.json({ok:true})};
  const book=(r=reminder,b={})=>post('/api/book',{...sample,...b,reminder:r});
  return {app,day,at,post,cookie,mode,reminder,book,info,sent,send,origin};
}
test('lembrete exige provedor configurado e opção explícita do cliente',async t=>{
  const x=await setup(t,{});
  assert.deepEqual(configuredChannels(x.app.env),[]);
  assert.equal((await x.mode('email')).status,409);
  assert.equal((await (await x.book()).json()).reminder.state,'none');
});
test('reserva sem consentimento nunca envia; valida opt-in e endereço',async t=>{
  const x=await setup(t);assert.equal((await x.mode('email')).status,200);
  assert.equal((await x.book({...x.reminder,consent:false})).status,400);
  assert.equal((await x.book({...x.reminder,email:'ruim\r\n'})).status,400);
  const res=await (await x.book(null)).json();assert.equal(res.reminder.state,'none');
  assert.equal(x.info(res.id).reminder_consent_at,null);
  assert.deepEqual(await processReminders(x.app.env,{now:x.at,send:x.send}),{sent:0,failed:0});
});
test('reserva recusa e-mails malformados sem ocupar o horário',async t=>{
  const x=await setup(t);await x.mode('email');
  for(const email of ['cliente@-teste.invalid','cliente@teste-.invalid','.cliente@example.invalid',
    'cliente..cpf@example.invalid','cliente.@example.invalid','a@a..example.invalid','a@b.example.invalid\noutro']){
    const r=await x.book({...x.reminder,email});assert.equal(r.status,400,email);
  }
  const r=await x.book({...x.reminder,email:' cliente+agenda@sub-dominio.example.test '});
  assert.equal(r.status,201);
  assert.equal(x.info((await r.json()).id).reminder_email,'cliente+agenda@sub-dominio.example.test');
  assert.equal(x.sent.length,0);
});
test('lembrete antigo malformado termina como falha sem chamar o provedor',async t=>{
  const x=await setup(t);await x.mode('email');const b=await (await x.book()).json();
  x.app.env.DB.sql.prepare('UPDATE bookings SET reminder_email=? WHERE id=?').run('cliente@-teste.invalid',b.id);
  assert.deepEqual(await processReminders(x.app.env,{now:x.at,send:x.send}),{sent:0,failed:1});
  assert.equal(x.sent.length,0);assert.equal(x.info(b.id).reminder_state,'failed');
});
test('agenda e-mail para 9h, assina conteúdo e entrega uma vez sob concorrência',async t=>{
  const x=await setup(t);await x.mode('email');
  const r=await x.book();assert.equal(r.status,201);
  const b=await r.json();assert.equal(b.reminder.state,'pending');assert.equal(x.info(b.id).reminder_at,x.at);
  assert.equal((await processReminders(x.app.env,{now:x.at-1,send:x.send})).sent,0);
  const result=await Promise.all([processReminders(x.app.env,{now:x.at,send:x.send}),processReminders(x.app.env,{now:x.at,send:x.send})]);
  assert.equal(result[0].sent+result[1].sent,1);assert.equal(x.sent.length,1);assert.equal(x.info(b.id).reminder_state,'sent');
  const {url,json:{ts,data,sig}}=x.sent[0];
  assert.equal(url,cfg.REMINDER_EMAIL_URL);
  assert.equal(sig,createHmac('sha256',cfg.REMINDER_EMAIL_SECRET).update(ts+'.'+data).digest('hex'));
  const msg=JSON.parse(data);
  assert.equal(msg.to,'joao@example.test');assert.match(msg.text,/João Teste.*Corte adulto.*10:00/);assert.doesNotMatch(msg.text,/Pix/);
  const pub=await (await fetch(x.origin+'/api/public')).text();
  assert.doesNotMatch(pub,/joao@example\.test/);
});
test('remarcar atualiza o lembrete e cancelar elimina o envio',async t=>{
  const x=await setup(t);await x.mode('email');
  const b=await (await x.book()).json();
  const move=await x.post('/api/admin/move',{id:b.id,day:x.day,start:660},x.cookie);assert.equal(move.status,200);
  assert.equal(x.info(b.id).reminder_at,x.at+3600_000);
  assert.equal((await processReminders(x.app.env,{now:x.at,send:x.send})).sent,0);
  assert.equal((await x.post('/api/admin/cancel',{id:b.id},x.cookie)).status,200);
  assert.equal((await processReminders(x.app.env,{now:x.at+3600_000,send:x.send})).sent,0);
  assert.equal(x.info(b.id).reminder_email,null);
});
test('desativar e reativar canal não ressuscita lembretes antigos',async t=>{
  const x=await setup(t);await x.mode('email');const b=await (await x.book()).json();
  assert.equal((await x.mode('none')).status,200);
  assert.equal(x.info(b.id).reminder_state,'cancelled');
  await x.mode('email');
  assert.equal((await processReminders(x.app.env,{now:x.at,send:x.send})).sent,0);
});
test('WhatsApp usa modelo oficial sem mandar pagamento ou expor token ao cliente',async t=>{
  const x=await setup(t);assert.equal((await x.mode('whatsapp')).status,200);
  const b=await (await x.book({channel:'whatsapp',consent:true})).json();
  assert.equal(b.reminder.channel,'whatsapp');assert.equal(x.info(b.id).reminder_email,null);
  const calls=[];
  const send=async(url,req)=>{calls.push({url,req,json:JSON.parse(req.body)});return Response.json({messages:[{id:'fake-provider-id'}]})};
  assert.equal((await processReminders(x.app.env,{now:x.at,send})).sent,1);
  assert.equal(calls[0].url,'https://graph.facebook.com/v27.0/1234567/messages');
  const j=calls[0].json;assert.equal(j.to,'5573999990000');assert.equal(j.template.name,'lembrete_corte');
  assert.deepEqual(j.template.components[0].parameters.map(p=>p.text),['João Teste','Corte adulto','Barbearia do Bairro',x.day.split('-').reverse().join('/'),'10:00']);
  assert.doesNotMatch(await (await fetch(x.origin+'/api/public')).text(),/token-ficticio/);
});
test('falha do provedor não dispara mensagem duplicada no minuto seguinte',async t=>{
  const x=await setup(t);await x.mode('email');const b=await (await x.book()).json();
  let tries=0;const send=async()=>{tries++;throw new Error('timeout simulado')};
  assert.deepEqual(await processReminders(x.app.env,{now:x.at,send}),{sent:0,failed:1});
  assert.equal(x.info(b.id).reminder_state,'failed');
  await processReminders(x.app.env,{now:x.at+60000,send});
  assert.equal(tries,1);
});
test('ignora reservas a menos de uma hora e atrasos antigos',async t=>{
  const x=await setup(t);await x.mode('email');const b=await (await x.book()).json();
  const v=chooseReminder(x.reminder,'email',x.app.env,'73999990000',x.day,600,x.at+1);
  assert.equal(v.state,'skipped');assert.equal(v.due,null);
  assert.equal((await processReminders(x.app.env,{now:x.at+20*60_000,send:x.send})).sent,0);
  assert.equal(x.info(b.id).reminder_state,'skipped');
});
test('adaptador Google valida assinatura, recusa repetição e respeita a cota',async()=>{
  const {readFileSync}=await import('node:fs');
  const {createContext,runInContext}=await import('node:vm');
  const secret=cfg.REMINDER_EMAIL_SECRET, keys=new Map(),sent=[];
  let remaining=1,held=false;
  const ctx=createContext({
    Date,
    ContentService:{createTextOutput:text=>({text,setMimeType(){return this}}),MimeType:{JSON:'json'}},
    PropertiesService:{getScriptProperties:()=>({getProperty:()=>secret})},
    Utilities:{computeHmacSha256Signature:(payload,key)=>Array.from(createHmac('sha256',key).update(payload).digest()).map(x=>x>127?x-256:x),Charset:{UTF_8:0}},
    LockService:{getScriptLock:()=>({tryLock(){held=true;return true},hasLock:()=>held,releaseLock(){held=false}})},
    CacheService:{getScriptCache:()=>({get:k=>keys.get(k),put:(k,v)=>keys.set(k,v)})},
    MailApp:{getRemainingDailyQuota:()=>remaining,sendEmail:v=>{sent.push(v);remaining--}}
  });
  runInContext(readFileSync(new URL('../integrations/google-mail.gs',import.meta.url),'utf8'),ctx);
  function request(n,valid=true,to='teste@example.test'){
    const ts=String(Math.floor(Date.now()/1000)),data=JSON.stringify({id:'4de29df5-ef2f-4ea1-a088-73c694d9e811-'+n,to,subject:'Lembrete',text:'Agendado às 10:00.'});
    const sig=valid?createHmac('sha256',secret).update(ts+'.'+data).digest('hex'):'a'.repeat(64);
    return JSON.parse(ctx.doPost({postData:{contents:JSON.stringify({ts,data,sig})}}).text).ok;
  }
  assert.equal(request(888,true,'teste@-dominio.invalid'),false);
  assert.equal(request(889,true,'.teste@example.invalid'),false);
  assert.equal(request(0,false),false);assert.equal(sent.length,0);
  assert.equal(request(1),true);assert.equal(request(1),true);assert.equal(sent.length,1);
  assert.equal(request(2),false);assert.equal(sent.length,1);
});

test('canal mudou: pede atualização sem gravar reserva nem reaproveitar consentimento',async t=>{
 const x=await setup(t);
 assert.equal((await x.mode('email')).status,200);
 assert.equal((await x.mode('whatsapp')).status,200);
 const stale=await x.book(x.reminder);
 assert.equal(stale.status,409);assert.match((await stale.json()).error,/canal de lembrete mudou/);
 assert.equal(x.app.env.DB.sql.prepare("SELECT COUNT(*) AS n FROM bookings").get().n,0);
 assert.equal((await x.book({channel:'whatsapp',consent:false})).status,400);
 assert.equal((await x.book({channel:'whatsapp',consent:true})).status,201);
 assert.equal(x.sent.length,0);
});

test('rejeita controle final e respeita tamanhos sem perder subdomínios',()=>{
 const local='a'.repeat(64), host='a'.repeat(63);
 assert.equal(emailAddress(local+'@'+host+'.test'),local+'@'+host+'.test');
 for(const value of [local+'x@host.test','a@'+host+'x.test','a@host.test\n','a@localhost','a@host.test@outro.test'])assert.equal(emailAddress(value),null,value);
});
