import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {localApp,demoKey} from '../local/server.mjs';
import {today,addDays,weekday} from '../src/time.mjs';
import {processReminders,bookingTime} from '../src/reminders.mjs';
import {csvField,weekRangeOf} from '../src/reports.mjs';

const nextOpen=offset=>{let d=addDays(today().day,offset);while(weekday(d)===0)d=addDays(d,1);return d};
const nextWeekday=target=>{let d=addDays(today().day,1);while(weekday(d)!==target)d=addDays(d,1);return d};
const emailCfg={REMINDER_EMAIL_URL:'https://script.google.com/macros/s/FICTICIO/exec',REMINDER_EMAIL_SECRET:'chave-sintetica-apenas-para-testes'};
const reminder={channel:'email',consent:true,email:'cliente@example.test'};

async function setup(t,{config={},demo=true,key=demoKey}={}){
  const app=localApp({config,demo,key});
  const origin=await app.listen();
  t.after(()=>app.close());
  const post=(path,body,{headers={}}={})=>fetch(origin+path,{method:'POST',headers:{origin,'content-type':'application/json',...headers},body:JSON.stringify(body)});
  const get=(path,headers={})=>fetch(origin+path,{headers});
  const cookie=async()=>{
    const r=await post('/api/admin/login',{key});
    assert.equal(r.status,200);
    return r.headers.get('set-cookie').split(';')[0];
  };
  const admin=(path,body,c)=>post('/api/admin/'+path,body,{headers:{cookie:c}});
  const sample=(more={})=>({serviceId:1,day:nextOpen(1),start:600,name:'Cliente Teste',phone:'5573999990000',payment:'pix',...more});
  const book=async(more={})=>{
    const r=await post('/api/book',sample(more));
    assert.equal(r.status,201,await r.clone().text());
    return r.json();
  };
  return {app,origin,post,get,cookie,admin,sample,book,sql:app.env.DB.sql};
}

test('rotas administrativas novas bloqueiam acesso sem autenticação (401 fail-closed)',async t=>{
  const x=await setup(t);
  const routes=[
    ['GET','/api/admin/summary'],
    ['GET','/api/admin/export.csv'],
    ['GET','/api/admin/csv'],
    ['GET','/api/admin/data?view=week'],
    ['POST','/api/admin/barber'],
    ['POST','/api/admin/barbers'],
    ['POST','/api/admin/combo'],
    ['POST','/api/admin/anonymize'],
    ['POST','/api/admin/whatsapp'],
    ['POST','/api/admin/whatsapp-reminder']
  ];
  for(const [method,path] of routes){
    const r=method==='GET'?await x.get(path):await x.post(path,{});
    assert.equal(r.status,401,method+' '+path);
  }
  assert.equal((await x.get('/api/admin/export.csv',{cookie:'barber_session=invalido'})).status,401);
  assert.equal((await x.get('/api/admin/summary',{cookie:'barber_session=1.2.3'})).status,401);
});

test('barbeiros: adicionar, renomear, desativar e reativar preserva o histórico',async t=>{
  const x=await setup(t);
  const c=await x.cookie();
  const created=await x.admin('barber',{id:null,name:'Barbeiro Dois',active:true},c);
  assert.equal(created.status,201);
  const barber=(await created.json()).barber;
  assert.equal(barber.id,2);
  assert.equal(x.sql.prepare('SELECT COUNT(*) AS n FROM hours WHERE barber_id=2').get().n,7);
  let pub=await (await x.get('/api/public')).json();
  assert.ok(pub.barbers.some(b=>b.id===2&&b.name==='Barbeiro Dois'));

  const day=nextOpen(2);
  const booked=await x.book({day,barberId:2,start:600,name:'Cliente Histórico',phone:'5573999990001'});
  const renamed=await x.admin('barber',{id:2,name:'Barbeiro Renomeado',active:true},c);
  assert.equal(renamed.status,200);
  pub=await (await x.get('/api/public')).json();
  assert.ok(pub.barbers.some(b=>b.id===2&&b.name==='Barbeiro Renomeado'));

  assert.equal((await x.admin('barber',{id:2,name:'Barbeiro Renomeado',active:false},c)).status,200);
  pub=await (await x.get('/api/public')).json();
  assert.ok(!pub.barbers.some(b=>b.id===2));
  assert.equal((await x.get('/api/slots?serviceId=1&barberId=2&from='+day)).status,404);
  assert.equal((await x.post('/api/book',{...x.sample({day:nextOpen(3),start:600}),barberId:2})).status,404);

  const row=x.sql.prepare('SELECT * FROM bookings WHERE id=?').get(booked.id);
  assert.equal(row.barber_id,2);
  assert.equal(row.status,'active');
  assert.equal(row.customer,'Cliente Histórico');
  const data=await (await x.get('/api/admin/data?day='+day+'&barber=2',{cookie:c})).json();
  assert.equal(data.bookings.length,1);
  assert.equal(data.bookings[0].barber_name,'Barbeiro Renomeado');
  assert.ok(data.barbers.some(b=>b.id===2&&b.active===0));

  assert.equal((await x.admin('barber',{id:2,active:true},c)).status,200);
  pub=await (await x.get('/api/public')).json();
  assert.ok(pub.barbers.some(b=>b.id===2));

  assert.equal((await x.admin('barber',{id:null,name:'X'},c)).status,400);
  assert.equal((await x.admin('barber',{id:999,name:'Fantasma'},c)).status,404);
});

