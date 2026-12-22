import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {localApp,demoKey,productionAdminKey} from '../local/server.mjs';
import {today,addDays,weekday} from '../src/time.mjs';
import {bookingTime,processReminders} from '../src/reminders.mjs';

const nextOpen=offset=>{let d=addDays(today().day,offset);while(weekday(d)===0)d=addDays(d,1);return d};
const nextDay=()=>nextOpen(1);
async function setup(t,{config={},demo=true,key=demoKey}={}){
  const app=localApp({config,demo,key}); const origin=await app.listen(); t.after(()=>app.close());
  const post=(path,body,{headers={}}={})=>fetch(origin+path,{method:'POST',headers:{origin,'content-type':'application/json',...headers},body:JSON.stringify(body)});
  const get=(path,headers={})=>fetch(origin+path,{headers});
  const cookie=async()=>{
    const r=await post('/api/admin/login',{key:demoKey});
    assert.equal(r.status,200);
    return r.headers.get('set-cookie').split(';')[0];
  };
  const day=nextDay();
  const sample={serviceId:1,day,start:600,name:'Pessoa Teste',phone:'73999990000',payment:'pix'};
  return {app,origin,post,get,cookie,day,sample};
}
const emailCfg={REMINDER_EMAIL_URL:'https://script.google.com/macros/s/FICTICIO/exec',REMINDER_EMAIL_SECRET:'chave-sintetica-apenas-para-testes'};

test('TRUST_PROXY desligado ignora X-Forwarded-* e impede burlar o rate limit',async t=>{
  const x=await setup(t);
  for(let i=0;i<8;i++){
    const r=await x.post('/api/admin/login',{key:'errada'},{headers:{'x-forwarded-for':'10.1.1.'+i,'cf-connecting-ip':'10.2.2.'+i}});
    assert.equal(r.status,401);
  }
  const blocked=await x.post('/api/admin/login',{key:demoKey},
    {headers:{'x-forwarded-for':'10.1.1.99','cf-connecting-ip':'10.2.2.99'}});
  assert.equal(blocked.status,429,'trocar o IP encaminhado não pode criar um limite novo sem TRUST_PROXY');
  const forgedOrigin=await x.post('/api/book',x.sample,
    {headers:{'x-forwarded-proto':'https','x-forwarded-host':'agenda.example.test',origin:'https://agenda.example.test'}});
  assert.equal(forgedOrigin.status,403,'origem encaminhada não é confiável sem TRUST_PROXY');
});

test('TRUST_PROXY=true confia nos cabeçalhos do proxy e separa o rate limit por IP',async t=>{
  const x=await setup(t,{config:{TRUST_PROXY:'true'}});
  for(let i=0;i<10;i++){
    const r=await x.post('/api/admin/login',{key:'errada'},{headers:{'x-forwarded-for':'10.3.3.'+i}});
    assert.equal(r.status,401,'cada IP encaminhado tem seu próprio limite');
  }
  for(let i=0;i<8;i++){
    const r=await x.post('/api/admin/login',{key:'errada'},{headers:{'x-forwarded-for':'10.4.4.4'}});
    assert.equal(r.status,401);
  }
  const blocked=await x.post('/api/admin/login',{key:demoKey},{headers:{'x-forwarded-for':'10.4.4.4'}});
  assert.equal(blocked.status,429);
  const login=await x.post('/api/admin/login',{key:demoKey},
    {headers:{'x-forwarded-for':'10.9.9.9','x-forwarded-proto':'https','x-forwarded-host':'agenda.example.test',origin:'https://agenda.example.test'}});
  assert.equal(login.status,200);
  assert.match(login.headers.get('set-cookie'),/; Secure/);
});

test('ADMIN_KEY de produção recusa a chave demo fixa e .gitignore cobre bancos locais',()=>{
  assert.equal(productionAdminKey(demoKey),null);
  assert.equal(productionAdminKey('curta'),null);
  const own='chave-propria-forte-para-teste-2026';
  assert.equal(productionAdminKey(own),own);
  assert.throws(()=>localApp({demo:false,key:demoKey}),/demo/i);
  const gi=readFileSync(new URL('../.gitignore',import.meta.url),'utf8');
  assert.match(gi,/^\*\.db$/m); assert.match(gi,/^\*\.sqlite\*$/m);
  const envExample=readFileSync(new URL('../.env.example',import.meta.url),'utf8');
  assert.match(envExample,/TRUST_PROXY=false/);
});

