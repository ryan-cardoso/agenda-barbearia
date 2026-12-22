import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {localApp,demoKey,loadEnvFile,sqliteBinding} from '../local/server.mjs';
import {today,addDays,weekday} from '../src/time.mjs';
import {emailAddress,emailUrl} from '../src/reminders.mjs';

const nextDay=()=>{let d=addDays(today().day,1);if(weekday(d)===0)d=addDays(d,1);return d};
async function setup(t,config={}){
  const app=localApp({config}); const origin=await app.listen(); t.after(()=>app.close());
  const post=(p,v,headers={})=>fetch(origin+p,{method:'POST',headers:{origin,'content-type':'application/json',...headers},body:JSON.stringify(v)});
  const cookie=(await post('/api/admin/login',{key:demoKey})).headers.get('set-cookie').split(';')[0];
  const sample={serviceId:1,day:nextDay(),start:600,name:'Pessoa Teste',phone:'73999990000',payment:'pix'};
  return {app,origin,post,cookie,sample};
}
test('reserva recebe código forte BRB-XXXX-XXXX único e guardado no banco',async t=>{
  const x=await setup(t);
  const codes=[];
  for(const start of [600,660]){
    const r=await x.post('/api/book',{...x.sample,start});
    assert.equal(r.status,201);
    const body=await r.json();
    assert.match(body.code,/^BRB-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    codes.push(body.code);
    assert.equal(x.app.env.DB.sql.prepare('SELECT code FROM bookings WHERE id=?').get(body.id).code,body.code);
  }
  assert.notEqual(codes[0],codes[1]);
  const data=await (await fetch(x.origin+'/api/admin/data?day='+x.sample.day,{headers:{cookie:x.cookie}})).json();
  assert.deepEqual(data.bookings.map(b=>b.code),codes);
});
test('migração 0003 cria barbeiro padrão e agenda independente por barbeiro',async t=>{
  const x=await setup(t);
  const sql=x.app.env.DB.sql;
  assert.deepEqual({...sql.prepare('SELECT id,name,active FROM barbers WHERE id=1').get()},{id:1,name:'Barbeiro principal',active:1});
  assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM bookings').get().n,0);
  sql.exec("INSERT INTO barbers(id,name,active,created_at) VALUES (2,'Barbeiro 2',1,0)");
  const hours=sql.prepare('SELECT weekday,opened,start_min,end_min,break_start,break_end FROM hours WHERE barber_id=1').all();
  for(const h of hours)sql.prepare('INSERT INTO hours(barber_id,weekday,opened,start_min,end_min,break_start,break_end) VALUES (2,?,?,?,?,?,?)')
    .run(h.weekday,h.opened,h.start_min,h.end_min,h.break_start,h.break_end);
  const a=await x.post('/api/book',x.sample), b=await x.post('/api/book',{...x.sample,barberId:2});
  assert.deepEqual([a.status,b.status],[201,201]);
  const again=await x.post('/api/book',{...x.sample,barberId:2});
  assert.equal(again.status,409,'o mesmo barbeiro não pode ter dois cortes no mesmo horário');
  const slots=await (await fetch(x.origin+'/api/slots?service=1&from='+x.sample.day+'&barber=2')).json();
  assert.ok(!slots.days[0].slots.includes(600));
  assert.ok(slots.days[0].slots.includes(540),'o horário livre de outro barbeiro continua disponível');
});
test('novos status completed e no_show são aceitos e liberam o horário',async t=>{
  const x=await setup(t);
  const b=await (await x.post('/api/book',x.sample)).json();
  const r=await x.post('/api/admin/status',{id:b.id,status:'completed'},{cookie:x.cookie});
  assert.equal(r.status,200);
  assert.equal(x.app.env.DB.sql.prepare('SELECT status FROM bookings WHERE id=?').get(b.id).status,'completed');
  const free=await x.post('/api/book',{...x.sample,start:660});
  assert.equal(free.status,201);
  const done=await free.json();
  const noShow=await x.post('/api/admin/status',{id:done.id,status:'no_show'},{cookie:x.cookie});
  assert.equal(noShow.status,200);
  assert.equal((await x.post('/api/admin/status',{id:done.id,status:'invalid'},{cookie:x.cookie})).status,400);
});
test('migração 0003 preserva dados existentes ao atualizar um banco 0002',()=>{
  const dir=mkdtempSync(join(tmpdir(),'barbearia-'));
  const file=join(dir,'upgrade.sqlite');
  try{
    const old=new DatabaseSync(file);
    old.exec('PRAGMA foreign_keys=ON;');
    old.exec(readFileSync(new URL('../migrations/0001_initial.sql',import.meta.url),'utf8'));
    old.exec(readFileSync(new URL('../migrations/0002_reminders.sql',import.meta.url),'utf8'));
    old.prepare(`INSERT INTO bookings(id,day,start_min,end_min,kind,service_id,service_name,customer,phone,payment,cents,created_at)
      VALUES ('11111111-1111-1111-1111-111111111111','2030-01-02',600,660,'booking',1,'Corte adulto','Pessoa Teste','73999990000','pix',3500,0)`).run();
    old.close();
    const migrated=sqliteBinding(file);
    const row=migrated.sql.prepare('SELECT barber_id,code,status FROM bookings WHERE id=?').get('11111111-1111-1111-1111-111111111111');
    assert.equal(row.barber_id,1);assert.equal(row.status,'active');
    assert.match(row.code,/^BRB-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    assert.equal(migrated.sql.prepare('SELECT COUNT(*) AS n FROM services').get().n,2);
    assert.equal(migrated.sql.prepare('SELECT COUNT(*) AS n FROM hours WHERE barber_id=1').get().n,7);
    migrated.sql.close();
  }finally{rmSync(dir,{recursive:true,force:true})}
});
test('proxy HTTPS encaminhado é aceito na origem com TRUST_PROXY=true e usa cookie Secure',async t=>{
  const x=await setup(t,{TRUST_PROXY:'true'});
  const proxyHeaders={'x-forwarded-proto':'https','x-forwarded-host':'agenda.example.test',origin:'https://agenda.example.test'};
  const login=await fetch(x.origin+'/api/admin/login',{method:'POST',headers:{...proxyHeaders,'content-type':'application/json'},body:JSON.stringify({key:demoKey})});
  assert.equal(login.status,200);
  assert.match(login.headers.get('set-cookie'),/; Secure/);
  const book=await fetch(x.origin+'/api/book',{method:'POST',headers:{...proxyHeaders,'content-type':'application/json'},body:JSON.stringify({...x.sample,start:660})});
  assert.equal(book.status,201);
  const bad=await fetch(x.origin+'/api/book',{method:'POST',headers:{...proxyHeaders,origin:'https://estranho.example','content-type':'application/json'},body:JSON.stringify({...x.sample,start:720})});
  assert.equal(bad.status,403);
});
test('PUBLIC_ORIGIN configurado define a origem esperada',async t=>{
  const app=localApp({config:{PUBLIC_ORIGIN:'https://agenda.example.test'}}),origin=await app.listen();
  t.after(()=>app.close());
  const day=nextDay();
  const r=await fetch(origin+'/api/book',{method:'POST',headers:{origin:'https://agenda.example.test','content-type':'application/json'},
    body:JSON.stringify({serviceId:1,day,start:600,name:'Pessoa Teste',phone:'73999990000',payment:'pix'})});
  assert.equal(r.status,201);
});
test('loader .env interpreta aspas, comentários e não sobrescreve variáveis existentes',()=>{
  const dir=mkdtempSync(join(tmpdir(),'barbearia-env-'));
  try{
    const file=join(dir,'.env');
    writeFileSync(file,'# teste\nADMIN_KEY="chave-com-aspas-e-\\nquebra"\nREMINDER_EMAIL_URL=https://script.google.com/macros/s/FICTICIO/exec # comentário\nPORT=9000\n');
    const target={PORT:'8787'};
    const loaded=loadEnvFile(file,target);
    assert.equal(loaded.ADMIN_KEY,'chave-com-aspas-e-\nquebra');
    assert.equal(target.REMINDER_EMAIL_URL,'https://script.google.com/macros/s/FICTICIO/exec');
    assert.equal(target.PORT,'8787');
  }finally{rmSync(dir,{recursive:true,force:true})}
});
test('validação de e-mail recusa pontos, hífens e rótulos inválidos',()=>{
  for(const good of ['joao@example.test','A_B+c@sub.example.com','a@b.co'])assert.equal(emailAddress(good),good);
  for(const bad of ['a..b@example.com','.a@example.com','a.@example.com','a@-example.com','a@example-.com','a@example.1','a@example..com','a@example.com\r\n'])
    assert.equal(emailAddress(bad),null,bad);
  assert.equal(emailUrl(' https://script.google.com/macros/s/FICTICIO/exec '),'https://script.google.com/macros/s/FICTICIO/exec');
});