test('transições: Concluir, Não Compareceu e Cancelar são terminais; inválidas devolvem 409',async t=>{
  const x=await setup(t,{config:emailCfg});
  const c=await x.cookie();
  assert.equal((await x.admin('reminders',{channel:'email'},c)).status,200);
  const day=nextOpen(2);
  const row=id=>x.sql.prepare('SELECT * FROM bookings WHERE id=?').get(id);

  const a=await x.book({day,start:600,name:'Vai Concluir',reminder});
  assert.equal((await x.admin('complete',{id:a.id},c)).status,200);
  assert.equal(row(a.id).status,'completed');
  assert.equal(row(a.id).received,1);
  assert.equal(row(a.id).reminder_state,'cancelled');
  assert.equal(row(a.id).reminder_email,null);
  for(const [path,body] of [
    ['complete',{id:a.id}],
    ['no-show',{id:a.id}],
    ['status',{id:a.id,status:'no_show'}],
    ['status',{id:a.id,status:'completed'}],
    ['cancel',{id:a.id}],
    ['received',{id:a.id,received:false}],
    ['move',{id:a.id,day,start:720}]
  ]){
    const r=await x.admin(path,body,c);
    assert.equal(r.status,409,path+' não pode reverter uma reserva concluída');
  }

  const b=await x.book({day,start:660,name:'Vai Faltar',phone:'5573999990002',reminder});
  assert.equal((await x.admin('no-show',{id:b.id},c)).status,200);
  assert.equal(row(b.id).status,'no_show');
  assert.equal(row(b.id).received,0);
  assert.equal(row(b.id).reminder_state,'cancelled');
  assert.equal(row(b.id).reminder_email,null);
  for(const [path,body] of [
    ['complete',{id:b.id}],
    ['status',{id:b.id,status:'completed'}],
    ['no-show',{id:b.id}],
    ['cancel',{id:b.id}],
    ['move',{id:b.id,day,start:720}]
  ])assert.equal((await x.admin(path,body,c)).status,409,path+' não pode reverter no_show');

  const d=await x.book({day,start:780,name:'Vai Cancelar',phone:'5573999990003',reminder});
  assert.equal((await x.admin('cancel',{id:d.id},c)).status,200);
  assert.equal(row(d.id).status,'cancelled');
  assert.equal(row(d.id).reminder_state,'cancelled');
  assert.equal(row(d.id).reminder_email,null);
  for(const [path,body] of [
    ['complete',{id:d.id}],
    ['no-show',{id:d.id}],
    ['status',{id:d.id,status:'completed'}],
    ['cancel',{id:d.id}],
    ['move',{id:d.id,day,start:840}]
  ])assert.equal((await x.admin(path,body,c)).status,409,path+' não pode reverter cancelada');

  let sends=0;
  const reminders=await processReminders(x.app.env,{now:bookingTime(day,600)-3600_000,send:async()=>{sends++;return Response.json({ok:true})}});
  assert.deepEqual(reminders,{sent:0,failed:0});
  assert.equal(sends,0,'lembretes pendentes das reservas encerradas precisam ter sido cancelados');

  const e=await x.book({day,start:780,name:'Via Status',phone:'5573999990004'});
  assert.equal((await x.admin('status',{id:e.id,status:'completed'},c)).status,200);
  const done=row(e.id);
  assert.equal(done.status,'completed');
  assert.equal(done.received,1);
  assert.equal((await x.admin('status',{id:e.id,status:'invalid'},c)).status,400);
  assert.equal((await x.admin('complete',{id:'11111111-1111-1111-1111-111111111111'},c)).status,404);
});

