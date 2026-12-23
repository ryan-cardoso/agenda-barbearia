// Testa o Worker com o emulador oficial (Miniflare, incluído pelo Wrangler).
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {Miniflare,convertV4MiniflareOptions,Log,LogLevel} from 'miniflare';
import {processReminders,bookingTime} from '../src/reminders.mjs';
import {today,addDays,weekday} from '../src/time.mjs';
const key='chave-cloudflare-teste-local-2026';
const emailCfg={REMINDER_EMAIL_URL:'https://script.google.com/macros/s/FICTICIO/exec',REMINDER_EMAIL_SECRET:'segredo-ficticio-estavel-de-teste'};
const id='00000000-0000-0000-0000-000000000002';
// Evita baixar metadados remotos de Request.cf: este ensaio é local.
const mf=new Miniflare(convertV4MiniflareOptions({cf:false,log:new Log(LogLevel.DEBUG),workers:[{name:'agenda-barbearia',
  modulesRoot:fileURLToPath(new URL('../src/',import.meta.url)),
  modules:['worker.mjs','time.mjs','reminders.mjs','reports.mjs'].map(name=>({type:'ESModule',path:fileURLToPath(new URL('../src/'+name,import.meta.url))})),
  compatibilityDate:'2026-12-02',bindings:{ADMIN_KEY:key,...emailCfg},d1Databases:{DB:id},
  assets:{directory:fileURLToPath(new URL('../public',import.meta.url)),binding:'ASSETS',run_worker_first:true,assetConfig:{html_handling:'none'}}
}]}));
try{
  const db=await mf.getD1Database('DB');
  for(const m of ['0001_initial.sql','0002_reminders.sql','0003_barbers.sql','0004_fase3.sql']){
    const sql=readFileSync(new URL('../migrations/'+m,import.meta.url),'utf8');
    for(const statement of sql.trim().split(/;\s*\n(?=(?:CREATE|INSERT|ALTER|DROP|UPDATE|DELETE|PRAGMA)\b)/i))await db.prepare(statement).run();
  }
  const target=await mf.getWorker('agenda-barbearia');
  const origin='http://localhost';
  const post=(p,v,cookie)=>target.fetch(origin+p,{method:'POST',
    headers:{origin,'content-type':'application/json',...(cookie?{cookie}:{})},body:JSON.stringify(v)});
  const home=await target.fetch(origin+'/');
  const html=await home.text();assert.equal(home.status,200,html);assert.match(html,/Escolha o serviço/);
  const adminPage=await target.fetch(origin+'/painel');
  assert.equal(adminPage.status,200);assert.match(await adminPage.text(),/Painel do barbeiro/);
  const a=await target.fetch(origin+'/api/public');
  assert.equal(a.status,200);
  assert.equal((await a.json()).services.length,2);
  let day=addDays(today().day,1); if(weekday(day)===0)day=addDays(day,1);
  const sample={serviceId:1,day,start:600,name:'João Teste',phone:'73000000000',payment:'pix'};
  // Fase 4: dez clientes simultâneos no mesmo barbeiro e horário produzem 1×201 e 9×409.
  const raceDay=weekday(addDays(day,1))===0?addDays(day,2):addDays(day,1);
  const race=await Promise.all(Array.from({length:10},(_,i)=>
    post('/api/book',{...sample,day:raceDay,name:'Cliente Corrida '+(i+1),phone:'731000000'+String(i).padStart(2,'0')})));
  assert.deepEqual(race.map(r=>r.status).sort((a,b)=>a-b),[201,...Array(9).fill(409)],'a corrida 10x precisa terminar com um único vencedor');
  const raceWinner=await race.find(r=>r.status===201).json();
  assert.match(raceWinner.code,/^BRB-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  const raceActive=await db.prepare("SELECT COUNT(*) AS n FROM bookings WHERE status='active' AND kind='booking' AND barber_id=1 AND day=?").bind(raceDay).first();
  assert.equal(raceActive.n,1,'apenas uma reserva ativa no D1 após a corrida 10x');
  const rs=await Promise.all([post('/api/book',sample),post('/api/book',{...sample,start:630})]);
  assert.deepEqual(rs.map(r=>r.status).sort((a,b)=>a-b),[201,409]);
  const winner=await rs.find(r=>r.status===201).json();
  const ad=await post('/api/admin/login',{key});
  assert.equal(ad.status,200);
  const c=ad.headers.get('set-cookie').split(';')[0];
  const state=await (await target.fetch(origin+'/api/admin/data?day='+day,{headers:{cookie:c}})).json();
  assert.equal(state.bookings.length,1);assert.equal(state.receivable,3500);assert.equal(state.received,0);
  const shifts=state.hours.map(h=>({weekday:h.weekday,opened:!!h.opened,start:'09:00',end:'18:00',breakStart:'',breakEnd:''}));
  shifts[weekday(day)].opened=false;
  const conflicting=await post('/api/admin/hours',{hours:shifts},c);
  assert.equal(conflicting.status,409,await conflicting.clone().text());
  assert.equal((await db.prepare('SELECT opened FROM hours WHERE weekday=?').bind(weekday(day)).first()).opened,1);
  const oldVersion=state.bookings[0].reminder_version;
  const moves=await Promise.all([780,840].map(start=>post('/api/admin/move',
    {id:winner.id,version:oldVersion,day,start},c)));
  assert.deepEqual(moves.map(r=>r.status).sort((a,b)=>a-b),[200,409]);
  const moved=await db.prepare('SELECT start_min,reminder_version FROM bookings WHERE id=?').bind(winner.id).first();
  assert.equal(moved.start_min,[780,840][moves.findIndex(r=>r.status===200)]);
  assert.equal(moved.reminder_version,oldVersion+1);
  assert.equal((await post('/api/admin/cancel',{id:winner.id},c)).status,200);
  const saved=await post('/api/admin/hours',{hours:shifts},c);
  assert.equal(saved.status,200,await saved.clone().text());
  assert.equal((await db.prepare('SELECT opened FROM hours WHERE weekday=?').bind(weekday(day)).first()).opened,0);
  shifts[weekday(day)].opened=true;
  assert.equal((await post('/api/admin/hours',{hours:shifts},c)).status,200);
  assert.equal((await post('/api/admin/reminders',{channel:'email'},c)).status,200);
  const rb=await post('/api/book',{...sample,reminder:{channel:'email',consent:true,email:'demo@example.test'}});
  assert.equal(rb.status,201);assert.equal((await rb.json()).reminder.state,'pending');
  let number=0;
  const send=async()=>{number++;return Response.json({ok:true})};
  const now=bookingTime(day,600)-3600_000;
  const rem=await Promise.all([processReminders({DB:db,...emailCfg},{now,send}),processReminders({DB:db,...emailCfg},{now,send})]);
  assert.equal(rem[0].sent+rem[1].sent,1);assert.equal(number,1);
  console.log('Worker + D1 no Miniflare: migrações, corrida 10x (1×201 e 9×409), disputa, painel, proteção de expediente, remarcação concorrente, liberação e lembrete único aprovados.');
}finally{await mf.dispose()}
