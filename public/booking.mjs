import {$,node,btn,api,message,fmtMoney,fmtTime,fmtDay,addDay,paymentNames} from './shared.mjs';
let data, service, barber, from, selectedDay, selectedTime, week, version=0, finished, submitting=false;
let conflictHighlight=null;
const activeBarbers=()=>Array.isArray(data?.barbers)?data.barbers.filter(b=>b.active!==0):[];
const longDay=d=>fmtDay(d,{weekday:'long',day:'numeric',month:'long'});
const setPressed=(b,val)=>b.setAttribute('aria-pressed',String(val));
function summaryRows(box,rows){
  const list=node('dl','summary-list');
  for(const [label,value] of rows){
    const row=node('div'); row.append(node('dt','',label),node('dd','',value)); list.append(row);
  }
  box.replaceChildren(list);
}
function updateSummary(){
  const when=selectedDay?(longDay(selectedDay)+(selectedTime!==undefined?' às '+fmtTime(selectedTime):' · escolha o horário')):'—';
  const rows=[['Serviço',service?.name||'—'],['Duração',service?service.minutes+' min':'—'],
    ['Preço',service?fmtMoney(service.cents):'—'],['Barbeiro',barber?.name||'—'],['Data e hora',when]];
  $('sum-service').textContent=rows[0][1];
  $('sum-duration').textContent=rows[1][1];
  $('sum-price').textContent=rows[2][1];
  $('sum-barber').textContent=rows[3][1];
  $('sum-when').textContent=rows[4][1];
  $('live-summary').hidden=!service;
  summaryRows($('confirm-summary'),rows);
}
function reminderUI(){
  const channel=data?.shop?.reminder_channel;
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
function renderBarbers(){
  const box=$('barbers'); box.replaceChildren();
  const list=activeBarbers();
  if(!list.length){$('barber-step').hidden=true;return}
  $('barber-step').hidden=false;
  const single=list.length===1;
  $('barber-hint').textContent=single?'Atendimento com '+list[0].name+'.':'Escolha quem vai atender você.';
  for(const person of list){
    const b=btn(person.name,'service barber',()=>chooseBarber(person));
    b.dataset.id=person.id;
    setPressed(b,single||barber?.id===person.id);
    box.append(b);
  }
}
function chooseBarber(person){
  if(submitting||!service)return;
  if(activeBarbers().length<=1){barber=person;updateSummary();return}
  barber=person;
  for(const b of $('barbers').querySelectorAll('button'))setPressed(b,Number(b.dataset.id)===person.id);
  const preferred=selectedDay;
  selectedDay=undefined;selectedTime=undefined;conflictHighlight=null;$('details').hidden=true;
  $('calendar').hidden=false;
  updateSummary();
  loadWeek(preferred);
}
function chooseTime(n,button){
  if(submitting)return;
  selectedTime=n;conflictHighlight=null;
  for(const b of $('slots').querySelectorAll('button'))setPressed(b,b===button);
  $('details').hidden=false;
  $('chosen').textContent=service.name+(barber?.name?' · '+barber.name:'')+' · '+longDay(selectedDay)+' às '+fmtTime(n)+' · '+fmtMoney(service.cents);
  updateSummary();
  message($('form-error'),'');
  message($('error'),'');
}
function renderSlots(){
  const slots=$('slots'); slots.replaceChildren();
  if(!selectedDay){slots.append(node('p','muted','Nenhum horário livre nesta semana.'));return}
  const day=week?.days.find(d=>d.day===selectedDay);
  if(!day?.slots.length){
    slots.append(node('p','muted','Sem horários disponíveis neste dia.'));
    if(conflictHighlight!==null){
      for(const b of $('days').querySelectorAll('button')){
        const info=week.days.find(d=>d.day===b.dataset.day);
        if(info?.slots.length)b.setAttribute('class','day has-slots nearest-day');
      }
    }
    return;
  }
  let nearest=new Set();
  if(conflictHighlight!==null){
    const sorted=[...day.slots].sort((a,b)=>Math.abs(a-conflictHighlight)-Math.abs(b-conflictHighlight)||a-b);
    nearest=new Set(sorted.slice(0,3));
  }
  for(const time of day.slots){
    const b=btn(fmtTime(time),'slot',()=>chooseTime(time,b));
    if(nearest.has(time)){
      b.setAttribute('class','slot nearest');
      b.setAttribute('aria-label',fmtTime(time)+' — horário livre mais próximo');
    }
    setPressed(b,time===selectedTime); slots.append(b);
  }
}
function selectDay(day){
  selectedDay=day;
  selectedTime=undefined;
  $('details').hidden=true;
  for(const b of $('days').querySelectorAll('button'))setPressed(b,b.dataset.day===selectedDay);
  renderSlots();
  updateSummary();
}
async function loadWeek(preferredDay){
  const v=++version;
  selectedTime=undefined; $('details').hidden=true;
  $('slots').replaceChildren(node('p','muted','Consultando horários…'));
  $('days').replaceChildren();
  $('prev').disabled=true; $('next').disabled=true;
  try{
    const w=await api('/api/slots?serviceId='+service.id+'&barberId='+(barber?.id??service.barber_id??1)+'&from='+from);
    if(v!==version)return;
    week=w;
    $('week-label').textContent=fmtDay(w.days[0].day,{day:'2-digit',month:'2-digit'})+' a '+fmtDay(w.days.at(-1).day,{day:'2-digit',month:'2-digit'});
    $('prev').disabled=from<=data.today;
    $('next').disabled=addDay(from,7)>w.max;
    for(const d of w.days){
      const b=btn('','day',()=>{if(!submitting)selectDay(d.day)}); b.dataset.day=d.day;
      b.setAttribute('aria-label',longDay(d.day)+(d.slots.length?'':' · sem horários'));
      if(d.slots.length)b.setAttribute('class','day has-slots');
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
  service=s; from=data.today; conflictHighlight=null;
  const preferred=selectedDay;
  selectedDay=undefined; selectedTime=undefined; $('details').hidden=true;
  for(const b of $('services').querySelectorAll('button'))setPressed(b,Number(b.dataset.id)===s.id);
  const list=activeBarbers();
  if(list.length>1){
    $('barber-step').hidden=false;
    if(!barber||!list.some(b=>b.id===barber.id))barber=null;
    renderBarbers();
    if(barber){$('calendar').hidden=false;updateSummary();loadWeek(preferred)}
    else{$('calendar').hidden=true;updateSummary()}
  }else{
    barber=list[0]||{id:s.barber_id??1,name:''};
    renderBarbers();
    $('calendar').hidden=false;
    updateSummary();
    loadWeek(preferred);
  }
}
function reservationText(b){
  const duration=(b.end??b.start+60)-b.start;
  return 'Olá! Sou '+b.name+'. Reserva '+b.code+' confirmada: '+b.service+' com '+(b.barberName||'barbeiro')+' em '+fmtDay(b.day)+' às '+fmtTime(b.start)+' ('+duration+' min) — '+fmtMoney(b.cents)+'. Forma de pagamento: '+paymentNames[b.payment]+'.';
}
function renderConfirmationSummary(b,barberName,duration){
  summaryRows($('confirmation-summary'),[
    ['Código',b.code],['Serviço',b.service],['Duração',duration+' min'],['Preço',fmtMoney(b.cents)],
    ['Barbeiro',barberName||'—'],['Data e hora',longDay(b.day)+' às '+fmtTime(b.start)+' — '+fmtTime(b.end??b.start+duration)],
    ['Pagamento',paymentNames[b.payment]||b.payment]
  ]);
}
function confirmation(b){
  finished=b; $('flow').hidden=true; $('success').hidden=false;
  $('booking-code').textContent=b.code;
  message($('copy-feedback'),'');
  const duration=(b.end??b.start+60)-b.start;
  const barberName=b.barberName||barber?.name||'';
  $('summary').textContent=b.service+' · '+(barberName?barberName+' · ':'')+fmtDay(b.day)+' às '+fmtTime(b.start)+' ('+duration+' min) · '+fmtMoney(b.cents)+' · '+paymentNames[b.payment];
  renderConfirmationSummary(b,barberName,duration);
  const rm=b.reminder;
  if(rm?.state==='pending')message($('reminder-status'),'Lembrete solicitado '+(rm.channel==='email'?'por e-mail.':'pelo WhatsApp.'));
  else if(rm?.state==='skipped')message($('reminder-status'),'Como falta menos de 1 hora, não será enviado lembrete.');
  else if($('want-reminder').checked)message($('reminder-status'),'Reserva confirmada, mas o canal automático não está mais disponível. Adicione à agenda do celular, se quiser.');
  const wa=$('wa');
  if(/^55\d{10,11}$/.test(b.shop?.whatsapp||'')){
    wa.href='https://wa.me/'+b.shop.whatsapp+'?text='+encodeURIComponent(reservationText(b));wa.hidden=false;
  }else{wa.hidden=true}
  if($('success').scrollIntoView)$('success').scrollIntoView({block:'start'});
  $('success').tabIndex=-1;
  if($('success').focus)$('success').focus({preventScroll:true});
}
async function copyCode(){
  const value=finished?.code||$('booking-code').textContent||'';
  let ok=false;
  try{
    if(typeof navigator!=='undefined'&&navigator.clipboard&&typeof navigator.clipboard.writeText==='function'){
      await navigator.clipboard.writeText(value); ok=true;
    }
  }catch{ok=false}
  if(!ok){
    try{
      if(typeof document!=='undefined'&&document.body&&typeof document.execCommand==='function'){
        const ta=node('textarea','offscreen'); ta.value=value; ta.setAttribute('readonly','');
        ta.setAttribute('aria-hidden','true');
        document.body.append(ta); if(ta.focus)ta.focus(); if(ta.select)ta.select();
        ok=document.execCommand('copy');
        ta.remove();
      }
    }catch{ok=false}
  }
  if(ok)message($('copy-feedback'),'Código copiado: '+value);
  else{
    if($('booking-code').focus)$('booking-code').focus();
    message($('copy-feedback'),'Não foi possível copiar automaticamente. Selecione o código '+value+' e copie.');
  }
}
$('copy-code').onclick=copyCode;
$('prev').onclick=()=>{if(submitting)return;const d=addDay(from,-7);from=d<data.today?data.today:d;loadWeek()};
$('next').onclick=()=>{if(submitting)return;from=addDay(from,7);loadWeek()};
$('book-form').addEventListener('submit',async e=>{
  e.preventDefault();
  if(submitting||selectedTime===undefined)return;
  const submit=e.submitter||e.currentTarget.querySelector('[type=submit]'), f=new FormData(e.currentTarget);
  if(submit?.disabled)return;
  const form=e.currentTarget,choice={id:service.id,from,day:selectedDay,barberId:barber?.id,start:selectedTime},channel=data.shop.reminder_channel;
  submitting=true;form.setAttribute('aria-busy','true');
  if(submit)submit.disabled=true; message($('form-error'),'');
  try{
    const payload={serviceId:service.id,day:selectedDay,start:selectedTime,
      name:f.get('name'),phone:f.get('phone'),payment:f.get('payment'),quoteCents:service.cents,quoteMinutes:service.minutes,
      reminder:(channel==='email'||channel==='whatsapp')&&f.has('wantReminder')?{channel,consent:true,email:f.get('reminderEmail')}:null};
    if(barber?.id)payload.barberId=barber.id;
    confirmation(await api('/api/book',payload));
  }catch(err){
    if(err.status===409){
      const conflict=err.code==='slot_conflict'||(!err.code&&/ocupado|indispon[ií]vel|agenda mudou|acabou de/i.test(err.message));
      const notice=conflict?err.message+' Os horários livres mais próximos estão destacados.':err.message;
      await loadCatalog({...choice,notice,highlightFrom:conflict?choice.start:null});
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
    if(data?.shop?.reminder_channel!==payload.shop?.reminder_channel)$('want-reminder').checked=false;
    data=payload;
    reminderUI();
    $('shop-name').textContent=data.shop.name;
    $('shop-address').textContent=data.shop.address||'';
    document.title=data.shop.name+' | Agendamento';
    $('services').replaceChildren();
    if(!data.services?.length)$('services').append(node('p','muted','Nenhum serviço disponível no momento.'));
    for(const s of data.services||[]){
      const b=btn('','service',()=>changeService(s));
      b.dataset.id=s.id;setPressed(b,s.id===recovery?.id);
      const left=node('div');left.append(node('strong','',s.name),node('small','',s.minutes+' min'));
      b.append(left,node('span','price',fmtMoney(s.cents))); $('services').append(b);
    }
    if(recovery){
      service=(data.services||[]).find(s=>s.id===recovery.id);
      if(!service){
        message($('error'),'Esse serviço não está mais disponível. Escolha outra opção.',true);
        barber=undefined;selectedDay=undefined;conflictHighlight=null;updateSummary();
        return;
      }
      from=recovery.from>=data.today&&recovery.from<=addDay(data.today,28)?recovery.from:data.today;
      const list=activeBarbers();
      if(list.length>1){
        barber=list.find(b=>b.id===recovery.barberId)||null;
        renderBarbers();
        if(!barber){selectedDay=undefined;conflictHighlight=null;updateSummary();return}
      }else{
        barber=list[0]||{id:service.barber_id??1,name:''};
        renderBarbers();
      }
      conflictHighlight=recovery.highlightFrom??null;
      $('calendar').hidden=false;
      message($('error'),recovery.notice,true);
      updateSummary();
      await loadWeek(recovery.day);
    }else{
      updateSummary();
    }
  }catch(e){
    if(v!==version)return;
    message($('error'),e.message,true);
    $('services').replaceChildren(btn('Tentar de novo','secondary',()=>loadCatalog(recovery)));
  }
}
await loadCatalog();