test('bloqueios com presets por barbeiro e para todos respeitam conflitos atomicamente',async t=>{
  const x=await setup(t);
  const c=await x.cookie();
  assert.equal((await x.admin('barber',{id:null,name:'Barbeiro Dois',active:true},c)).status,201);
  const day=nextOpen(2);
  const blocks=()=>x.sql.prepare("SELECT barber_id,service_name,start_min,end_min,kind,status FROM bookings WHERE kind='block' AND day=? ORDER BY barber_id,start_min").all(day);

  assert.equal((await x.admin('block',{day,start:720,end:780,preset:'lunch',barberId:1},c)).status,200);
  assert.equal(blocks().length,1);
  assert.equal(blocks()[0].barber_id,1);
  assert.equal(blocks()[0].service_name,'Almoço');

  assert.equal((await x.admin('block',{day,start:840,end:900,preset:'off',barberId:'all'},c)).status,200);
  const off=blocks().filter(b=>b.start_min===840);
  assert.equal(off.length,2,'Todos os barbeiros deve criar um bloqueio ativo por barbeiro');
  assert.ok(off.every(b=>b.service_name==='Folga'));

  await x.book({day,start:600,name:'Conflito',phone:'5573999990010'});
  const conflict=await x.admin('block',{day,start:600,end:660,preset:'block',barberId:'all'},c);
  assert.equal(conflict.status,409);
  assert.match((await conflict.json()).error,/conflito|reserva ativa/i);
  assert.equal(blocks().filter(b=>b.start_min===600).length,0,'bloqueio global não pode gravar parcialmente');

  assert.equal((await x.admin('block',{day,start:600,end:660,preset:'block',barberId:2},c)).status,200);
  const specific=blocks().filter(b=>b.start_min===600);
  assert.equal(specific.length,1);
  assert.equal(specific[0].barber_id,2);
  assert.equal(specific[0].service_name,'Bloqueio');

  assert.equal((await x.admin('block',{day,start:600,end:630,preset:'invalido'},c)).status,400);
  assert.equal((await x.admin('block',{day,start:600,end:630,preset:'block',barberId:999},c)).status,404);
});

