import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const own=dirname(fileURLToPath(import.meta.url));
const source=resolve(process.argv[2]||resolve(own,'../../qa-agenda-classico'));
const output=resolve(process.argv[3]||resolve(own,'resultados.json'));
const at=f=>pathToFileURL(resolve(source,f));
const {default:worker}=await import(at('src/worker.mjs'));
const {sqliteBinding,demoKey}=await import(at('local/server.mjs'));
const T=await import(at('src/time.mjs'));
const R=await import(at('src/reminders.mjs'));

const names=['João','Ítalo','Mônica','Núbia','Ana Luísa','Marcos','Raquel','Célia','Vânia','Acácio'];
const dayMs=86400000, minMs=60000, origin='http://localhost';
const reminderCfg={
 REMINDER_EMAIL_URL:'https://script.google.com/macros/s/TESTE_FICTICIO/exec',
 REMINDER_EMAIL_SECRET:'somente-teste-sem-provedor-executado',
 REMINDER_WHATSAPP_ENABLED:'true',WHATSAPP_PHONE_NUMBER_ID:'000000000000',
 WHATSAPP_ACCESS_TOKEN:'somente-teste-sem-provedor-executado',
 WHATSAPP_TEMPLATE_NAME:'lembrete_local',WHATSAPP_API_VERSION:'v27.0'
};

const dayOf=(d,n)=>new Date(new Date(d+'T12:00:00Z').getTime()+dayMs*n).toISOString().slice(0,10);
const weekday=d=>new Date(d+'T12:00:00Z').getUTCDay();
const label=n=>[Math.trunc(n/60),n%60].map(x=>String(x).padStart(2,'0')).join(':');
const overlaps=(a,b,c,d)=>Math.max(a,c)<Math.min(b,d);
const rows=(n,f)=>Array.from({length:n},(_,k)=>f(k));
const spec=(i)=>{
  const start=456+i*2,end=start+420+(i%8)*15;
  const breakStart=start+143+(i%7)*3,breakEnd=breakStart+28+i%14;
  return {start,end,breakStart,breakEnd,minutes:(i%12+1)*15,cents:2500+i*57,
    week:1+i%22, customer:names[i%names.length]+' QA '+(i+1),
    phone:'7390000'+String(1000+i),payment:['pix','cash','card','pending'][i%4]};
};
const today=T.today().day;

function runInMemory(i, handler, {reminders=false}={}){
 const DB=sqliteBinding(), env={DB,ADMIN_KEY:demoKey,...(reminders?reminderCfg:{})};
 let cookie;
 const db=DB.sql;
 const api=async(path,data)=>{
   const headers=data===undefined?{}:{'content-type':'application/json',origin};
   if(cookie)headers.cookie=cookie;
   const response=await worker.fetch(new Request(origin+path,{method:data===undefined?'GET':'POST',headers,...(data===undefined?{}:{body:JSON.stringify(data)})}),env);
   const body=await response.json();
   return {status:response.status,body,cookie:response.headers.get('set-cookie')};
 };
 const auth=async()=>{
   const a=await api('/api/admin/login',{key:demoKey});assert.equal(a.status,200);cookie=a.cookie.split(';')[0];
 };
 const s=spec(i), day=dayOf(today,s.week);
 const cfgHours=async(s,closed)=>{
   const hours=rows(7,w=>({weekday:w,opened:w!==closed,start:label(s.start),end:label(s.end),
      breakStart:s.breakStart==null?'':label(s.breakStart),breakEnd:s.breakEnd==null?'':label(s.breakEnd)}));
   assert.equal((await api('/api/admin/hours',{hours})).status,200);
 };
 const service=async(v={})=>{
   const a=await api('/api/admin/service',{id:1,name:'Serviço QA '+(i+1),minutes:s.minutes,cents:s.cents,active:true,...v});
   assert.equal(a.status,200,JSON.stringify(a.body));
 };
 const booking=(v={})=>({serviceId:1,day,start:s.start,name:s.customer,phone:s.phone,payment:s.payment,...v});
 const slots=async(from=day,serviceId=1)=>{
   const a=await api('/api/slots?service='+serviceId+'&from='+from);assert.equal(a.status,200,JSON.stringify(a.body));return a.body.days;
 };
 const fixture={DB,db,env,api,auth,service,booking,slots,cfgHours,day,s};
 return (async()=>{try{return await handler(fixture)}finally{db.close()}})();
}
const aok=(a,status)=>assert.equal(a.status,status,JSON.stringify(a.body));
const beforeLunch={start:480,end:1200,breakStart:null,breakEnd:null};
const families=[];
const family=(id,title,layer,fn)=>families.push({id,title,layer,fn});

