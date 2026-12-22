// Fase 4: corrida de concorrência 10x via HTTP local, idempotência da cadeia de
// migrações e bateria consolidada de segurança (XSS, CSV, privacidade, auth e
// transições). O equivalente no runtime Cloudflare/D1 está em cloudflare-check.mjs.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {localApp,demoKey,sqliteBinding} from '../local/server.mjs';
import {today,addDays,weekday} from '../src/time.mjs';

const nextOpen=offset=>{let d=addDays(today().day,offset);while(weekday(d)===0)d=addDays(d,1);return d};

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

test('10 requisições simultâneas no mesmo barbeiro e horário: exatamente 1×201, 9×409 e 1 reserva ativa',async t=>{
  const x=await setup(t);
  const day=nextOpen(2);
  const sample=x.sample({day,start:600,barberId:1});
  const responses=await Promise.all(Array.from({length:10},(_,i)=>
    x.post('/api/book',{...sample,name:'Cliente Corrida '+(i+1),phone:'55739999900'+String(i).padStart(2,'0')})));
  const statuses=responses.map(r=>r.status);
  assert.equal(statuses.filter(s=>s===201).length,1,'exatamente um pedido pode vencer a corrida');
  assert.equal(statuses.filter(s=>s===409).length,9,'os nove restantes devem receber conflito');
  for(const r of responses.filter(r=>r.status===409)){
    const body=await r.json();
    assert.equal(body.code,'slot_conflict','todo conflito precisa vir com o código slot_conflict');
  }
  const winner=await responses.find(r=>r.status===201).json();
  assert.match(winner.code,/^BRB-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  assert.equal(winner.start,600);
  const sql=x.app.env.DB.sql;
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM bookings WHERE status='active' AND kind='booking' AND barber_id=1 AND day=?").get(day).n,1,
    'apenas uma reserva ativa no banco após a corrida');
  assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM bookings WHERE day=?').get(day).n,1,
    'as nove tentativas perdidas não podem gravar nada');
  const slots=await (await x.get('/api/slots?serviceId=1&barberId=1&from='+day)).json();
  assert.ok(!slots.days[0].slots.includes(600),'o horário vencedor sai da grade pública');
  assert.ok(slots.days[0].slots.includes(540),'o horário vizinho continua livre');
});

