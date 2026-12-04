// Casos de regressão com relógio e provedor fictícios; só o servidor de teste usa HTTP em loopback.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {localApp,demoKey} from '../local/server.mjs';
import {today,addDays,validDay,weekday,upcoming} from '../src/time.mjs';
import {bookingTime,processReminders,sendReminder} from '../src/reminders.mjs';

const config={
  REMINDER_EMAIL_URL:'https://script.google.com/macros/s/FICTICIO/exec',
  REMINDER_EMAIL_SECRET:'chave-sintetica-apenas-para-testes'
};
const nextOpen=()=>{
  let d=addDays(today().day,1);
  if(weekday(d)===0)d=addDays(d,1);
  return d;
};
async function setup(t) {
  const app=localApp({config}),origin=await app.listen(),day=nextOpen();
  t.after(()=>app.close());
  const post=(path,data,cookie)=>fetch(origin+path,{
    method:'POST',headers:{origin,'content-type':'application/json',...(cookie?{cookie}:{})},
    body:JSON.stringify(data)
  });
  const login=await post('/api/admin/login',{key:demoKey});
  assert.equal(login.status,200);
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const sample={serviceId:1,day,start:600,name:'Pessoa de Teste',phone:'73000000000',payment:'pix'};
  const booked=async (more={})=>{
    const r=await post('/api/book',{...sample,...more});
    assert.equal(r.status,201,await r.clone().text());
    return await r.json();
  };
  const admin=(endpoint,body)=>post('/api/admin/'+endpoint,body,cookie);
  const row=id=>app.env.DB.sql.prepare('SELECT * FROM bookings WHERE id=?').get(id);
  return {app,day,post,admin,row,sample,booked};
}
// A barreira força duas ações legítimas do painel a ler a mesma versão antes de gravar.
function shareSnapshot(db) {
  let arrived=0,open;
  const second=new Promise(r=>{open=r});
  const prepare=db.prepare;
  db.prepare=(sql)=>{
    const stmt=prepare(sql);
    if(sql!=="SELECT * FROM bookings WHERE id=? AND status='active'")return stmt;
    const bind=stmt.bind;
    stmt.bind=(...args)=>{
      const bound=bind(...args),first=bound.first;
      bound.first=async ()=>{
        const old=await first();
        if(++arrived<=2){
          if(arrived===2)open();
          await second;
        }
        return old;
      };
      return bound;
    };
    return stmt;
  };
}
const simulateEmail=()=>Response.json({ok:true});

test('15 pedidos legítimos no mesmo horário não duplicam reserva',async t=>{
  const x=await setup(t);
  const results=await Promise.all(Array.from({length:15},()=>{
    return x.post('/api/book',x.sample).then(r=>r.status);
  }));
  assert.equal(results.filter(x=>x===201).length,1);
  assert.equal(results.filter(x=>x===409).length,14);
  assert.equal(x.app.env.DB.sql.prepare("SELECT count(*) as n FROM bookings WHERE status='active'").get().n,1);
});

test('duas remarcações da mesma versão não sobrescrevem silenciosamente uma à outra', {timeout:3000},async t=>{
  const x=await setup(t),b=await x.booked();
  shareSnapshot(x.app.env.DB);
  const requests=[660,780];
  const results=await Promise.all(requests.map(start=>x.admin('move',{id:b.id,day:x.day,start})));
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  assert.equal(x.row(b.id).start_min,requests[results.findIndex(r=>r.status===200)]);
  assert.equal(x.row(b.id).reminder_version,1);
});

test('uma aba desatualizada do painel não altera uma reserva já remarcada',async t=>{
  const x=await setup(t),b=await x.booked();
  const current=x.row(b.id).reminder_version;
  assert.equal((await x.admin('move',{id:b.id,version:current,day:x.day,start:660})).status,200);
  const stale=await x.admin('move',{id:b.id,version:current,day:x.day,start:780});
  assert.equal(stale.status,409);
  assert.match((await stale.json()).error,/outra sessão/);
  assert.equal(x.row(b.id).start_min,660);
});

test('cancelamento e baixa de Pix concorrentes não deixam reserva cancelada e paga', {timeout:3000},async t=>{
  const x=await setup(t),b=await x.booked();
  shareSnapshot(x.app.env.DB);
  const [cancel,received]=await Promise.all([x.admin('cancel',{id:b.id}),x.admin('received',{id:b.id,received:true})]);
  assert.deepEqual([cancel.status,received.status].sort(),[200,409]);
  const record=x.row(b.id);
  assert.equal(record.status,cancel.status===200?'cancelled':'active');
  assert.equal(record.received,received.status===200?1:0);
});