family('GRADE','Grade pública: expediente deslocado, tempo de serviço e pausa','Worker + SQLite',i=>runInMemory(i,async({auth,service,cfgHours,slots,day,s})=>{
 await auth();await service();await cfgHours(s);
 const result=await slots();
 assert.equal(result[0].day,day);
 for(const row of result){
  const expected=[];
  for(let n=s.start;n+s.minutes<=s.end;n+=15){
   const allowed=Array.from({length:s.minutes},(_,k)=>n+k).every(m=>m<s.breakStart||m>=s.breakEnd);
   if(allowed)expected.push(n);
  }
  assert.deepEqual(row.slots,expected);
 }
 return {day,start:s.start,end:s.end,minutes:s.minutes,pause:[s.breakStart,s.breakEnd],days:result.length};
}));
family('FECHA','Dia fechado some da grade; outros dias da semana continuam abertos','Worker + SQLite',i=>runInMemory(i,async({auth,service,cfgHours,slots,day,s,api,booking})=>{
 await auth();await service();await cfgHours({...s,breakStart:null,breakEnd:null},weekday(day));
 const r=await slots();
 assert.deepEqual(r[0].slots,[]);
 assert.ok(r[1].slots.includes(s.start));
 aok(await api('/api/book',booking()),409);
 return {day,closedWeekday:weekday(day),opens:s.start,minutes:s.minutes};
}));
family('PAUSA','Reserva que invade a pausa por um minuto não ocupa agenda','Worker + SQLite',i=>runInMemory(i,async({auth,service,cfgHours,api,slots,booking,s})=>{
 const pause=s.start+74;
 await auth();await service({minutes:15});await cfgHours({...s,breakStart:pause,breakEnd:pause+1+i%15});
 aok(await api('/api/book',booking({start:s.start+60})),409);
 aok(await api('/api/book',booking({start:s.start+45})),201);
 const array=(await slots())[0].slots;
 assert.ok(array.includes(s.start+30));assert.ok(!array.includes(s.start+45));assert.ok(!array.includes(s.start+60));
 return {pause,gap:i%15+1,start:s.start};
}));
family('PASSO','Cliente usa passos de 15 minutos; encaixe interno pode começar fora da grade','Worker + SQLite',i=>runInMemory(i,async({auth,service,cfgHours,api,slots,booking,s})=>{
 await auth();await service({minutes:15});await cfgHours({...s,breakStart:null,breakEnd:null});
 const start=s.start+(i%14)+1;
 aok(await api('/api/book',booking({start})),409);
 const manual=await api('/api/admin/create',booking({start,phone:''}));aok(manual,201);
 assert.equal(manual.body.start,start);assert.equal(manual.body.end,start+15);
 const [row]=await slots();
 assert.ok(!row.slots.includes(s.start));assert.ok(!row.slots.includes(s.start+15));assert.ok(row.slots.includes(s.start+30));
 return {manualStart:start,gridStart:s.start};
}));
family('CONCORRE','Dois horários com sobreposição parcial: só um confirma','Worker + SQLite',i=>runInMemory(i,async({auth,service,cfgHours,api,booking,db,s})=>{
 await auth();await service({minutes:45+i%6*15});await cfgHours({...s,breakStart:null,breakEnd:null});
 const left=s.start+15*(i%7), right=left+15+i%2*15;
 const a=await Promise.all([api('/api/book',booking({start:left})),api('/api/book',booking({start:right,name:'Outro cliente '+i,phone:'7391111'+String(1000+i)}))]);
 assert.deepEqual(a.map(v=>v.status).sort(),[201,409]);
 assert.equal(Number(db.prepare("SELECT COUNT(*) n FROM bookings WHERE status='active'").get().n),1);
 return {left,right,minutes:45+i%6*15};
}));
family('ENCOSTA','Reservas consecutivas podem encostar sem sobrepor','Worker + SQLite',i=>runInMemory(i,async({auth,service,cfgHours,api,booking,s})=>{
 await auth();await service();await cfgHours({...s,breakStart:null,breakEnd:null});
 const left=s.start+15*(i%5),right=left+s.minutes;
 const a=await api('/api/book',booking({start:left})),b=await api('/api/book',booking({start:right}));
 aok(a,201);aok(b,201);assert.equal(a.body.end,b.body.start);
 return {left,right,minutes:s.minutes};
}));
family('BLOQUEIA','Bloqueio manual indisponibiliza horário; cancelar libera novamente','Worker + SQLite',i=>runInMemory(i,async({auth,service,cfgHours,api,booking,slots,day,s})=>{
 await auth();await service({minutes:15});await cfgHours({...s,breakStart:null,breakEnd:null});
 const t=s.start+(i%9)*15;
 aok(await api('/api/admin/block',{day,start:t+4,end:t+8+i%5,name:'Bloqueio QA '+i}),200);
 aok(await api('/api/book',booking({start:t})),409);
 const info=await api('/api/admin/data?day='+day), id=info.body.bookings[0].id;
 aok(await api('/api/admin/cancel',{id}),200);
 assert.ok((await slots())[0].slots.includes(t));
 aok(await api('/api/book',booking({start:t})),201);
 return {day,start:t,block:[t+4,t+8+i%5]};
}));
family('REMARCA','Remarcar conserva preço, duração e libera o horário original','Worker + SQLite',i=>runInMemory(i,async({auth,service,cfgHours,api,booking,slots,day,s})=>{
 await auth();await service({minutes:30+i%4*15});await cfgHours({...s,breakStart:null,breakEnd:null});
 const a=await api('/api/book',booking());aok(a,201);
 const to=s.start+150+(i%4)*15;
 aok(await api('/api/admin/move',{id:a.body.id,day,start:to,version:0}),200);
 const x=(await api('/api/admin/data?day='+day)).body.bookings[0];
 assert.equal(x.start_min,to);assert.equal(x.end_min-to,a.body.end-a.body.start);assert.equal(x.cents,s.cents);
 assert.equal(x.reminder_version,1);
 const available=(await slots())[0].slots;
 assert.ok(available.includes(s.start));assert.ok(!available.includes(to));
 return {to,from:s.start,cents:s.cents};
}));
family('ORCAMENTO','Mudança de preço e duração preserva reservas antigas e rejeita orçamento desatualizado','Worker + SQLite',i=>runInMemory(i,async({auth,service,cfgHours,api,booking,day,s})=>{
 await auth();await service({minutes:15});await cfgHours({...s,breakStart:null,breakEnd:null});
 const a=await api('/api/book',booking({quoteCents:s.cents,quoteMinutes:15}));aok(a,201);
 await service({minutes:30,cents:s.cents+299});
 const next=booking({start:s.start+45,quoteCents:s.cents,quoteMinutes:15});
 aok(await api('/api/book',next),409);
 aok(await api('/api/book',{...next,quoteCents:s.cents+299,quoteMinutes:30}),201);
 const {bookings}= (await api('/api/admin/data?day='+day)).body;
 assert.deepEqual(bookings.map(b=>[b.cents,b.end_min-b.start_min]),[[s.cents,15],[s.cents+299,30]]);
 return {old:s.cents,new:s.cents+299,day};
}));
family('RECEBE','Receber e estornar no painel muda caixa sem mudar horário','Worker + SQLite',i=>runInMemory(i,async({auth,service,cfgHours,api,booking,slots,s,day})=>{
 await auth();await service({minutes:15});await cfgHours({...s,breakStart:null,breakEnd:null});
 const a=await api('/api/book',booking());aok(a,201);
 assert.equal(a.body.payment,s.payment);
 const info=async()=> (await api('/api/admin/data?day='+day)).body;
 let r=await info();assert.deepEqual([r.received,r.receivable],[0,s.cents]);
 aok(await api('/api/admin/received',{id:a.body.id,received:true}),200);
 r=await info();assert.deepEqual([r.received,r.receivable],[s.cents,0]);
 aok(await api('/api/admin/cancel',{id:a.body.id}),409);
 aok(await api('/api/admin/received',{id:a.body.id,received:false}),200);
 assert.ok(!(await slots())[0].slots.includes(s.start));
 aok(await api('/api/admin/cancel',{id:a.body.id}),200);
 r=await info();assert.deepEqual([r.received,r.receivable],[0,0]);
 assert.ok((await slots())[0].slots.includes(s.start));
 return {day,payment:s.payment,cents:s.cents};
}));
family('EXPEDIENTE','Alteração de jornada incompatível mantém a configuração e a reserva','Worker + SQLite',i=>runInMemory(i,async({auth,service,cfgHours,api,booking,day,s})=>{
 await auth();await service({minutes:15});await cfgHours({...s,breakStart:null,breakEnd:null});
 const a=await api('/api/book',booking());aok(a,201);
 const hours=rows(7,w=>({weekday:w,opened:true,start:label(s.start+(w===weekday(day)?1+i%7:0)),end:label(s.end),breakStart:'',breakEnd:''}));
 aok(await api('/api/admin/hours',{hours}),409);
 const body=(await api('/api/admin/data?day='+day)).body;
 assert.equal(body.hours[weekday(day)].start_min,s.start);assert.equal(body.bookings[0].id,a.body.id);
 return {day,weekday:weekday(day),original:s.start,proposed:s.start+1+i%7};
}));
family('DESATIVADO','Serviço desativado some da lista, mas seu horário reservado não reaparece','Worker + SQLite',i=>runInMemory(i,async({auth,service,cfgHours,api,booking,slots,s,day})=>{
 await auth();await service({minutes:90});await cfgHours({...s,breakStart:null,breakEnd:null});
 aok(await api('/api/book',booking()),201);await service({minutes:90,active:false});
 const p=await api('/api/public');assert.deepEqual(p.body.services.map(v=>v.id),[2]);
 aok(await api('/api/slots?service=1&from='+day),404);
 aok(await api('/api/book',booking({start:s.start+120})),409);
 assert.ok(!(await slots(day,2))[0].slots.includes(s.start));
 assert.ok((await slots(day,2))[0].slots.includes(s.start+90));
 return {day,start:s.start,otherService:2};
}));
family('LIMITE','Janela móvel: último dia da grade aceita reservas; dia seguinte recusa','Worker + SQLite',i=>runInMemory(i,async({auth,service,cfgHours,api,booking,slots,s})=>{
 await auth();await service();await cfgHours({...s,breakStart:null,breakEnd:null});
 const last=dayOf(today,28), from=dayOf(last,-(i%6));
 const window=(await slots(from)).map(r=>r.day);
 assert.equal(window.length,i%6+1);assert.equal(window.at(-1),last);
 aok(await api('/api/book',booking({day:last,start:s.start})),201);
 aok(await api('/api/book',booking({day:dayOf(last,1),start:s.start})),400);
 return {from,last,length:window.length,minutes:s.minutes};
}));
family('EMAIL_ESCOLHA','Opt-in, e-mail normalizado e estado na fronteira de uma hora','Módulo de lembretes',async i=>{
 const month=1+i%12,day='2028-'+String(month).padStart(2,'0')+'-'+String(1+Math.floor(i/12)).padStart(2,'0');
 const start=67+i*19, due=Date.parse(day+'T03:00:00Z')+(start-60)*minMs;
 const b={channel:'email',consent:true,email:'  qa'+i+'@example.test '};
 for(const shift of [-1,0,1]){
  const r=R.chooseReminder(b,'email',reminderCfg,'',day,start,due+shift);
  assert.equal(r.email,'qa'+i+'@example.test');
  assert.deepEqual([r.state,r.due,r.consent],shift>0?['skipped',null,due+shift]:['pending',due,due+shift]);
 }
 assert.throws(()=>R.chooseReminder({...b,consent:false},'email',reminderCfg,'',day,start,due),/Confirme/);
 return {day,start,due};
});
family('WHATSAPP_TEMPLATE','Template simulado mantém nome, ordem, canal, locale e hora','Módulo de lembretes + provedor simulado',async i=>{
 const s=spec(i), day='2028-03-'+String(1+i%28).padStart(2,'0');
 const booking={id:'dummy-'+i,day,start_min:s.start,customer:s.customer,service_name:'Corte QA '+i,shop_name:'Barbearia fictícia',phone:i%2?'55'+s.phone:s.phone,reminder_channel:'whatsapp',reminder_version:1};
 let seen=0;
 await R.sendReminder(reminderCfg,booking,async (url,req)=>{
  seen++;const b=JSON.parse(req.body);assert.equal(new URL(url).hostname,'graph.facebook.com');
  assert.equal(b.to,'55'+s.phone);assert.equal(req.method,'POST');
  assert.equal(b.template.language.code,'pt_BR');
  assert.deepEqual(b.template.components[0].parameters.map(x=>x.text),[booking.customer,booking.service_name,booking.shop_name,day.split('-').reverse().join('/'),label(s.start)]);
  return Response.json({messages:[{id:'simulado-'+i}]});
 },Date.parse(day+'T03:00:00Z'));
 assert.equal(seen,1);
 return {day,minute:s.start,hasCountryPrefix:!!(i%2)};
});
family('EMAIL_TEMPLATE','Conteúdo do e-mail confere com nome, data e endereço; falha de provedor não vira sucesso','Módulo de lembretes + provedor simulado',async i=>{
 const s=spec(i), day='2028-08-'+String(1+i%31).padStart(2,'0');
 const b={id:'dummy-'+i,reminder_version:2+i%13,day,start_min:s.start,customer:s.customer,
  service_name:'Corte QA '+i,shop_name:'Barbearia fictícia '+i,reminder_email:'qa'+i+'@example.test',reminder_channel:'email'};
 const provider=ok=>async(url,req)=>{
  const env=JSON.parse(req.body), msg=JSON.parse(env.data);
  assert.equal(new URL(url).hostname,'script.google.com');
  assert.equal(msg.to,b.reminder_email);assert.equal(msg.id,b.id+'-'+b.reminder_version);
  assert.ok(msg.text.includes(b.customer)&&msg.text.includes(label(s.start))&&msg.text.includes(day.split('-').reverse().join('/')));
  return Response.json({ok});
 };
 await R.sendReminder(reminderCfg,b,provider(true),Date.parse(day+'T12:00:00Z'));
 await assert.rejects(()=>R.sendReminder(reminderCfg,b,provider(false),Date.parse(day+'T12:00:00Z')),/provider/);
 return {day,minute:s.start,version:b.reminder_version};
});
family('AGENDA_SEM_CONTATO','Reserva, encaixe e status de lembrete funcionam sem provedor','Worker + SQLite',i=>runInMemory(i,async({auth,service,cfgHours,api,booking,s})=>{
 await auth();await service({minutes:15});await cfgHours({...s,breakStart:null,breakEnd:null});
 const publicSetup=await api('/api/public');assert.equal(publicSetup.body.shop.reminder_channel,'none');
 const a=await api('/api/book',booking());aok(a,201);assert.deepEqual(a.body.reminder,{channel:'none',state:'none'});
 const b=await api('/api/admin/create',booking({start:s.start+30,phone:''}));aok(b,201);assert.deepEqual(b.body.reminder,{channel:'none',state:'none'});
 return {publicStart:s.start,internalStart:s.start+30,price:s.cents};
}));
family('LEMBRETE_MOVE','Remarcar reserva com opt-in recalcula horário e mantém estado pendente','Worker + SQLite, sem envio',i=>runInMemory(i,async({auth,service,cfgHours,api,booking,day,s,db})=>{
 await auth();await service({minutes:15});await cfgHours({...s,breakStart:null,breakEnd:null});
 aok(await api('/api/admin/reminders',{channel:'email'}),200);
 const a=await api('/api/book',booking({reminder:{channel:'email',consent:true,email:'qa'+i+'@example.test'}}));
 aok(a,201);assert.deepEqual(a.body.reminder,{channel:'email',state:'pending'});
 const next=dayOf(day,1);const start=s.start+15+i%12*15;
 aok(await api('/api/admin/move',{id:a.body.id,day:next,start,version:0}),200);
 const x=db.prepare('SELECT reminder_email,reminder_state,reminder_at,reminder_version FROM bookings WHERE id=?').get(a.body.id);
 assert.deepEqual([x.reminder_email,x.reminder_state,x.reminder_at,x.reminder_version],
 ['qa'+i+'@example.test','pending',Date.parse(next+'T03:00:00Z')+(start-60)*minMs,1]);
 return {day,next,start};
},{reminders:true}));
family('FUSO','Relógio da Bahia, mês bissexto e virada após 03Z','Módulo de calendário',async i=>{
 const base=Date.UTC(2028,1,15+i,3,0);
 const offset=[-2,-1,0,1,2][i%5];
 const at=new Date(base+offset*minMs);
 const fictive=new Date(at.getTime()-180*minMs);
 const expected={day:fictive.toISOString().slice(0,10),min:fictive.getUTCHours()*60+fictive.getUTCMinutes()};
 assert.deepEqual(T.today(at),expected);
 assert.equal(T.validDay(expected.day),true);
 assert.equal(T.addDays(expected.day,i%29),dayOf(expected.day,i%29));
 assert.equal(T.weekday(expected.day),weekday(expected.day));
 return {utc:at.toISOString(),local:expected,delta:i%29};
});
family('INTERVALOS','Oráculo independente examina minutos permitidos e pontos de contato','Módulo de agenda',async i=>{
 const s=spec(i);const h={opened:i%11?1:0,start_min:s.start,end_min:s.end,break_start:s.breakStart,break_end:s.breakEnd};
 const probes=[s.start-1,s.start,s.start+1,s.breakStart-s.minutes,s.breakStart-1,s.breakEnd,s.end-s.minutes,s.end-s.minutes+1];
 for(const p of probes){
  const end=p+s.minutes;
  const allowed=Array.from({length:s.minutes},(_,j)=>p+j).every(m=>m>=s.start&&m<s.end&&!(m>=s.breakStart&&m<s.breakEnd));
  assert.equal(T.fits(h,p,end),!!h.opened&&allowed);
  assert.equal(T.overlaps(p,end,s.breakStart,s.breakEnd),overlaps(p,end,s.breakStart,s.breakEnd));
 }
 return {open:!!h.opened,minutes:s.minutes,work:[s.start,s.end],pause:[s.breakStart,s.breakEnd],probes};
});