test('fluxo completo: reserva → lookup → cancelamento → horário livre → lembrete cancelado',async t=>{
  const x=await setup(t,{config:emailCfg});
  const cookie=await x.cookie();
  assert.equal((await x.post('/api/admin/reminders',{channel:'email'},{headers:{cookie}})).status,200);
  const day=nextOpen(2);
  const reminder={channel:'email',consent:true,email:'cliente@example.test'};
  const response=await x.post('/api/book',{...x.sample,day,barberId:1,name:'Maria da Silva',phone:'(73) 99999-0000',reminder});
  assert.equal(response.status,201,await response.clone().text());
  const booked=await response.json();
  assert.match(booked.code,/^BRB-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  assert.equal(booked.barberName,'Barbeiro principal');
  const row=()=>x.app.env.DB.sql.prepare('SELECT * FROM bookings WHERE id=?').get(booked.id);
  assert.equal(row().status,'active');
  assert.equal(row().reminder_state,'pending');
  assert.equal(row().reminder_version,0);
  const slots=async()=>{
    const res=await x.get('/api/slots?serviceId=1&barberId=1&from='+day);
    assert.equal(res.status,200);
    return (await res.json()).days[0].slots;
  };
  assert.ok(!(await slots()).includes(600));

  const lookup=await x.post('/api/booking/lookup',{code:' '+booked.code.toLowerCase()+' ',phone:'+55 (73) 99999-0000'});
  assert.equal(lookup.status,200);
  const found=(await lookup.json()).booking;
  assert.equal(found.status,'active');
  assert.equal(found.service,'Corte adulto');
  assert.equal(found.barber,'Barbeiro principal');
  assert.equal(found.day,day);
  assert.equal(found.start,600);
  assert.equal(found.end,660);
  assert.equal(found.cents,3500);
  assert.equal(found.name,'Maria');
  for(const field of ['phone','email','customer','id','reminder_email'])assert.equal(field in found,false,'lookup não deve expor '+field);

  const cancel=await x.post('/api/booking/cancel',{code:booked.code,phone:'73999990000'});
  assert.equal(cancel.status,200);
  const cancelled=await cancel.json();
  assert.equal(cancelled.ok,true);
  assert.equal(cancelled.booking.status,'cancelled');
  assert.equal(row().status,'cancelled');
  assert.equal(row().reminder_state,'cancelled');
  assert.equal(row().reminder_email,null);
  assert.equal(row().reminder_version,1);
  assert.ok((await slots()).includes(600),'o horário precisa voltar a ficar livre imediatamente');

  let sends=0;
  const due=bookingTime(day,600)-3600_000;
  const out=await processReminders(x.app.env,{now:due,send:async()=>{sends++;return Response.json({ok:true})}});
  assert.deepEqual(out,{sent:0,failed:0});
  assert.equal(sends,0,'lembrete pendente precisa ter sido cancelado');

  const again=await (await x.post('/api/booking/lookup',{code:booked.code,phone:'73999990000'})).json();
  assert.equal(again.booking.status,'cancelled');
  assert.equal((await x.post('/api/booking/cancel',{code:booked.code,phone:'73999990000'})).status,409);
});

test('código inválido, inexistente e telefone errado devolvem a mesma resposta genérica',async t=>{
  const x=await setup(t);
  const booked=await (await x.post('/api/book',{...x.sample,name:'João da Silva',phone:'73999990000'})).json();
  const cases=[
    {code:'BRB-AAAA-AAAA',phone:'73999990000'},
    {code:'codigo-quebrado',phone:'73999990000'},
    {code:booked.code,phone:'73000000000'},
    {code:booked.code,phone:'123'},
    {code:booked.code}
  ];
  const lookups=[];
  for(const body of cases){
    const r=await x.post('/api/booking/lookup',body);
    lookups.push({status:r.status,body:await r.json()});
  }
  for(const r of lookups){
    assert.equal(r.status,404);
    assert.deepEqual(r.body,lookups[0].body);
  }
  assert.match(lookups[0].body.error,/não encontrada/i);
  const cancels=[];
  for(const body of cases.slice(0,4)){
    const r=await x.post('/api/booking/cancel',body);
    cancels.push({status:r.status,body:await r.json()});
  }
  for(const r of cancels){
    assert.equal(r.status,404);
    assert.deepEqual(r.body,cancels[0].body);
  }
  const status=()=>x.app.env.DB.sql.prepare('SELECT status FROM bookings WHERE id=?').get(booked.id).status;
  assert.equal(status(),'active','tentativas inválidas não podem cancelar a reserva');
  const viaGet=await x.get('/api/booking/lookup?code='+encodeURIComponent(booked.code)+'&phone=73999990000');
  assert.equal(viaGet.status,405,'consulta só aceita POST');
  const cancelGet=await x.get('/api/booking/cancel?code='+encodeURIComponent(booked.code)+'&phone=73999990000');
  assert.equal(cancelGet.status,405,'cancelamento só aceita POST');
  assert.equal(status(),'active');
});

test('lookup e cancelamento têm rate limit próprio',async t=>{
  const x=await setup(t);
  for(let i=0;i<6;i++){
    const r=await x.post('/api/booking/cancel',{code:'BRB-AAAA-AAAA',phone:'73000000000'});
    assert.equal(r.status,404);
  }
  const blockedCancel=await x.post('/api/booking/cancel',{code:'BRB-AAAA-AAAA',phone:'73000000000'});
  assert.equal(blockedCancel.status,429);
  assert.match((await blockedCancel.json()).error,/Muitas tentativas/);
  for(let i=0;i<10;i++){
    const r=await x.post('/api/booking/lookup',{code:'BRB-AAAA-AAAA',phone:'73000000000'});
    assert.equal(r.status,404);
  }
  const blockedLookup=await x.post('/api/booking/lookup',{code:'BRB-AAAA-AAAA',phone:'73000000000'});
  assert.equal(blockedLookup.status,429);
  assert.match((await blockedLookup.json()).error,/Muitas tentativas/);
});

test('/api/public e /api/slots não expõem PII e filtram por serviceId + barberId',async t=>{
  const x=await setup(t);
  const sql=x.app.env.DB.sql;
  sql.exec("INSERT INTO barbers(id,name,active,created_at) VALUES (2,'Barbeiro Dois',1,0)");
  const hours=sql.prepare('SELECT weekday,opened,start_min,end_min,break_start,break_end FROM hours WHERE barber_id=1').all();
  for(const h of hours)sql.prepare('INSERT INTO hours(barber_id,weekday,opened,start_min,end_min,break_start,break_end) VALUES (2,?,?,?,?,?,?)')
    .run(h.weekday,h.opened,h.start_min,h.end_min,h.break_start,h.break_end);
  await x.post('/api/book',{...x.sample,barberId:1,name:'Cliente Sigiloso',phone:'73988887777',reminder:{channel:'email',consent:true,email:'sigiloso@example.test'}});
  const publicText=await (await x.get('/api/public')).text();
  const slotsOneText=await (await x.get('/api/slots?serviceId=1&barberId=1&from='+x.day)).text();
  for(const text of [publicText,slotsOneText]){
    assert.doesNotMatch(text,/Cliente Sigiloso|73988887777|sigiloso@example\.test/);
  }
  const one=JSON.parse(slotsOneText).days[0].slots;
  const two=(await (await x.get('/api/slots?serviceId=1&barberId=2&from='+x.day)).json()).days[0].slots;
  assert.ok(!one.includes(600));
  assert.ok(two.includes(600),'outro barbeiro continua livre no mesmo horário');
  const pub=JSON.parse(publicText);
  assert.equal(pub.barbers.length,2);
  assert.ok(pub.services.every(s=>!('phone' in s)));
});

test('páginas e scripts não usam innerHTML, eval nem scripts inline e /minha-reserva tem CSP restritiva',async t=>{
  const x=await setup(t);
  const files=['index.html','minha-reserva.html','booking.mjs','minha-reserva.mjs','shared.mjs','admin.mjs','painel.html'];
  for(const file of files){
    const text=readFileSync(new URL('../public/'+file,import.meta.url),'utf8');
    assert.doesNotMatch(text,/\b(innerHTML|outerHTML|insertAdjacentHTML)\b/,file);
    assert.doesNotMatch(text,/\beval\s*\(|new\s+Function\b/,file);
    if(file.endsWith('.html')){
      assert.doesNotMatch(text,/\son[a-z]+\s*=/i,file+' não deve ter handlers inline');
      assert.doesNotMatch(text,/<script(?![^>]*\bsrc=)[^>]*>/i,file+' não deve ter script inline');
      assert.doesNotMatch(text,/\sstyle\s*=/i,file+' não deve ter style inline');
    }
  }
  const page=await x.get('/minha-reserva');
  assert.equal(page.status,200);
  const csp=page.headers.get('content-security-policy');
  assert.match(csp,/script-src 'self'/);
  assert.doesNotMatch(csp,/unsafe-inline|unsafe-eval/);
  const html=await page.text();
  assert.match(html,/Consultar reserva/);
  assert.match(html,/\/minha-reserva\.mjs/);
  assert.match(html,/name="code"/);
  assert.match(html,/name="phone"/);
  const script=await (await x.get('/minha-reserva.mjs')).text();
  assert.doesNotMatch(script,/location\.search|URLSearchParams/);
});

function mockBookingPage(t,fetcher,reminder){
  const ids=new Map();
  const create=()=>({
    events:{},children:[],dataset:{},hidden:true,textContent:'',className:'',value:'',checked:false,
    classList:{toggle(){}},attrs:{},
    addEventListener(name,fn){this.events[name]=fn},
    setAttribute(k,v){(this.attrs??={})[k]=v},
    scrollIntoView(){},focus(){},select(){},remove(){},
    append(...items){this.children.push(...items)},
    replaceChildren(...items){this.children=items},
    querySelectorAll(){return this.children.filter(x=>x.events?.click)}
  });
  const el=id=>{if(!ids.has(id))ids.set(id,create());return ids.get(id)};
  const originals={document:globalThis.document,FormData:globalThis.FormData};
  globalThis.document={getElementById:el,createElement:create,title:''};
  globalThis.FormData=class{
    get(k){return reminder.form.get(k)??''}
    has(k){return k==='wantReminder'&&el('want-reminder').checked}
  };
  t.after(()=>Object.assign(globalThis,originals));
  t.mock.method(globalThis,'fetch',fetcher);
  return import('../public/booking.mjs?cenario='+encodeURIComponent(t.name)).then(()=>el);
}
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const catalog=()=>Response.json({today:'2026-12-07',shop:{name:'Barbearia Teste',address:'Rua Teste',reminder_channel:'none'},
  services:[{id:1,barber_id:1,name:'Corte adulto',minutes:60,cents:3500}],
  barbers:[{id:1,name:'Barbeiro principal',active:1},{id:2,name:'Barbeiro Dois',active:1}]});

test('conflito 409 mantém serviço, barbeiro e dia, recarrega horários e destaca os mais próximos',async t=>{
  let slotCalls=0;
  const reminder={form:new Map([['name','Pessoa Teste'],['phone','73999990000'],['payment','pix']])};
  const el=await mockBookingPage(t,async (url,opts)=>{
    if(url==='/api/public')return catalog();
    if(url.startsWith('/api/slots')){
      slotCalls++;
      assert.match(url,/serviceId=1/);
      assert.match(url,/barberId=2/);
      return Response.json({max:'2026-12-07',days:[{day:'2026-12-07',slots:slotCalls===1?[600,660,720,780]:[540,660,720,780]}]});
    }
    if(url==='/api/book'){
      assert.equal(JSON.parse(opts.body).barberId,2);
      return Response.json({error:'Esse período acabou de ficar indisponível. Escolha outro horário.',code:'slot_conflict'},{status:409});
    }
    assert.fail('requisição inesperada: '+url);
  },reminder);
  el('services').children[0].events.click();
  await tick();
  assert.equal(el('barber-step').hidden,false,'com 2 barbeiros precisa mostrar a etapa de barbeiro');
  assert.equal(el('calendar').hidden,true,'a agenda espera a escolha do barbeiro');
  el('barbers').children[1].events.click();
  await tick();
  assert.equal(slotCalls,1);
  el('slots').children[0].events.click();
  assert.equal(el('details').hidden,false);
  assert.match(el('chosen').textContent,/Corte adulto.*Barbeiro Dois.*35,00/);
  await el('book-form').events.submit({preventDefault(){},currentTarget:el('book-form'),submitter:{}});
  assert.equal(slotCalls,2,'o conflito precisa recarregar /api/slots');
  assert.equal(el('services').children[0].attrs['aria-pressed'],'true');
  assert.equal(el('barbers').children[1].attrs['aria-pressed'],'true');
  assert.equal(el('days').children[0].attrs['aria-pressed'],'true');
  assert.match(el('error').textContent,/indisponível.*próximos/i);
  assert.equal(el('details').hidden,true);
  const slots=el('slots').children;
  assert.deepEqual(slots.map(b=>b.textContent),['09:00','11:00','12:00','13:00']);
  assert.deepEqual(slots.map(b=>/nearest/.test(b.attrs?.class||'')), [true,true,true,false],
    'os três horários livres mais próximos das 10:00 ficam destacados');
  assert.equal(reminder.form.get('name'),'Pessoa Teste','dados digitados permanecem no formulário');
});

test('com 1 barbeiro o fluxo é automático e a confirmação mostra código e WhatsApp completo',async t=>{
  let sent;
  const reminder={form:new Map([['name','Pessoa Teste'],['phone','73999990000'],['payment','pix']])};
  const el=await mockBookingPage(t,async (url,opts)=>{
    if(url==='/api/public')return Response.json({today:'2026-12-07',shop:{name:'Barbearia Teste',address:'Rua Teste',reminder_channel:'none'},
      services:[{id:1,barber_id:1,name:'Corte adulto',minutes:60,cents:3500}],barbers:[{id:1,name:'Barbeiro principal',active:1}]});
    if(url.startsWith('/api/slots')){
      assert.match(url,/serviceId=1/); assert.match(url,/barberId=1/);
      return Response.json({max:'2026-12-07',days:[{day:'2026-12-07',slots:[600]}]});
    }
    if(url==='/api/book'){
      sent=JSON.parse(opts.body);
      return Response.json({id:'11111111-1111-1111-1111-111111111111',barberId:1,barberName:'Barbeiro principal',
        code:'BRB-ABCD-EFGH',day:'2026-12-07',start:600,end:660,name:'Pessoa Teste',service:'Corte adulto',cents:3500,
        payment:'pix',shop:{name:'Barbearia Teste',address:'Rua Teste',whatsapp:'5500000000000'},reminder:{state:'none',channel:'none'}},{status:201});
    }
    assert.fail('requisição inesperada: '+url);
  },reminder);
  el('services').children[0].events.click();
  await tick();
  assert.equal(el('barber-step').hidden,false);
  assert.equal(el('barbers').children[0].attrs['aria-pressed'],'true');
  assert.equal(el('calendar').hidden,false,'com 1 barbeiro a agenda abre sem passo extra');
  el('slots').children[0].events.click();
  await el('book-form').events.submit({preventDefault(){},currentTarget:el('book-form'),submitter:{}});
  assert.equal(sent.barberId,1);
  assert.equal(el('flow').hidden,true);
  assert.equal(el('success').hidden,false);
  assert.equal(el('booking-code').textContent,'BRB-ABCD-EFGH');
  assert.match(el('summary').textContent,/Corte adulto.*Barbeiro principal.*10:00.*60 min.*35,00/);
  const wa=el('wa').href;
  assert.match(wa,/^https:\/\/wa\.me\/5500000000000\?text=/);
  const text=decodeURIComponent(wa.split('?text=')[1]);
  assert.match(text,/BRB-ABCD-EFGH/);
  assert.match(text,/Corte adulto/);
  assert.match(text,/Barbeiro principal/);
  assert.match(text,/10:00/);
  assert.match(text,/35,00/);
});