test('lembrete não chega ao provedor quando o cron passou do limite depois de selecionar a reserva',async t=>{
  const x=await setup(t);
  assert.equal((await x.admin('reminders',{channel:'email'})).status,200);
  const b=await x.booked({reminder:{channel:'email',consent:true,email:'teste@example.test'}});
  const due=x.row(b.id).reminder_at;
  let sends=0;
  const result=await processReminders(x.app.env,{
    now:due,clock:()=>due+12*60_000+1,send:async()=>{sends++;return simulateEmail()}
  });
  assert.deepEqual(result,{sent:0,failed:0});
  assert.equal(sends,0);
  assert.equal(x.row(b.id).reminder_state,'skipped');
});

test('lembrete que expira depois do bloqueio do item não chega ao provedor',async t=>{
  const x=await setup(t);
  assert.equal((await x.admin('reminders',{channel:'email'})).status,200);
  const b=await x.booked({reminder:{channel:'email',consent:true,email:'teste@example.test'}});
  const due=x.row(b.id).reminder_at;
  let clockCalls=0,sends=0;
  const result=await processReminders(x.app.env,{now:due,clock:()=>++clockCalls===1?due:due+12*60_000+1,
    send:async()=>{sends++;return simulateEmail()}});
  assert.deepEqual(result,{sent:0,failed:0});
  assert.equal(sends,0);
  assert.equal(x.row(b.id).reminder_state,'skipped');
});

test('remetente grava o horário de confirmação do provedor, não o início do cron',async t=>{
  const x=await setup(t);
  assert.equal((await x.admin('reminders',{channel:'email'})).status,200);
  const b=await x.booked({reminder:{channel:'email',consent:true,email:'teste@example.test'}});
  const due=x.row(b.id).reminder_at;
  let clock=due;
  const send=async()=>{clock+=9000;return simulateEmail()};
  assert.equal((await processReminders(x.app.env,{now:due,clock:()=>clock,send})).sent,1);
  assert.equal(x.row(b.id).reminder_sent_at,due+9000);
});

test('e-mail que cruza a meia-noite da Bahia usa a data da reserva sem dizer hoje',async()=>{
  const day='2027-01-01',start=15,due=bookingTime(day,start)-3600_000;
  assert.deepEqual(today(new Date(due)),{day:'2026-12-31',min:1395});
  const b={id:'teste',day,start_min:start,customer:'Pessoa de Teste',service_name:'Corte',shop_name:'Barbearia de Teste',
    reminder_channel:'email',reminder_email:'teste@example.test',reminder_version:1};
  let msg;
  await sendReminder(config,b,async (_url,request)=>{
    msg=JSON.parse(JSON.parse(request.body).data);
    return simulateEmail();
  },due);
  assert.match(msg.text,/01\/01\/2027.*00:15/);
  assert.doesNotMatch(msg.text,/\bhoje\b/i);
});

test('virada de mês na Bahia, data bissexta e limite inclusivo de 28 dias',()=>{
  assert.deepEqual(today(new Date('2028-03-01T02:59:59Z')),{day:'2028-02-29',min:1439});
  assert.deepEqual(today(new Date('2028-03-01T03:00:00Z')),{day:'2028-03-01',min:0});
  assert.equal(validDay('2027-02-29'),false);
  assert.equal(addDays('2028-02-29',28),'2028-03-28');
  const now={day:'2028-02-29',min:600};
  assert.equal(upcoming(now.day,600,now),false);
  assert.equal(upcoming(now.day,601,now),true);
  assert.equal(upcoming('2028-03-28',600,now),true);
  assert.equal(upcoming('2028-03-29',600,now),false);
});

test('novo expediente preserva cortes confirmados e permite tentar de novo depois de remarcar',async t=>{
  const x=await setup(t),b=await x.booked(),weekDay=weekday(x.day),otherDay=(weekDay+1)%7;
  const current=()=>x.app.env.DB.sql.prepare('SELECT * FROM hours ORDER BY weekday').all();
  const before=current();
  const label=n=>String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0');
  const hours=before.map(h=>({weekday:h.weekday,opened:!!h.opened,start:label(h.start_min),end:label(h.end_min),
    breakStart:h.break_start==null?'':label(h.break_start),breakEnd:h.break_end==null?'':label(h.break_end)}));
  hours[otherDay].start='08:45';
  hours[weekDay].breakStart='10:30';
  hours[weekDay].breakEnd='13:00';
  const refused=await x.admin('hours',{hours});
  assert.equal(refused.status,409);
  assert.match((await refused.json()).error,/remarque ou cancele/i);
  assert.deepEqual(current(),before,'um conflito não pode salvar parcialmente a semana');
  assert.equal(x.row(b.id).start_min,600);
  assert.equal((await x.admin('move',{id:b.id,day:x.day,start:780})).status,200);
  assert.equal((await x.admin('hours',{hours})).status,200,'o corte pode começar na hora em que a pausa termina');
  assert.equal(current()[otherDay].start_min,525);
  assert.equal(current()[weekDay].break_end,780);
});