test('resumo financeiro diário e semanal exato por barbeiro e geral',async t=>{
  const x=await setup(t);
  const c=await x.cookie();
  assert.equal((await x.admin('barber',{id:null,name:'Barbeiro Dois',active:true},c)).status,201);
  const monday=nextWeekday(1),tuesday=addDays(monday,1);
  const block=await x.admin('block',{day:monday,start:840,end:900,preset:'lunch',barberId:1},c);
  assert.equal(block.status,200);

  const a=await x.book({day:monday,start:600,name:'Ana',phone:'5573999990101'});
  assert.equal((await x.admin('complete',{id:a.id},c)).status,200);
  const b=await x.book({day:monday,start:660,name:'Beto',phone:'5573999990102'});
  const dCancel=await x.book({day:monday,start:780,name:'Caio',phone:'5573999990103'});
  assert.equal((await x.admin('cancel',{id:dCancel.id},c)).status,200);
  const d=await x.book({day:monday,start:600,barberId:2,name:'Davi',phone:'5573999990104'});
  assert.equal((await x.admin('complete',{id:d.id},c)).status,200);
  await x.book({day:tuesday,start:600,serviceId:2,name:'Edu',phone:'5573999990105'});

  const summary=await (await x.get('/api/admin/summary?day='+monday,{cookie:c})).json();
  assert.equal(summary.day,monday);
  assert.equal(summary.weekStart,monday);
  assert.equal(summary.weekEnd,addDays(monday,6));
  const daily=summary.daily;
  assert.deepEqual(
    {completed:daily.general.completedCents,active:daily.general.activeCents,forecast:daily.general.forecastCents,
      top:daily.general.topService,topCount:daily.general.topServiceCount,occupied:daily.general.occupiedMinutes,
      available:daily.general.availableMinutes,percent:daily.general.occupancyPercent},
    {completed:7000,active:3500,forecast:3500,top:'Corte adulto',topCount:3,occupied:180,available:1020,percent:17.6}
  );
  const dayOne=daily.byBarber.find(item=>item.barberId===1),dayTwo=daily.byBarber.find(item=>item.barberId===2);
  assert.equal(daily.byBarber.length,2);
  assert.deepEqual({completed:dayOne.completedCents,active:dayOne.activeCents,top:dayOne.topService,topCount:dayOne.topServiceCount,
    occupied:dayOne.occupiedMinutes,available:dayOne.availableMinutes,percent:dayOne.occupancyPercent},
    {completed:3500,active:3500,top:'Corte adulto',topCount:2,occupied:120,available:480,percent:25});
  assert.deepEqual({completed:dayTwo.completedCents,active:dayTwo.activeCents,top:dayTwo.topService,topCount:dayTwo.topServiceCount,
    occupied:dayTwo.occupiedMinutes,available:dayTwo.availableMinutes,percent:dayTwo.occupancyPercent},
    {completed:3500,active:0,top:'Corte adulto',topCount:1,occupied:60,available:540,percent:11.1});

  const weekly=summary.weekly;
  assert.equal(weekly.from,monday);
  assert.equal(weekly.to,addDays(monday,6));
  assert.deepEqual({completed:weekly.general.completedCents,active:weekly.general.activeCents,
    top:weekly.general.topService,topCount:weekly.general.topServiceCount,occupied:weekly.general.occupiedMinutes,
    available:weekly.general.availableMinutes,percent:weekly.general.occupancyPercent},
    {completed:7000,active:9000,top:'Corte adulto',topCount:3,occupied:270,available:6420,percent:4.2});
  const weekOne=weekly.byBarber.find(item=>item.barberId===1);
  assert.deepEqual({completed:weekOne.completedCents,active:weekOne.activeCents,occupied:weekOne.occupiedMinutes,
    available:weekOne.availableMinutes,percent:weekOne.occupancyPercent},
    {completed:3500,active:9000,occupied:210,available:3180,percent:6.6});

  const filtered=await (await x.get('/api/admin/summary?day='+monday+'&barber=2',{cookie:c})).json();
  assert.equal(filtered.daily.byBarber.length,1);
  assert.equal(filtered.daily.byBarber[0].barberId,2);
  assert.equal(filtered.daily.general.completedCents,7000,'o total geral continua sendo de todos os barbeiros');
  const inData=await (await x.get('/api/admin/data?day='+monday,{cookie:c})).json();
  assert.equal(inData.summary.daily.general.percent??inData.summary.daily.general.occupancyPercent,17.6);
  assert.equal(inData.summary.weekly.general.activeCents,9000);
});

test('resumo financeiro trata divisão por zero em dia fechado e dia 100% bloqueado',async t=>{
  const x=await setup(t);
  const c=await x.cookie();
  const sunday=nextWeekday(0);
  const closed=await (await x.get('/api/admin/summary?day='+sunday,{cookie:c})).json();
  for(const item of [closed.daily.general,...closed.daily.byBarber]){
    assert.equal(item.availableMinutes,0);
    assert.equal(item.occupiedMinutes,0);
    assert.equal(item.occupancyPercent,0);
    assert.equal(item.occupancy.percent,0);
    assert.equal(Number.isFinite(item.occupancyPercent),true);
    assert.equal(item.topService,null);
  }
  const openDay=nextOpen(1);
  assert.equal((await x.admin('block',{day:openDay,start:540,end:1080,preset:'block',barberId:1},c)).status,200);
  const blocked=await (await x.get('/api/admin/summary?day='+openDay,{cookie:c})).json();
  assert.equal(blocked.daily.general.availableMinutes,0);
  assert.equal(blocked.daily.general.occupiedMinutes,0);
  assert.equal(blocked.daily.general.occupancyPercent,0);
  assert.equal(Number.isFinite(blocked.daily.general.occupancyPercent),true);
});

