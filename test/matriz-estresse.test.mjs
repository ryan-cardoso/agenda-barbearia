// Matrizes determinísticas: os oráculos não chamam as funções de produção.
import {after,before,describe,test} from 'node:test';
import assert from 'node:assert/strict';
import {localApp,sqliteBinding} from '../local/server.mjs';
import {addDays,clock,fits,minute,overlaps,today,upcoming,validDay,weekday} from '../src/time.mjs';
import {bookingTime,chooseReminder,processReminders,reminderAt} from '../src/reminders.mjs';

const DAY=864e5, MIN=60e3, HOUR=60*MIN, GRACE=12*MIN;
const CFG={
  REMINDER_EMAIL_URL:'https://script.google.com/macros/s/FICTICIO/exec',
  REMINDER_EMAIL_SECRET:'credencial-ficticia-so-para-testes',
  REMINDER_WHATSAPP_ENABLED:'true',WHATSAPP_PHONE_NUMBER_ID:'123456789',
  WHATSAPP_ACCESS_TOKEN:'credencial-ficticia-sem-provedor',
  WHATSAPP_TEMPLATE_NAME:'lembrete_de_teste',WHATSAPP_API_VERSION:'v27.0'
};
const MAIL={channel:'email',consent:true,email:'reserva-sintetica@example.test'};
const PHONE={channel:'whatsapp',consent:true};
const nums=s=>s.split('-').map(Number);
const midnight=(s)=>{const [y,m,d]=nums(s);return Date.UTC(y,m-1,d)};
const iso=n=>new Date(n).toISOString().slice(0,10);
const pad=n=>String(n).padStart(2,'0');
const independentLabel=n=>pad(Math.trunc(n/60))+':'+pad(n%60);
const range=(a,b)=>Array.from({length:Math.max(0,b-a)},(_,i)=>a+i);
const independentFit=(h,a,b)=>{
  if(!h.opened||!Number.isInteger(a)||!Number.isInteger(b)||a<0||b<=a||b>1440)return false;
  const permitted=new Set(range(h.start_min,h.end_min).filter(m=>h.break_start==null||m<h.break_start||m>=h.break_end));
  return range(a,b).every(m=>permitted.has(m));
};
const labelPair=(a,b)=>`${a}..${b}`;
const settings=[
  ['madrugada',0,240,75,110,1], ['manhã',360,740,520,539,1],
  ['expediente',540,1080,720,780,1], ['até meia-noite',880,1440,1199,1251,1],
  ['jornada curta',510,630,555,570,1], ['tarde',780,1245,960,990,1],
  ['sem pausa',540,1110,null,null,1], ['feriado',540,1080,720,780,0],
  ['início deslocado',547,1097,713,751,1], ['dias longos',250,1390,640,700,1],
  ['abertura mínima',330,390,349,354,1], ['domingo fechado',720,1315,null,null,0]
];

describe('matriz de expediente e intervalos',()=>{
  for(const [name,start,end,bs,be,opened] of settings){
    const h={opened,start_min:start,end_min:end,break_start:bs,break_end:be};
    const pauseStart=bs??start+Math.floor((end-start)/2), pauseEnd=be??pauseStart+8;
    // Os vinte vetores têm pontos de contato distintos no início, fim, pausa e duração.
    const probes=[
      ['começa na abertura',start,start+15],['um minuto antes',start-1,start+14],
      ['começa após abrir',start+1,start+16],['encerra um minuto antes',end-16,end-1],
      ['encerra no fechamento',end-15,end],['termina um minuto depois',end-14,end+1],
      ['encosta no começo da pausa',pauseStart-15,pauseStart],['invade a pausa um minuto',pauseStart-14,pauseStart+1],
      ['começa no primeiro minuto da pausa',pauseStart,pauseStart+15],['termina antes da volta',pauseEnd-15,pauseEnd-1],
      ['atravessa a volta por um minuto',pauseEnd-1,pauseEnd+14],['começa na volta',pauseEnd,pauseEnd+15],
      ['começa após a volta',pauseEnd+1,pauseEnd+31],['duração longa',start+3,start+183],
      ['inteiro no expediente',start,end],['duração zero',pauseStart,pauseStart],['fronteira invertida',end,start],
      ['antes de abrir',start-45,start],['depois de fechar',end,end+15],['encerra um minuto antes da pausa',pauseStart-17,pauseStart-1]
    ];
    assert.equal(new Set(probes.map(([,a,b])=>labelPair(a,b))).size,20,name);
    for(const [probe,a,b] of probes)test(`[expediente] ${name} · ${probe} (${labelPair(a,b)})`,()=>{
      assert.equal(fits(h,a,b),independentFit(h,a,b));
      if(b>a){
        const touching=range(a,b).some(m=>m>=pauseStart&&m<pauseEnd);
        assert.equal(overlaps(a,b,pauseStart,pauseEnd),touching);
      }
    });
  }
});