assert.equal(families.length,20);
const start=performance.now();
const outcomes=[];
for(const f of families)for(let i=0;i<50;i++){
 const key=f.id+'-'+String(i+1).padStart(2,'0');
 try{
  const vector=await f.fn(i);
  outcomes.push({id:key,familia:f.title,camada:f.layer,status:'passou',vetor:vector});
 }catch(e){
  outcomes.push({id:key,familia:f.title,camada:f.layer,status:'falhou',erro:String(e.message??e),indice:i});
 }
}
const files=['src/worker.mjs','src/time.mjs','src/reminders.mjs','local/server.mjs','migrations/0001_initial.sql','migrations/0002_reminders.sql'];
const hashes=Object.fromEntries(files.map(p=>[p,createHash('sha256').update(readFileSync(at(p))).digest('hex')]));
const report={projeto:'Agenda de Barbearia',ambiente:{node:process.version,tz:'America/Bahia',data_base:today,dados:'fictícios; SQLite em memória; nenhum serviço externo foi acionado'},fonte_sha256:hashes,quantidade:outcomes.length,passaram:outcomes.filter(x=>x.status==='passou').length,falharam:outcomes.filter(x=>x.status==='falhou').length,baterias:outcomes};
mkdirSync(dirname(output),{recursive:true});writeFileSync(output,JSON.stringify(report,null,2)+'\n');
console.log(`baterias=${report.quantidade} passaram=${report.passaram} falharam=${report.falharam} tempo_ms=${Math.round(performance.now()-start)}`);
for(const o of outcomes.filter(x=>x.status==='falhou').slice(0,20))console.log(o.id,o.erro);
assert.equal(outcomes.length,1000);assert.equal(new Set(outcomes.map(x=>x.id)).size,1000);
if(report.falharam)process.exitCode=1;