test('exportação CSV segura: BOM, ponto e vírgula, CRLF, aspas e proteção contra fórmulas',async t=>{
  const x=await setup(t);
  const c=await x.cookie();
  const day=nextOpen(2);
  const b1=await x.book({day,start:600,name:"=CMD|' /C calc'!A0",phone:'5573999990201'});
  const b2=await x.book({day,start:660,name:'@SUM(1+1)',phone:'5573999990202'});
  const b3=await x.book({day,start:780,name:'+1+1',phone:'5573999990203'});
  x.sql.prepare('UPDATE bookings SET customer=?,service_name=? WHERE id=?')
    .run(' +1+1','Corte "especial"; teste',b3.id);
  assert.equal((await x.admin('barber',{id:null,name:'Barbeiro Dois',active:true},c)).status,201);
  const b4=await x.book({day,start:600,barberId:2,name:'Segundo Barbeiro',phone:'5573999990204'});

  const res=await x.get('/api/admin/export.csv?day='+day,{cookie:c});
  assert.equal(res.status,200);
  assert.equal(res.headers.get('content-type'),'text/csv; charset=utf-8');
  assert.equal(res.headers.get('cache-control'),'no-store');
  assert.equal(res.headers.get('content-disposition'),'attachment; filename="agenda-'+day+'.csv"');
  const bytes=new Uint8Array(await res.arrayBuffer());
  assert.deepEqual([...bytes.slice(0,3)],[0xEF,0xBB,0xBF]);
  const text=new TextDecoder('utf-8',{ignoreBOM:true}).decode(bytes);
  assert.ok(text.startsWith('\uFEFF'));
  assert.ok(text.includes('\r\n'));
  assert.doesNotMatch(text.slice(1),/(?<!\r)\n/,'as quebras de linha devem ser CRLF');
  const lines=text.slice(1).split('\r\n');
  assert.equal(lines.at(-1),'');
  assert.equal(lines[0],'Data;Início;Fim;Barbeiro;Tipo;Status;Serviço;Cliente;Telefone;Pagamento;Valor (R$);Recebido;Código;Lembrete');
  assert.ok(text.includes("'=CMD|' /C calc'!A0"));
  assert.ok(text.includes("'@SUM(1+1)"));
  assert.ok(text.includes(";' +1+1;"));
  assert.ok(text.includes('"Corte ""especial""; teste"'));
  assert.doesNotMatch(text,/(?:^|;)=CMD/);
  assert.doesNotMatch(text,/(?:^|;)@SUM/);
  assert.doesNotMatch(text,/(?:^|;)\+1\+1/);
  assert.doesNotMatch(text,/(?:^|;) \+1\+1/);
  assert.ok(text.includes(b1.code));
  assert.ok(text.includes(b2.code));
  assert.ok(text.includes('35,00'));

  const filtered=await x.get('/api/admin/export.csv?day='+day+'&barber=2',{cookie:c});
  assert.equal(filtered.status,200);
  const filteredText=await filtered.text();
  assert.ok(filteredText.includes('Segundo Barbeiro'));
  assert.ok(!filteredText.includes('=CMD'));
  assert.ok(filteredText.includes(b4.code));

  const next=addDays(day,1);
  await x.book({day:next,start:600,name:'Outro Dia',phone:'5573999990205'});
  const week=weekRangeOf(day);
  const weekRes=await x.get('/api/admin/export.csv?day='+day+'&view=week',{cookie:c});
  assert.equal(weekRes.status,200);
  assert.equal(weekRes.headers.get('content-disposition'),'attachment; filename="agenda-'+week.from+'_'+week.to+'.csv"');
  const weekText=await weekRes.text();
  assert.ok(weekText.includes('Outro Dia'));
  assert.ok(weekText.includes('Segundo Barbeiro'));

  for(const evil of ['=1+1',' +1+1','  -2','@SUM(1+1)','+cmd','-2','\t=1','\r=1']){
    assert.ok(csvField(evil).replace(/^"/,'').startsWith("'"),JSON.stringify(evil));
  }
  assert.equal(csvField('texto normal'),'texto normal');
  assert.equal(csvField('a;b'),'"a;b"');
  assert.equal(csvField('a"b'),'"a""b"');
});

test('assistente de combo soma duração e preço e aplica desconto no servidor',async t=>{
  const x=await setup(t);
  const c=await x.cookie();
  const percent=await x.admin('combo',{name:'Combo Corte + Barba',serviceIds:[1,2],discountType:'percent',discountValue:10},c);
  assert.equal(percent.status,201);
  const created=(await percent.json()).service;
  assert.equal(created.minutes,150);
  assert.equal(created.cents,8100);
  assert.equal(created.active,1);
  const pub=await (await x.get('/api/public')).json();
  const found=pub.services.find(s=>s.id===created.id);
  assert.ok(found);
  assert.equal(found.name,'Combo Corte + Barba');
  assert.equal(found.minutes,150);
  assert.equal(found.cents,8100);

  const amount=await x.admin('combo',{name:'Combo com desconto em reais',serviceIds:[1,2],discountType:'cents',discountValue:500},c);
  assert.equal(amount.status,201);
  assert.equal((await amount.json()).service.cents,8500);
  const plain=await x.admin('combo',{name:'Combo sem desconto',serviceIds:[1,2]},c);
  assert.equal(plain.status,201);
  assert.equal((await plain.json()).service.cents,9000);

  assert.equal((await x.admin('combo',{name:'Só um serviço',serviceIds:[1]},c)).status,400);
  assert.equal((await x.admin('combo',{name:'Serviço repetido',serviceIds:[1,1]},c)).status,400);
  assert.equal((await x.admin('combo',{name:'Serviço inexistente',serviceIds:[1,999]},c)).status,404);
  assert.equal((await x.admin('combo',{name:'Percentual inválido',serviceIds:[1,2],discountType:'percent',discountValue:101},c)).status,400);
  assert.equal((await x.admin('combo',{name:'Desconto maior que total',serviceIds:[1,2],discountType:'cents',discountValue:9001},c)).status,400);
  assert.equal((await x.admin('combo',{name:'Desconto negativo',serviceIds:[1,2],discountType:'cents',discountValue:-1},c)).status,400);
  assert.equal((await x.admin('combo',{name:'Tipo inválido',serviceIds:[1,2],discountType:'outro',discountValue:1},c)).status,400);

  await x.admin('service',{id:null,name:'Extra 90',minutes:90,cents:100,active:true},c);
  await x.admin('service',{id:null,name:'Extra 60',minutes:60,cents:100,active:true},c);
  const count=()=>x.sql.prepare('SELECT COUNT(*) AS n FROM services').get().n;
  const before=count();
  assert.equal((await x.admin('combo',{name:'Longo demais',serviceIds:[2,3,4]},c)).status,400);
  assert.equal(count(),before,'combo inválido não pode gravar serviço parcial');
});

test('anonimização LGPD exige confirmação, cancela lembretes e preserva caixa e métricas',async t=>{
  const x=await setup(t,{config:emailCfg});
  const c=await x.cookie();
  assert.equal((await x.admin('reminders',{channel:'email'},c)).status,200);
  const dayOne=nextOpen(2),dayTwo=nextOpen(3);
  const a=await x.book({day:dayOne,start:600,name:'Cliente LGPD',phone:'5573999990020',reminder});
  assert.equal((await x.admin('complete',{id:a.id},c)).status,200);
  const b=await x.book({day:dayTwo,start:600,name:'Cliente LGPD',phone:'5573999990020',reminder:{...reminder,email:'outro@example.test'}});
  const row=id=>x.sql.prepare('SELECT * FROM bookings WHERE id=?').get(id);
  assert.equal(row(b.id).reminder_state,'pending');
  assert.equal(row(b.id).reminder_email,'outro@example.test');

  assert.equal((await x.admin('anonymize',{id:a.id},c)).status,400);
  assert.equal(row(a.id).customer,'Cliente LGPD');

  const single=await x.admin('anonymize',{id:a.id,confirm:true},c);
  assert.equal(single.status,200);
  assert.equal((await single.json()).anonymized,1);
  const anonA=row(a.id);
  assert.equal(anonA.customer,'Cliente anonimizado');
  assert.equal(anonA.phone,'');
  assert.equal(anonA.reminder_email,null);
  assert.equal(anonA.cents,3500);
  assert.equal(anonA.service_id,1);
  assert.equal(anonA.service_name,'Corte adulto');
  assert.equal(anonA.barber_id,1);
  assert.equal(anonA.day,dayOne);
  assert.equal(anonA.start_min,600);
  assert.equal(anonA.status,'completed');
  assert.equal(anonA.received,1);

  const byPhone=await x.admin('anonymize',{phone:'(73) 99999-0020',confirm:true},c);
  assert.equal(byPhone.status,200);
  assert.equal((await byPhone.json()).anonymized,1);
  const anonB=row(b.id);
  assert.equal(anonB.customer,'Cliente anonimizado');
  assert.equal(anonB.phone,'');
  assert.equal(anonB.reminder_email,null);
  assert.equal(anonB.reminder_state,'cancelled');
  assert.equal(anonB.reminder_at,null);
  assert.equal(anonB.cents,3500);
  assert.equal(anonB.day,dayTwo);
  assert.equal(anonB.status,'active');

  let sends=0;
  const out=await processReminders(x.app.env,{now:bookingTime(dayTwo,600)-3600_000,send:async()=>{sends++;return Response.json({ok:true})}});
  assert.deepEqual(out,{sent:0,failed:0});
  assert.equal(sends,0);
  const metrics=await (await x.get('/api/admin/summary?day='+dayTwo,{cookie:c})).json();
  assert.equal(metrics.daily.general.activeCents,3500,'o valor financeiro da reserva anonimizada continua no caixa');
  assert.equal(metrics.daily.general.topService,'Corte adulto');

  const audits=x.sql.prepare("SELECT * FROM audit_log WHERE action='anonymize' ORDER BY id").all();
  assert.equal(audits.length,2);
  for(const audit of audits){
    assert.equal(audit.details.includes('Cliente LGPD'),false);
    assert.equal(audit.details.includes('5573999990020'),false);
    assert.equal(audit.details.includes('example.test'),false);
  }
  assert.equal((await x.admin('anonymize',{id:'11111111-1111-1111-1111-111111111111',confirm:true},c)).status,404);
  assert.equal((await x.admin('anonymize',{phone:'123',confirm:true},c)).status,400);
  const block=await x.admin('block',{day:dayTwo,start:660,end:720,preset:'block',barberId:1},c);
  assert.equal(block.status,200);
  const blocks=()=>x.sql.prepare("SELECT id FROM bookings WHERE kind='block' AND day=? AND start_min=660").all(dayTwo);
  assert.equal((await x.admin('anonymize',{id:blocks()[0].id,confirm:true},c)).status,409);
});

test('lembrete manual no WhatsApp gera link seguro só com dígitos e mensagem completa',async t=>{
  const x=await setup(t);
  const c=await x.cookie();
  const day=nextOpen(2);
  const booked=await x.book({day,start:600,name:'Ana & Cia',phone:'(73) 99999-0000'});
  const res=await x.admin('whatsapp',{id:booked.id},c);
  assert.equal(res.status,200);
  const body=await res.json();
  assert.match(body.url,/^https:\/\/wa\.me\/5573999990000\?text=/);
  assert.match(body.url,/^https:\/\/wa\.me\/\d+\?text=/);
  assert.equal(/^https:\/\/wa\.me\/\d+\?text=[^&]+$/.test(body.url),true,'o número tem apenas dígitos e o texto é codificado');
  const text=decodeURIComponent(body.url.split('?text=')[1]);
  assert.match(text,/Ana & Cia/);
  assert.match(text,/Corte adulto/);
  assert.match(text,/Barbeiro principal/);
  assert.match(text,new RegExp(day.split('-').reverse().join('/')));
  assert.match(text,/10:00/);
  assert.ok(text.includes(booked.code));
  assert.equal(body.message,text);
  const alias=await x.admin('whatsapp-reminder',{id:booked.id},c);
  assert.equal(alias.status,200);
  assert.equal((await alias.json()).url,body.url);

  const block=await x.admin('block',{day,start:660,end:720,preset:'block',barberId:1},c);
  assert.equal(block.status,200);
  const blockId=x.sql.prepare("SELECT id FROM bookings WHERE kind='block' AND day=? AND start_min=660").get(day).id;
  assert.equal((await x.admin('whatsapp',{id:blockId},c)).status,409);

  const noPhone=await x.admin('create',{serviceId:1,day,start:840,name:'Sem Telefone',phone:'',payment:'cash'},c);
  assert.equal(noPhone.status,201);
  assert.equal((await x.admin('whatsapp',{id:(await noPhone.json()).id},c)).status,400);

  assert.equal((await x.admin('complete',{id:booked.id},c)).status,200);
  assert.equal((await x.admin('whatsapp',{id:booked.id},c)).status,409);
});

test('visão semanal e filtro por barbeiro na agenda e no resumo',async t=>{
  const x=await setup(t);
  const c=await x.cookie();
  assert.equal((await x.admin('barber',{id:null,name:'Barbeiro Dois',active:true},c)).status,201);
  const monday=nextWeekday(1);
  await x.book({day:monday,start:600,name:'Primeiro',phone:'5573999990301'});
  await x.book({day:monday,start:600,barberId:2,name:'Segundo',phone:'5573999990302'});
  await x.book({day:addDays(monday,1),start:600,name:'Terceiro',phone:'5573999990303'});
  const week=await (await x.get('/api/admin/data?day='+monday+'&view=week',{cookie:c})).json();
  assert.equal(week.view,'week');
  assert.equal(week.weekStart,monday);
  assert.equal(week.weekEnd,addDays(monday,6));
  assert.equal(week.bookings.length,3);
  assert.ok(week.bookings.every(b=>'barber_name' in b));
  const filtered=await (await x.get('/api/admin/data?day='+monday+'&view=week&barber=2',{cookie:c})).json();
  assert.equal(filtered.bookings.length,1);
  assert.equal(filtered.bookings[0].barber_id,2);
  assert.equal(filtered.summary.daily.byBarber.length,1);
  assert.equal(filtered.summary.daily.byBarber[0].barberId,2);
  assert.ok(filtered.summary.daily.general);
  assert.equal((await x.get('/api/admin/data?day='+monday,{cookie:c})).status,200);
  const dayOnly=await (await x.get('/api/admin/data?day='+monday,{cookie:c})).json();
  assert.equal(dayOnly.view,'day');
  assert.equal(dayOnly.bookings.length,2);
  assert.equal((await x.get('/api/admin/data?day=invalido',{cookie:c})).status,400);
  assert.equal((await x.get('/api/admin/data?day='+monday+'&barber=abc',{cookie:c})).status,400);
  assert.equal((await x.get('/api/admin/summary?day=invalido',{cookie:c})).status,400);
  assert.equal((await x.get('/api/admin/export.csv?day=invalido',{cookie:c})).status,400);
});

test('CSP restritiva e ausência de innerHTML, eval, scripts/handlers/estilos inline',async t=>{
  const x=await setup(t);
  const files=['painel.html','admin.mjs','styles.css','booking.mjs','minha-reserva.mjs','shared.mjs'];
  for(const file of files){
    const text=readFileSync(new URL('../public/'+file,import.meta.url),'utf8');
    assert.doesNotMatch(text,/\b(innerHTML|outerHTML|insertAdjacentHTML)\b/,file);
    assert.doesNotMatch(text,/\beval\s*\(|new\s+Function\b/,file);
    if(file.endsWith('.html')){
      assert.doesNotMatch(text,/\son[a-z]+\s*=/i,file);
      assert.doesNotMatch(text,/<script(?![^>]*\bsrc=)[^>]*>/i,file);
      assert.doesNotMatch(text,/\sstyle\s*=/i,file);
    }
  }
  const source=readFileSync(new URL('../src/worker.mjs',import.meta.url),'utf8');
  assert.doesNotMatch(source,/innerHTML|eval\s*\(|new\s+Function/);
  const adminSource=readFileSync(new URL('../public/admin.mjs',import.meta.url),'utf8');
  assert.match(adminSource,/https:\/\/wa\.me\//);
  assert.match(adminSource,/link\.rel='noopener noreferrer'/);
  const page=await x.get('/painel');
  assert.equal(page.status,200);
  const csp=page.headers.get('content-security-policy');
  assert.match(csp,/script-src 'self'/);
  assert.match(csp,/style-src 'self'/);
  assert.doesNotMatch(csp,/unsafe-inline|unsafe-eval/);
  const html=await page.text();
  for(const id of ['barber-filter','view-day','view-week','summary-daily','summary-weekly','barber-form','barber-list',
    'block-preset','block-barber','combo-form','combo-services','combo-preview','export-csv']){
    assert.match(html,new RegExp('id="'+id+'"'),'controle ausente: '+id);
  }
});