const ANCHORS=[
  '2024-02-28','2024-02-29','2024-12-31','2025-01-01','2025-02-28',
  '2025-04-30','2026-01-31','2026-02-27','2026-12-31','2027-01-01',
  '2027-03-31','2027-06-30','2027-11-30','2028-02-28','2028-02-29',
  '2028-03-01','2029-08-31','2030-12-31','2031-01-01','2032-02-29'
];
function gregorianWeekday(s){
  let [y,m,d]=nums(s);
  const offsets=[0,3,2,5,0,3,5,1,4,6,2,4];
  if(m<3)y--;
  return (y+Math.floor(y/4)-Math.floor(y/100)+Math.floor(y/400)+offsets[m-1]+d)%7;
}
describe('matriz de calendário, fuso e janela de atendimento',()=>{
  const cases=[
    ['dia anterior',-1,900], ['duas semanas atrás',-14,0], ['mesmo minuto',0,600],
    ['um minuto antes',0,599], ['um minuto depois',0,601], ['amanhã à meia-noite',1,0],
    ['48 horas depois',2,120], ['sete dias depois',7,1079], ['penúltimo dia',27,1439],
    ['último dia',28,1439], ['primeiro dia fora da janela',29,0], ['doze meses depois',365,540]
  ];
  for(const anchor of ANCHORS) for(const [name,delta,start] of cases){
    const target=iso(midnight(anchor)+delta*DAY);
    test(`[calendário] ${anchor} · ${name} · ${target} ${independentLabel(start)}`,()=>{
      assert.equal(addDays(anchor,delta),target);
      assert.equal(validDay(target),true);
      assert.equal(weekday(target),gregorianWeekday(target));
      assert.equal(upcoming(target,start,{day:anchor,min:600}),delta>0&&delta<=28||delta===0&&start>600);
      const localFromUtc=midnight(target)+3*HOUR+start*MIN+59999;
      assert.deepEqual(today(new Date(localFromUtc)),{day:target,min:start});
      assert.equal(clock(start),independentLabel(start));
      assert.equal(minute(independentLabel(start)),start);
    });
  }
});

describe('matriz de opção, consentimento e antecedência de lembretes',()=>{
  const events=Array.from({length:20},(_,i)=>[ANCHORS[i],[0,1,15,59,60,119,510,555,602,674,719,720,751,840,1020,1140,1199,1300,1438,1439][i]]);
  for(const [day,start] of events){
    const due=midnight(day)+2*HOUR+start*MIN;
    const cases=[
      {name:'sem opção',pick:null,channel:'email',expected:'none'},
      {name:'sem provedor',pick:MAIL,channel:'email',env:{},expected:'none'},
      {name:'e-mail válido um minuto antes',pick:MAIL,channel:'email',delta:-MIN,expected:'pending'},
      {name:'e-mail válido um milissegundo antes',pick:MAIL,channel:'email',delta:-1,expected:'pending'},
      {name:'exatamente uma hora',pick:MAIL,channel:'email',delta:0,expected:'pending'},
      {name:'folgada a janela por um milissegundo',pick:MAIL,channel:'email',delta:1,expected:'skipped'},
      {name:'canal divergente',pick:PHONE,channel:'email',error:/canal de lembrete mudou/},
      {name:'sem consentimento',pick:{...MAIL,consent:false},channel:'email',error:/Confirme a opção de lembrete/},
      {name:'e-mail incompleto',pick:{...MAIL,email:'ficticio-sem-dominio'},channel:'email',error:/e-mail válido/},
      {name:'WhatsApp com DDD',pick:PHONE,channel:'whatsapp',phone:'73999990000',expected:'pending'},
      {name:'WhatsApp com DDI e DDD',pick:PHONE,channel:'whatsapp',phone:'5573999990000',expected:'pending'},
      {name:'WhatsApp incompleto',pick:PHONE,channel:'whatsapp',phone:'739999',error:/telefone brasileiro válido/}
    ];
    for(const c of cases)test(`[lembrete] ${day} ${independentLabel(start)} · ${c.name}`,()=>{
      const now=due+(c.delta??-10_000);
      const args=[c.pick,c.channel,c.env??CFG,c.phone??'73999990000',day,start,now];
      assert.equal(bookingTime(day,start),due+HOUR);
      const select=()=>chooseReminder(...args);
      if(c.error){assert.throws(select,c.error);return}
      const expected=c.expected;
      const chosen=select();
      assert.equal(chosen.state,expected);
      assert.equal(chosen.channel,expected==='none'?'none':c.channel);
      assert.equal(chosen.due,expected==='pending'?due:null);
      assert.equal(chosen.consent,expected==='none'?null:now);
      const email=expected!=='none'&&c.channel==='email'?MAIL.email:null;
      assert.equal(chosen.email,email);
      if(expected!=='none')assert.equal(reminderAt(day,start,now),expected==='pending'?due:null);
    });
  }
});

