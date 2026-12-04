import {test} from 'node:test';
import assert from 'node:assert/strict';
import {localApp,demoKey} from '../local/server.mjs';
import {today,addDays,weekday,validDay,overlaps,minute} from '../src/time.mjs';
const tmr=()=>{let d=addDays(today().day,1);if(weekday(d)===0)d=addDays(d,1);return d};
async function setup(t){
  const app=localApp();const origin=await app.listen();
  t.after(()=>app.close());
  const get=(p,cookie)=>fetch(origin+p,{headers:cookie?{cookie}:{}});
  const post=(p,v,cookie,override=origin)=>fetch(origin+p,{method:'POST',headers:{'content-type':'application/json',origin:override,...(cookie?{cookie}:{})},body:JSON.stringify(v)});
  const auth=async()=>{
    const r=await post('/api/admin/login',{key:demoKey});assert.equal(r.status,200);
    const c=r.headers.get('set-cookie');assert.match(c,/HttpOnly/);assert.match(c,/SameSite=Strict/);return c.split(';')[0];
  };
  const raw=(v={})=>({serviceId:1,day:tmr(),start:600,name:'João Teste',phone:'73000000000',payment:'pix',...v});
  const slots=async(day=tmr(),id=1)=>{
    const r=await get('/api/slots?service='+id+'&from='+day);assert.equal(r.status,200);
    return (await r.json()).days[0].slots;
  };
  return {get,post,auth,raw,slots,app};
}
test('cliente e painel carregam as rotas reais e seus scripts',async t=>{
  const {get}=await setup(t);
  const a=await get('/'), b=await get('/painel');
  assert.equal(a.status,200); assert.equal(b.status,200);
  assert.match(a.headers.get('content-security-policy'),/script-src 'self'/);
  assert.match(await a.text(),/Confirme a reserva/);assert.match(await b.text(),/Área privada|ÁREA PRIVADA/);
  assert.match((await get('/booking.mjs')).headers.get('content-type'),/javascript/);
});
test('dois clientes HTTP concorrentes: um confirma, o outro recebe 409',async t=>{
  const {get,post,auth,raw,slots}=await setup(t);
  assert.ok((await slots()).includes(600));
  const requests=[post('/api/book',raw()),post('/api/book',raw({name:'Maria Teste',phone:'73000000001'}))];
  const rs=await Promise.all(requests);
  assert.deepEqual(rs.map(r=>r.status).sort(),[201,409]);
  const confirmed=await rs.find(r=>r.status===201).json();
  assert.equal(confirmed.start,600);assert.equal(confirmed.end,660);assert.equal(confirmed.payment,'pix');
  assert.equal((await rs.find(r=>r.status===409).json()).error.includes('indisponível'),true);
  const s=await slots();
  for(const n of [555,570,585,600,615,630,645])assert.ok(!s.includes(n));
  assert.ok(s.includes(540));assert.ok(s.includes(660));
  const data=await (await get('/api/admin/data?day='+tmr(),await auth())).json();
  assert.equal(data.bookings.length,1);assert.equal(data.received,0);assert.equal(data.receivable,3500);
});
test('competição por períodos parcialmente sobrepostos de serviços diferentes',async t=>{
  const {post,raw}=await setup(t);
  const r=await Promise.all([post('/api/book',raw({serviceId:2,start:585})),post('/api/book',raw({start:630}))]);
  assert.deepEqual(r.map(v=>v.status).sort(),[201,409]);
});
test('bloqueio manual e encaixe compartilham a agenda pública',async t=>{
  const {post,auth,raw,slots}=await setup(t);const c=await auth();
  assert.equal((await post('/api/admin/block',{day:tmr(),start:600,end:630,name:'Pausa extra'},c)).status,200);
  assert.equal((await post('/api/book',raw())).status,409);
  assert.equal((await post('/api/admin/create',raw({start:630,phone:''}),c)).status,201);
  assert.ok(!(await slots()).includes(660));
});
test('remarcação e cancelamento liberam a janela anterior',async t=>{
  const {post,auth,raw,slots}=await setup(t);const c=await auth();
  const booking=await (await post('/api/book',raw())).json();
  assert.equal((await post('/api/admin/move',{id:booking.id,day:tmr(),start:660},c)).status,200);
  assert.ok((await slots()).includes(600));
  assert.ok(!(await slots()).includes(660));
  assert.equal((await post('/api/admin/cancel',{id:booking.id},c)).status,200);
  assert.ok((await slots()).includes(660));
});
test('remarcação que sobrepõe outro corte falha e mantém o original',async t=>{
  const {post,auth,raw,slots}=await setup(t);const c=await auth();
  const a=await (await post('/api/book',raw())).json();
  assert.equal((await post('/api/book',raw({start:660}))).status,201);
  assert.equal((await post('/api/admin/move',{id:a.id,day:tmr(),start:630},c)).status,409);
  assert.ok(!(await slots()).includes(600));
});
test('Pix não é cobrança: recebido é lançado separadamente',async t=>{
  const {get,post,auth,raw}=await setup(t);const c=await auth();
  const a=await (await post('/api/book',raw())).json();
  const data=async()=>await (await get('/api/admin/data?day='+tmr(),c)).json();
  assert.equal((await data()).receivable,3500);
  assert.equal((await post('/api/admin/received',{id:a.id,received:true},c)).status,200);
  const d=await data();assert.equal(d.received,3500);assert.equal(d.receivable,0);
  assert.equal((await post('/api/admin/cancel',{id:a.id},c)).status,409);
});
test('contatos e lista nominal são privados, e gravação exige origem correta',async t=>{
  const {get,post,raw}=await setup(t);
  assert.equal((await post('/api/book',raw(),null,'https://estranho.example')).status,403);
  assert.equal((await get('/api/admin/data')).status,401);
  assert.equal((await get('/api/admin/data','barber_session=invalid')).status,401);
  assert.equal((await post('/api/book',raw())).status,201);
  assert.doesNotMatch(await (await get('/api/public')).text(),/João|73000000000/);
  assert.doesNotMatch(await (await get('/api/slots?service=1&from='+tmr())).text(),/João|73000000000/);
});
test('grade respeita pausa, expediente, horário futuro e tamanho do corte',async t=>{
  const {post,raw,slots}=await setup(t);
  const s=await slots();
  for(const unavailable of [510,675,720,765,1035])assert.ok(!s.includes(unavailable));
  for(const ok of [540,660,780,1020])assert.ok(s.includes(ok));
  assert.equal((await post('/api/book',raw({start:675}))).status,409);
  assert.equal((await post('/api/book',raw({start:601}))).status,409);
  assert.equal((await post('/api/book',raw({day:addDays(today().day,-1)}))).status,400);
});
test('configuração de serviços e expediente muda a visão pública sem preço retroativo',async t=>{
  const {get,post,auth,raw,slots}=await setup(t);const c=await auth();
  assert.equal((await post('/api/book',raw())).status,201);
  assert.equal((await post('/api/admin/service',{id:1,name:'Corte atualizado',minutes:30,cents:4200,active:true},c)).status,200);
  const p=await (await get('/api/public')).json();assert.equal(p.services[0].cents,4200);
  const a=await (await get('/api/admin/data?day='+tmr(),c)).json();
  assert.equal(a.bookings[0].cents,3500);assert.equal(a.bookings[0].end_min,660);
  const hours=a.hours.map(h=>({weekday:h.weekday,opened:!!h.opened,start:'09:00',end:'18:00',breakStart:'',breakEnd:''}));
  hours[weekday(tmr())].opened=false;
  assert.equal((await post('/api/admin/cancel',{id:a.bookings[0].id},c)).status,200);
  assert.equal((await post('/api/admin/hours',{hours},c)).status,200);
  assert.deepEqual(await slots(),[]);
});
test('controla abuso de tentativas de login e não aceita chave curta',async t=>{
  const {post}=await setup(t);
  for(let i=0;i<8;i++)assert.equal((await post('/api/admin/login',{key:'errada'})).status,401);
  assert.equal((await post('/api/admin/login',{key:demoKey})).status,429);
});
test('utilidades de calendário tratam limites abertos e dias inválidos',()=>{
  assert.equal(validDay('2026-02-30'),false);assert.equal(validDay('2028-02-29'),true);
  assert.equal(minute('24:00'),1440);assert.equal(overlaps(600,660,660,720),false);
});
test('bloqueia reserva com preço antigo sem alterar a agenda',async t=>{
  const {post,auth,raw,slots}=await setup(t);const c=await auth();
  assert.equal((await post('/api/admin/service',{id:1,name:'Corte adulto',minutes:60,cents:3900,active:true},c)).status,200);
  assert.equal((await post('/api/book',raw({quoteCents:3500,quoteMinutes:60}))).status,409);
  assert.ok((await slots()).includes(600));
  assert.equal((await post('/api/book',raw({quoteCents:3900,quoteMinutes:60}))).status,201);
});
