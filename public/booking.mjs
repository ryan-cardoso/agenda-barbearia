import {$,node,btn,api,message,fmtMoney,fmtTime,fmtDay,addDay,paymentNames} from './shared.mjs';
let data, service, from, selectedDay, selectedTime, week, version=0, finished, submitting=false;
function reminderUI(){
  const channel=data?.shop.reminder_channel;
  const allowed=channel==='email'||channel==='whatsapp';
  $('reminder-options').hidden=!allowed;
  $('want-reminder').disabled=!allowed;
  $('reminder-label').textContent='Quero um lembrete 1 hora antes '+(channel==='email'?'por e-mail':'pelo WhatsApp');
  const show=allowed&&channel==='email'&&$('want-reminder').checked;
  $('email-field').hidden=!show;
  $('reminder-email').disabled=!show;
  $('reminder-email').required=show;
}
$('want-reminder').onchange=reminderUI;
const longDay = d=>fmtDay(d,{weekday:'long',day:'numeric',month:'long'});
const setPressed=(b,val)=>b.setAttribute('aria-pressed',String(val));
function chooseTime(n,button){
  if(submitting)return;
  selectedTime=n; for(const b of $('slots').querySelectorAll('button'))setPressed(b,b===button); $('details').hidden=false;
  $('chosen').textContent=service.name+' · '+longDay(selectedDay)+' às '+fmtTime(n)+' · '+fmtMoney(service.cents);
  message($('form-error'),'');
  message($('error'),'');
}
function renderSlots(){
  const slots=$('slots'); slots.replaceChildren();
  if(!selectedDay){ slots.append(node('p','muted','Nenhum horário livre nesta semana.'));return }
  const day=week.days.find(d=>d.day===selectedDay);
  if(!day?.slots.length){slots.append(node('p','muted','Sem horários disponíveis neste dia.'));return}
  for(const time of day.slots){
    const b=btn(fmtTime(time),'slot',()=>chooseTime(time,b));
    setPressed(b,time===selectedTime); slots.append(b);
  }
}
function selectDay(day){
  selectedDay=day;
  selectedTime=undefined; $('details').hidden=true;
  for(const b of $('days').querySelectorAll('button'))setPressed(b,b.dataset.day===selectedDay);
  renderSlots();
}
async function loadWeek(preferredDay){
  const v=++version;
  selectedTime=undefined; $('details').hidden=true;
  $('slots').replaceChildren(node('p','muted','Consultando horários…'));
  $('days').replaceChildren();
  $('prev').disabled=true; $('next').disabled=true;
  try{
    const w=await api('/api/slots?service='+service.id+'&from='+from);
    if(v!==version)return;
    week=w;
    $('week-label').textContent=fmtDay(w.days[0].day,{day:'2-digit',month:'2-digit'})+' a '+fmtDay(w.days.at(-1).day,{day:'2-digit',month:'2-digit'});
    $('prev').disabled=from<=data.today;
    $('next').disabled=addDay(from,7)>w.max;
    for(const d of w.days){
      const b=btn('','day',()=>{if(!submitting)selectDay(d.day)}); b.dataset.day=d.day;
      b.setAttribute('aria-label',longDay(d.day)+(d.slots.length?'':' · sem horários'));
      b.append(node('small','',fmtDay(d.day,{weekday:'short'}).replace('.','')),node('span','',String(Number(d.day.slice(-2)))));
      $('days').append(b);
    }
    selectDay(w.days.find(d=>d.day===preferredDay)?.day||w.days.find(d=>d.slots.length)?.day||w.days[0]?.day);
  }catch(e){
    if(v!==version)return;
    $('slots').replaceChildren(node('p','notice error',e.message),btn('Tentar de novo','secondary',()=>loadWeek(preferredDay)));
  }
}
function changeService(s){
  if(submitting)return;
  message($('error'),'');
  service=s; from=data.today;
  for(const b of $('services').querySelectorAll('button'))setPressed(b,Number(b.dataset.id)===s.id);
  $('calendar').hidden=false;
  loadWeek();
}
function reservationText(b){
  return 'Olá! Sou '+b.name+'. Agendei '+b.service+' para '+fmtDay(b.day)+' às '+fmtTime(b.start)+'. Forma de pagamento escolhida: '+paymentNames[b.payment]+'.';
}
function confirmation(b){
  finished=b; $('flow').hidden=true; $('success').hidden=false;
  $('summary').textContent=b.service+' · '+fmtDay(b.day)+' às '+fmtTime(b.start)+' · '+fmtMoney(b.cents)+' · '+paymentNames[b.payment];
  const rm=b.reminder;
  if(rm?.state==='pending')message($('reminder-status'),'Lembrete solicitado '+(rm.channel==='email'?'por e-mail.':'pelo WhatsApp.'));
  else if(rm?.state==='skipped')message($('reminder-status'),'Como falta menos de 1 hora, não será enviado lembrete.');
  else if($('want-reminder').checked)message($('reminder-status'),'Reserva confirmada, mas o canal automático não está mais disponível. Adicione à agenda do celular, se quiser.');
  const wa=$('wa');
  if(/^55\d{10,11}$/.test(b.shop.whatsapp)){
    wa.href='https://wa.me/'+b.shop.whatsapp+'?text='+encodeURIComponent(reservationText(b));wa.hidden=false;
  }
  $('success').scrollIntoView({block:'start'});
  $('success').tabIndex=-1; $('success').focus({preventScroll:true});
}
$('prev').onclick=()=>{if(submitting)return;const d=addDay(from,-7);from=d<data.today?data.today:d;loadWeek()};
$('next').onclick=()=>{if(submitting)return;from=addDay(from,7);loadWeek()};
$('book-form').addEventListener('submit',async e=>{
  e.preventDefault();
  if(submitting||selectedTime===undefined)return;
  const submit=e.submitter||e.currentTarget.querySelector('[type=submit]'), f=new FormData(e.currentTarget);
  if(submit?.disabled)return;
  const form=e.currentTarget,choice={id:service.id,from,day:selectedDay},channel=data.shop.reminder_channel;
  submitting=true;form.setAttribute('aria-busy','true');
  if(submit)submit.disabled=true; message($('form-error'),'');
  try{
    confirmation(await api('/api/book',{serviceId:service.id,day:selectedDay,start:selectedTime,
      name:f.get('name'),phone:f.get('phone'),payment:f.get('payment'),quoteCents:service.cents,quoteMinutes:service.minutes,
      reminder:(channel==='email'||channel==='whatsapp')&&f.has('wantReminder')?{channel,consent:true,email:f.get('reminderEmail')}:null}));
  }catch(err){
    if(err.status===409){
      await loadCatalog({...choice,notice:err.message});
      if(!$('error').hidden)$('error').scrollIntoView({block:'center'});
    }
    else message($('form-error'),err.message,true);
  }finally{submitting=false;form.setAttribute('aria-busy','false');if(submit)submit.disabled=false}
});
function icsText(s){return String(s||'').replace(/\\/g,'\\\\').replace(/\r?\n/g,'\\n').replace(/[,;]/g,m=>'\\'+m)}
function icsUtc(dt){return dt.toISOString().replace(/[-:]/g,'').replace(/\.\d{3}/,'')}
function at(day,min){return new Date(Date.parse(day+'T00:00:00-03:00')+min*60_000)}
function foldIcs(s){
  // RFC 5545 line folding at a UTF-8 byte boundary.
  const enc=new TextEncoder();let line='',out='',bytes=0;
  for(const c of s){const n=enc.encode(c).length;if(bytes+n>73){out+=line+'\r\n';line=' ';bytes=1}line+=c;bytes+=n}
  return out+line;
}
$('ics').onclick=()=>{
  const b=finished;
  const ics=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Agenda da Barbearia//Agendamento//PT-BR','CALSCALE:GREGORIAN',
    'BEGIN:VEVENT','UID:'+b.id+'@'+location.hostname,'DTSTAMP:'+icsUtc(new Date()),
    'DTSTART:'+icsUtc(at(b.day,b.start)),'DTEND:'+icsUtc(at(b.day,b.end)),
    'SUMMARY:'+icsText(b.service+' · '+b.shop.name),'LOCATION:'+icsText(b.shop.address),
    'BEGIN:VALARM','TRIGGER:-PT1H','ACTION:DISPLAY','DESCRIPTION:Lembrete do seu horário','END:VALARM','END:VEVENT','END:VCALENDAR'];
  const file=new Blob([ics.map(foldIcs).join('\r\n')+'\r\n'],{type:'text/calendar;charset=utf-8'});
  const a=node('a'); a.href=URL.createObjectURL(file);a.download='agendamento-barbearia.ics';
  document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),60000);
};
async function loadCatalog(recovery){
  const v=++version;
  selectedTime=undefined;
  $('details').hidden=true;
  $('calendar').hidden=true;
  message($('error'),'');
  $('services').replaceChildren(node('p','muted','Consultando serviços…'));
  try{
    const payload=await api('/api/public');
    if(v!==version)return;
    if(data?.shop.reminder_channel!==payload.shop.reminder_channel)$('want-reminder').checked=false;
    data=payload;
    reminderUI();
    $('shop-name').textContent=data.shop.name;
    $('shop-address').textContent=data.shop.address;
    document.title=data.shop.name+' | Agendamento';
    $('services').replaceChildren();
    if(!data.services.length)$('services').append(node('p','muted','Nenhum serviço disponível no momento.'));
    for(const s of data.services){
      const b=btn('','service',()=>changeService(s));
      b.dataset.id=s.id;setPressed(b,s.id===recovery?.id);
      const left=node('div');left.append(node('strong','',s.name),node('small','',s.minutes+' min'));
      b.append(left,node('span','price',fmtMoney(s.cents))); $('services').append(b);
    }
    if(recovery){
      service=data.services.find(s=>s.id===recovery.id);
      if(!service){
        message($('error'),'Esse serviço não está mais disponível. Escolha outra opção.',true);
        return;
      }
      from=recovery.from>=data.today&&recovery.from<=addDay(data.today,28)?recovery.from:data.today;
      $('calendar').hidden=false;
      message($('error'),recovery.notice,true);
      await loadWeek(recovery.day);
    }
  }catch(e){
    if(v!==version)return;
    message($('error'),e.message,true);
    $('services').replaceChildren(btn('Tentar de novo','secondary',()=>loadCatalog(recovery)));
  }
}
await loadCatalog();