const schemaBlock=(sql,id,day,start,end,status='active')=>sql.prepare(`INSERT INTO bookings
 (id,day,start_min,end_min,kind,service_name,customer,payment,cents,created_at,status)
 VALUES (?,?,?,?,'block','Bloqueio fictício','','none',0,0,?)`).run(id,day,start,end,status);
const daySql='2032-04-12';
describe('matriz dos gatilhos SQLite: inserção, reativação e remarcação',()=>{
  let sql;
  before(()=>{sql=sqliteBinding().sql});
  after(()=>sql.close());
  for(let i=0;i<12;i++){
    const s=135+i*90, e=s+30+i*3;
    const cases=[
      ['encosta antes',s-15,s,daySql,'active','insert'],['encosta depois',e,e+15,daySql,'active','insert'],
      ['um minuto à esquerda',s-14,s+1,daySql,'active','insert'],['um minuto à direita',e-1,e+14,daySql,'active','insert'],
      ['inteiro dentro',s+2,s+16,daySql,'active','insert'],['engloba',s-4,e+3,daySql,'active','insert'],
      ['mesmo intervalo em outro dia',s,e,'2032-04-13','active','insert'],
      ['mantém item cancelado sem tomar horário',s+1,e,'2032-04-12','cancelled','insert'],
      ['reativação toma intervalo ocupado',s,e,daySql,'active','restore'],
      ['mover item ativo para fronteira livre',e,e+20,daySql,'active','move']
    ];
    for(const [name,a,b,day,status,kind] of cases)test(`[SQLite] janela ${labelPair(s,e)} · ${name} · ${labelPair(a,b)}`,()=>{
      sql.exec('DELETE FROM bookings');
      schemaBlock(sql,'existente',daySql,s,e);
      const overlapsMinute=day===daySql&&status==='active'&&range(a,b).some(m=>m>=s&&m<e);
      let action;
      if(kind==='restore'){
        schemaBlock(sql,'novo',day,a,b,'cancelled');
        action=()=>sql.prepare("UPDATE bookings SET status='active' WHERE id='novo'").run();
      }else if(kind==='move'){
        schemaBlock(sql,'novo','2032-04-13',a,b);
        action=()=>sql.prepare("UPDATE bookings SET day=?,start_min=?,end_min=? WHERE id='novo'").run(day,a,b);
      }else action=()=>schemaBlock(sql,'novo',day,a,b,status);
      if(overlapsMinute)assert.throws(action,/slot_unavailable/);
      else {assert.equal(action().changes,1);assert.deepEqual({...sql.prepare("SELECT day,start_min,end_min,status FROM bookings WHERE id='novo'").get()},
          {day,start_min:a,end_min:b,status})}
      assert.deepEqual({...sql.prepare("SELECT start_min,end_min,status FROM bookings WHERE id='existente'").get()},
        {start_min:s,end_min:e,status:'active'});
    });
  }
});