test('cadeia de migrações 0001→0002→0003→0004 é idempotente e preserva dados antigos',()=>{
  const dir=mkdtempSync(join(tmpdir(),'barbearia-fase4-'));
  const file=join(dir,'legado.sqlite');
  const day=addDays(today().day,3);
  try{
    // Instalação antiga: schema 0001 + 0002 com reservas, bloqueio implícito e rate limit.
    const legacy=new DatabaseSync(file);
    legacy.exec('PRAGMA foreign_keys=ON;');
    for(const m of ['0001_initial.sql','0002_reminders.sql'])
      legacy.exec(readFileSync(new URL('../migrations/'+m,import.meta.url),'utf8'));
    legacy.prepare(`INSERT INTO bookings(id,day,start_min,end_min,kind,service_id,service_name,customer,phone,payment,cents,created_at,
      reminder_channel,reminder_email,reminder_at,reminder_state,reminder_version,reminder_consent_at)
      VALUES ('11111111-1111-1111-1111-111111111111',?,600,660,'booking',1,'Corte adulto','Cliente Legado','73999990000','pix',3500,0,
      'email','legado@example.test',1234567890000,'pending',0,1234567800000)`).run(day);
    legacy.prepare(`INSERT INTO bookings(id,day,start_min,end_min,kind,service_id,service_name,customer,phone,payment,cents,created_at,status)
      VALUES ('22222222-2222-4222-8222-222222222222',?,720,780,'booking',2,'Corte + barba','Cliente Antigo','73988887777','cash',5500,0,'cancelled')`)
      .run(addDays(day,1));
    legacy.exec("INSERT INTO rate_limits(key,hits,expires_at) VALUES ('chave-legada',3,253402300799999)");
    legacy.close();

    // Abrir o banco antigo aplica 0003 + 0004 sem tocar nos dados existentes.
    const migrated=sqliteBinding(file);
    const first=migrated.sql.prepare('SELECT * FROM bookings WHERE id=?').get('11111111-1111-1111-1111-111111111111');
    assert.equal(first.barber_id,1,'reserva antiga precisa pertencer ao barbeiro padrão');
    assert.equal(first.status,'active');
    assert.match(first.code,/^BRB-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/,'código forte é gerado na migração');
    assert.equal(first.customer,'Cliente Legado');
    assert.equal(first.phone,'73999990000');
    assert.equal(first.cents,3500);
    assert.equal(first.reminder_channel,'email');
    assert.equal(first.reminder_state,'pending');
    assert.equal(first.reminder_email,'legado@example.test');
    assert.equal(first.reminder_version,0);
    const second=migrated.sql.prepare('SELECT * FROM bookings WHERE id=?').get('22222222-2222-4222-8222-222222222222');
    assert.equal(second.status,'cancelled','reserva cancelada antiga preserva o status');
    assert.notEqual(second.code,first.code);
    assert.equal(migrated.sql.prepare("SELECT hits FROM rate_limits WHERE key='chave-legada'").get().hits,3,
      'dados administrativos antigos são preservados');
    assert.equal(migrated.sql.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='audit_log'").get().name,'audit_log',
      'auditoria da 0004 é criada');
    assert.equal(migrated.sql.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name='booking_no_overlap_insert'").get().name,
      'booking_no_overlap_insert','gatilho por barbeiro da 0003 é recriado');
    assert.deepEqual({...migrated.sql.prepare('SELECT id,name,active FROM barbers WHERE id=1').get()},
      {id:1,name:'Barbeiro principal',active:1});
    assert.equal(migrated.sql.prepare('SELECT COUNT(*) AS n FROM hours WHERE barber_id=1').get().n,7);
    assert.equal(migrated.sql.prepare('SELECT COUNT(*) AS n FROM services').get().n,2);
    const code=first.code;
    migrated.sql.close();

    // Reabrir o banco já migrado não reaplica nada: conteúdos e códigos ficam intactos.
    const again=sqliteBinding(file);
    assert.equal(again.sql.prepare('SELECT code FROM bookings WHERE id=?').get('11111111-1111-1111-1111-111111111111').code,code,
      'a reabertura não pode regenerar códigos de reserva');
    assert.equal(again.sql.prepare('SELECT COUNT(*) AS n FROM bookings').get().n,2);
    assert.equal(again.sql.prepare('SELECT COUNT(*) AS n FROM audit_log').get().n,0);
    again.sql.close();

    // Banco novo aplica a cadeia inteira de uma só vez.
    const fresh=sqliteBinding();
    assert.equal(fresh.sql.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name IN ('shop','services','hours','bookings','rate_limits','barbers','audit_log')").get().n,7);
    fresh.sql.close();
  }finally{rmSync(dir,{recursive:true,force:true})}
});

const XSS_SERVICE='<svg/onload=alert(1)>';

test('XSS em nome de cliente, serviço e motivo de bloqueio é sempre tratado como texto',async t=>{
  const x=await setup(t);
  const c=await x.cookie();
  const day=nextOpen(2);
  const service=await x.admin('service',{id:null,name:XSS_SERVICE,minutes:30,cents:2500,active:true},c);
  assert.equal(service.status,200);
  const booked=await x.post('/api/book',{serviceId:1,day,start:600,name:'<img src=x onerror=alert(1)>',phone:'73999990000',payment:'pix'});
  assert.equal(booked.status,201,await booked.clone().text());
  const block=await x.admin('block',{day,start:660,end:720,name:'<script>alert(2)</script>',barberId:1},c);
  assert.equal(block.status,200);

  // O servidor devolve os payloads como texto puro em JSON; nunca como HTML.
  const data=await (await x.get('/api/admin/data?day='+day,{cookie:c})).json();
  assert.equal(data.bookings.find(b=>b.kind==='booking').customer,'<img src=x onerror=alert(1)>');
  assert.equal(data.bookings.find(b=>b.kind==='block').service_name,'<script>alert(2)</script>');
  const pub=await (await x.get('/api/public')).json();
  assert.ok(pub.services.some(s=>s.name===XSS_SERVICE));
  for(const path of ['/','/painel','/minha-reserva']){
    const html=await (await x.get(path)).text();
    assert.doesNotMatch(html,/onerror|onload=alert|<svg\/onload|<img src=x/,'as páginas estáticas não podem ecoar payloads');
  }

  // Estáticos: nenhum arquivo de interface usa APIs de injeção de HTML.
  for(const file of ['booking.mjs','admin.mjs','minha-reserva.mjs','shared.mjs','index.html','painel.html','minha-reserva.html']){
    const text=readFileSync(new URL('../public/'+file,import.meta.url),'utf8');
    assert.doesNotMatch(text,/\b(innerHTML|outerHTML|insertAdjacentHTML|document\.write)\b/,file);
    assert.doesNotMatch(text,/\beval\s*\(|new\s+Function\b/,file);
  }

  // Dinâmico: renderiza a página do cliente com DOM vigiado; qualquer escrita em
  // innerHTML/outerHTML aborta o teste.
  const originals={document:globalThis.document};
  const ids=new Map();
  const guard=target=>new Proxy(target,{set(obj,prop,value){
    if(prop==='innerHTML'||prop==='outerHTML'||prop==='insertAdjacentHTML')
      throw new Error('Injeção de HTML detectada: '+String(prop));
    obj[prop]=value;return true;
  }});
  const create=()=>guard({
    events:{},children:[],dataset:{},hidden:true,textContent:'',className:'',value:'',checked:false,
    classList:{toggle(){}},attrs:{},
    addEventListener(name,fn){this.events[name]=fn},
    setAttribute(k,v){(this.attrs??={})[k]=String(v)},
    getAttribute(k){return this.attrs?.[k]??null},
    scrollIntoView(){},focus(){},select(){},remove(){},
    append(...items){this.children.push(...items)},
    replaceChildren(...items){this.children=items},
    querySelectorAll(){return this.children.filter(x=>x.events?.click||x.events?.submit)}
  });
  const el=id=>{if(!ids.has(id))ids.set(id,create());return ids.get(id)};
  globalThis.document={getElementById:el,createElement:create,title:''};
  t.after(()=>Object.assign(globalThis,originals));
  t.mock.method(globalThis,'fetch',async (url)=>{
    if(url==='/api/public')return Response.json({today:data.today,
      shop:{name:'Barbearia Teste',address:'Rua Teste',reminder_channel:'none'},
      services:pub.services,barbers:pub.barbers});
    if(String(url).startsWith('/api/slots'))return Response.json({max:'2026-12-31',days:[{day,slots:[540,600,660]}]});
    assert.fail('requisição inesperada: '+url);
  });
  await import('../public/booking.mjs?fase4xss='+encodeURIComponent(t.name));
  el('services').children[2].events.click();
  await new Promise(r=>setTimeout(r,20));
  el('slots').children[0].events.click();
  await new Promise(r=>setTimeout(r,5));
  assert.equal(el('sum-service').textContent,XSS_SERVICE,'o resumo mostra o payload como texto');
  assert.ok(el('chosen').textContent.includes(XSS_SERVICE),'a escolha mostra o payload como texto');
  assert.equal(el('services').children[2].children[0].children[0].textContent,XSS_SERVICE,
    'o botão do serviço exibe o payload como texto');
});

function splitCsvLine(line){
  const cells=[];let cell='',quoted=false;
  for(let i=0;i<line.length;i++){
    const ch=line[i];
    if(quoted){
      if(ch==='"'){
        if(line[i+1]==='"'){cell+='"';i++}
        else quoted=false;
      }else cell+=ch;
    }else if(ch==='"')quoted=true;
    else if(ch===';'){cells.push(cell);cell=''}
    else cell+=ch;
  }
  cells.push(cell);
  return cells;
}

test('CSV neutraliza injeção de fórmula em todos os campos exportados',async t=>{
  const x=await setup(t);
  const c=await x.cookie();
  const day=nextOpen(2);
  const formulaService='=HYPERLINK("http://exemplo.test","clique")';
  assert.equal((await x.admin('service',{id:null,name:formulaService,minutes:30,cents:2500,active:true},c)).status,200);
  const serviceId=x.app.env.DB.sql.prepare('SELECT id FROM services WHERE name=?').get(formulaService).id;
  const payloads=['=1+1','+CMD|/C calc','@SUM(A1:A9)','-2+3','\t=2+2','\r@danger'];
  const starts=[540,600,660,780,840,900];
  for(const [i,name] of payloads.entries()){
    const r=await x.post('/api/book',{serviceId,day,start:starts[i],name,phone:'55739999901'+String(i).padStart(2,'0'),payment:'pix'});
    assert.equal(r.status,201,await r.clone().text());
  }
  assert.equal((await x.admin('block',{day,start:960,end:1020,name:'+1+1',preset:'block',barberId:1},c)).status,200);

  const res=await x.get('/api/admin/export.csv?day='+day,{cookie:c});
  assert.equal(res.status,200);
  const bytes=new Uint8Array(await res.arrayBuffer());
  assert.deepEqual([...bytes.slice(0,3)],[0xEF,0xBB,0xBF],'CSV precisa começar com BOM');
  const text=new TextDecoder('utf-8',{ignoreBOM:true}).decode(bytes);
  assert.ok(text.startsWith('\uFEFF'));
  // Nenhum campo pode começar com caractere de fórmula sem a aspa de proteção.
  for(const line of text.slice(1).split('\r\n').filter(Boolean)){
    for(const cell of splitCsvLine(line)){
      if(cell==='')continue;
      assert.doesNotMatch(cell,/^[=+\-@\t\r]/,'campo perigoso sem proteção: '+JSON.stringify(cell));
    }
  }
  assert.ok(text.includes("'=1+1"));
  assert.ok(text.includes("'+CMD|/C calc"));
  assert.ok(text.includes("'@SUM(A1:A9)"));
  assert.ok(text.includes("'-2+3"));
  assert.ok(text.includes("'=HYPERLINK"),'o nome do serviço também é neutralizado');
  assert.ok(text.includes("'+1+1"));
});

test('privacidade: /api/slots e /api/booking/lookup nunca vazam PII de terceiros',async t=>{
  const x=await setup(t);
  const day=nextOpen(2);
  const a=await x.book({day,start:600,name:'Maria Sigilosa',phone:'73988887777'});
  const b=await x.book({day,start:660,name:'João Oculto',phone:'73977776666'});

  const slotsText=await (await x.get('/api/slots?serviceId=1&barberId=1&from='+day)).text();
  for(const secret of ['Maria','Sigilosa','73988887777','João','Oculto','73977776666'])
    assert.ok(!slotsText.includes(secret),'a grade pública não pode conter: '+secret);
  const slots=JSON.parse(slotsText);
  assert.deepEqual(Object.keys(slots).sort(),['barberId','days','from','max']);
  assert.ok(slots.days.every(d=>Object.keys(d).sort().join()==='day,slots'),'a grade expõe apenas dia e horários');
  assert.ok(!slots.days[0].slots.includes(600),'o horário da Maria sumiu da grade, como esperado');
  assert.ok(!slots.days[0].slots.includes(660),'o horário do João também sumiu da grade');
  assert.ok(slots.days[0].slots.includes(780),'horário livre continua listável');

  const pubText=await (await x.get('/api/public')).text();
  assert.doesNotMatch(pubText,/Sigilosa|Oculto|73988887777|73977776666/);

  const ok=await x.post('/api/booking/lookup',{code:a.code,phone:'73988887777'});
  assert.equal(ok.status,200);
  const booking=(await ok.json()).booking;
  assert.deepEqual(Object.keys(booking).sort(),['barber','cents','code','day','end','name','service','start','status'],
    'o lookup devolve somente os campos mínimos da própria reserva');
  assert.equal(booking.name,'Maria','lookup mostra apenas o primeiro nome');
  assert.ok(!JSON.stringify(booking).includes('Sigilosa'));

  // Código de terceiro com telefone da Maria (e vice-versa) cai na resposta genérica.
  const wrong=await x.post('/api/booking/lookup',{code:b.code,phone:'73988887777'});
  const missing=await x.post('/api/booking/lookup',{code:'BRB-AAAA-AAAA',phone:'73988887777'});
  assert.equal(wrong.status,404);
  assert.equal(missing.status,404);
  assert.deepEqual(await wrong.json(),await missing.json(),'erros de lookup são indistinguíveis (anti-enumeração)');

  const bOk=await x.post('/api/booking/lookup',{code:b.code,phone:'73977776666'});
  assert.equal(bOk.status,200);
  const bText=await bOk.text();
  assert.ok(!bText.includes(a.code),'o lookup da reserva B não revela a reserva A');
  assert.ok(!bText.includes('Maria'));
});

test('auth fail-closed: toda a área administrativa devolve 401 sem sessão válida',async t=>{
  const x=await setup(t);
  const routes=[
    ['GET','/api/admin/data'],['GET','/api/admin/data?view=week'],['GET','/api/admin/summary'],['GET','/api/admin/export.csv'],
    ['GET','/api/admin/csv'],['POST','/api/admin/create'],['POST','/api/admin/cancel'],['POST','/api/admin/logout'],
    ['POST','/api/admin/anonymize'],['POST','/api/admin/barber'],['POST','/api/admin/hours']
  ];
  for(const [method,path] of routes){
    const r=method==='GET'?await x.get(path):await x.post(path,{});
    assert.equal(r.status,401,method+' '+path);
  }
  const exp=String(Math.floor(Date.now()/1000)+43200);
  const nonce='11111111-1111-4111-8111-111111111111';
  for(const cookie of ['barber_session=invalido','barber_session='+exp+'.'+nonce+'.'+'0'.repeat(64),
    'barber_session=0.0.0.0','barber_session=99999999999.'+nonce+'.'+'f'.repeat(64)]){
    assert.equal((await x.get('/api/admin/data',{headers:{cookie}})).status,401,'sessão inválida: '+cookie.slice(0,44));
  }
  // Sessão expirada mesmo com assinatura HMAC válida ainda cai no 401.
  const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(demoKey),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const sign=async s=>[...new Uint8Array(await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(s)))].map(v=>v.toString(16).padStart(2,'0')).join('');
  const pastExp=String(Math.floor(Date.now()/1000)-10);
  const expired=pastExp+'.'+nonce+'.'+await sign('session:'+pastExp+'.'+nonce);
  assert.equal((await x.get('/api/admin/data',{headers:{cookie:'barber_session='+expired}})).status,401,
    'sessão expirada com assinatura válida ainda é recusada');
  assert.equal((await x.post('/api/admin/login',{key:'chave-errada-de-teste'})).status,401);
  assert.deepEqual(await (await x.get('/api/admin/session')).json(),{signedIn:false},
    'a única rota pública de sessão apenas informa que ninguém entrou');
});

test('transições inválidas devolvem 409 em todos os caminhos administrativos e públicos',async t=>{
  const x=await setup(t);
  const c=await x.cookie();
  const day=nextOpen(2);
  const row=id=>x.app.env.DB.sql.prepare('SELECT * FROM bookings WHERE id=?').get(id);

  const done=await x.book({day,start:540,name:'Concluída'});
  assert.equal((await x.admin('complete',{id:done.id},c)).status,200);
  for(const [path,body] of [['complete',{id:done.id}],['no-show',{id:done.id}],['status',{id:done.id,status:'no_show'}],
    ['status',{id:done.id,status:'completed'}],['cancel',{id:done.id}],['received',{id:done.id,received:true}],
    ['move',{id:done.id,day,start:900}],['whatsapp',{id:done.id}]])
    assert.equal((await x.admin(path,body,c)).status,409,path+' não pode alterar reserva concluída');

  const cancelled=await x.book({day,start:600,name:'Cancelada'});
  assert.equal((await x.admin('cancel',{id:cancelled.id},c)).status,200);
  for(const [path,body] of [['complete',{id:cancelled.id}],['no-show',{id:cancelled.id}],['status',{id:cancelled.id,status:'completed'}],
    ['cancel',{id:cancelled.id}],['received',{id:cancelled.id,received:true}],['move',{id:cancelled.id,day,start:960}]])
    assert.equal((await x.admin(path,body,c)).status,409,path+' não pode alterar reserva cancelada');

  const absent=await x.book({day,start:660,name:'Ausente'});
  assert.equal((await x.admin('no-show',{id:absent.id},c)).status,200);
  assert.equal((await x.admin('complete',{id:absent.id},c)).status,409,'no_show também é terminal');

  const block=await x.admin('block',{day,start:780,end:840,preset:'lunch',barberId:1},c);
  assert.equal(block.status,200);
  const blockId=x.app.env.DB.sql.prepare("SELECT id FROM bookings WHERE kind='block' AND day=? AND start_min=780").get(day).id;
  assert.equal((await x.admin('complete',{id:blockId},c)).status,409,'bloqueio não tem status de reserva');
  assert.equal((await x.admin('received',{id:blockId,received:true},c)).status,409);
  assert.equal((await x.admin('move',{id:blockId,day,start:900},c)).status,409);
  assert.equal((await x.admin('whatsapp',{id:blockId},c)).status,409);

  const pub=await x.book({day,start:900,name:'Pública'});
  const first=await x.post('/api/booking/cancel',{code:pub.code,phone:'5573999990000'});
  assert.equal(first.status,200);
  const second=await x.post('/api/booking/cancel',{code:pub.code,phone:'5573999990000'});
  assert.equal(second.status,409,'cancelar duas vezes é conflito');
  assert.equal((await second.json()).code,'not_active');
  assert.equal(row(pub.id).status,'cancelled');
  assert.equal(row(pub.id).reminder_state,'none');
});