describe('matriz da grade HTTP local com reservas e pausas',()=>{
  let app,origin,sql,day,wday;
  before(async()=>{app=localApp();sql=app.env.DB.sql;origin=await app.listen();day=addDays(today().day,2);wday=weekday(day)});
  after(async()=>{await app.close()});
  for(let i=0;i<10;i++){
    const open=360+i*31, close=open+480+i*7, breakStart=open+170+i, breakEnd=breakStart+37;
    const scenarios=[
      ['grade livre',60,null,'active'],['período cruza início',60,[open-5,open+11],'active'],
      ['primeiro corte ocupado',45,[open,open+45],'active'],['corte no limite da pausa',30,[breakStart-15,breakStart],'active'],
      ['primeiro slot após pausa',15,[breakEnd,breakEnd+15],'active'],
      ['corte longo com bloqueio perto do fim',180,[close-17,close-9],'active'],
      ['ocupação antiga cancelada',90,[open+60,open+115],'cancelled'],
      ['expediente suspenso',45,null,'active',false],['sem pausa hoje',120,[open+155,open+161],'active',true,true],
      ['serviço de 75 minutos e bloqueio irregular',75,[breakEnd+71,breakEnd+98],'active']
    ];
    for(const [name,duration,spot,status,opened=true,noPause=false] of scenarios){
      test(`[HTTP] jornada ${i+1} ${open}..${close} · ${name} · ${duration}min`,async()=>{
        sql.exec('DELETE FROM bookings');
        sql.prepare('UPDATE hours SET opened=?,start_min=?,end_min=?,break_start=?,break_end=? WHERE weekday=?')
          .run(+opened,open,close,noPause?null:breakStart,noPause?null:breakEnd,wday);
        sql.prepare('UPDATE services SET minutes=? WHERE id=1').run(duration);
        if(spot)schemaBlock(sql,'ocupacao-teste',day,...spot,status);
        schemaBlock(sql,'outro-dia',addDays(day,1),open,open+33);
        const r=await fetch(`${origin}/api/slots?service=1&from=${day}`);
        assert.equal(r.status,200,await r.clone().text());
        const data=await r.json();
        const free=new Set(range(open,close).filter(m=>opened&&(noPause||m<breakStart||m>=breakEnd)&&
          (!spot||status!=='active'||m<spot[0]||m>=spot[1])));
        const expected=range(open,close).filter(m=>(m-open)%15===0&&range(m,m+duration).every(n=>free.has(n)));
        assert.deepEqual(data.days[0],{day,slots:expected});
        assert.equal(data.days.length,7);
        assert.equal(data.days[1].day,addDays(day,1));
      });
    }
  }
});

describe('matriz de cron com provedor simulado e estado persistido',()=>{
  let db;
  before(()=>{db=sqliteBinding();db.sql.exec("UPDATE shop SET reminder_channel='email' WHERE id=1")});
  after(()=>db.sql.close());
  for(let i=0;i<10;i++){
    const day=ANCHORS[i*2], start=15+i*120, due=midnight(day)+2*HOUR+start*MIN;
    const cases=[
      ['um milissegundo antes',-1,'aceita','pending',0],['no início',0,'aceita','sent',1],
      ['na borda da tolerância',GRACE,'aceita','sent',1],['passou um milissegundo',GRACE+1,'aceita','skipped',0],
      ['falha explícita',59_000,'recusa','failed',1],['timeout sem tentar de novo',MIN,'timeout','failed',1]
    ];
    for(const [name,offset,provider,expected,calls] of cases)test(`[cron] ${day} ${independentLabel(start)} · ${name}`,async()=>{
      db.sql.exec('DELETE FROM bookings');
      db.sql.prepare(`INSERT INTO bookings
       (id,day,start_min,end_min,kind,service_id,service_name,customer,phone,payment,cents,created_at,
        reminder_channel,reminder_email,reminder_at,reminder_state,reminder_consent_at)
       VALUES ('reserva-teste',?,?,?,'booking',1,'Corte fictício','Pessoa fictícia','73000000000','pix',3500,0,
       'email','reserva-sintetica@example.test',?,'pending',?)`).run(day,start,start+15,due,due-3600_000);
      const called=[];
      const send=async(url,req)=>{
        called.push({url,req});
        if(provider==='timeout')throw new Error('Timeout simulado');
        return Response.json({ok:provider==='aceita'});
      };
      const env={...CFG,DB:db}, now=due+offset;
      const result=await processReminders(env,{now,send});
      assert.deepEqual(result,{sent:expected==='sent'?1:0,failed:expected==='failed'?1:0});
      assert.equal(called.length,calls);
      const read=()=>db.sql.prepare("SELECT reminder_state as state,reminder_sent_at AS timestamp FROM bookings WHERE id='reserva-teste'").get();
      assert.deepEqual({...read()},{state:expected,timestamp:expected==='sent'?now:null});
      if(calls){
        const data=JSON.parse(JSON.parse(called[0].req.body).data);
        assert.equal(data.to,'reserva-sintetica@example.test');
        assert.match(data.text,new RegExp(independentLabel(start)));
        assert.equal(called[0].url,CFG.REMINDER_EMAIL_URL);
      }
      // Os estados terminais ou ainda não elegíveis não disparam uma segunda vez.
      assert.deepEqual(await processReminders(env,{now,send}),{sent:0,failed:0});
      assert.equal(called.length,calls);
    });
  }
});
