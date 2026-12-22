import {$,node,btn,api,message,fmtMoney,fmtTime,fmtDay,addDay,paymentNames,minute} from './shared.mjs';
const reminderNames={pending:'Lembrete agendado',sending:'Enviando lembrete',sent:'Lembrete aceito pelo serviço',failed:'Lembrete não confirmado',skipped:'Lembrete não enviado',cancelled:'Lembrete cancelado'};
const notify=(s,isErr=false)=>message($('admin-message'),s,isErr);
let snapshot, revision=0, moveId, moveVersion, needsSettingsRefresh=false, refreshWarning=false;
let view='day', barberFilter='';
const comboSelected=new Set();
let comboCatalog=[];
const value=(f,k)=>f.elements.namedItem(k);
const renderedSettings=new Map();
let pendingDay, navigation=0;
function renderPart(key,data,render){
  const stamp=JSON.stringify(data);
  if(renderedSettings.get(key)===stamp)return;
  render();
  renderedSettings.set(key,stamp);
}
function writeDay(){
  if(pendingDay)throw new Error('Aguarde carregar o dia escolhido antes de alterar a agenda.');
  return snapshot?.day||$('day').value;
}
function loginView(show){
  if(show){
    if($('move-dialog').open)$('move-dialog').close();
    renderedSettings.clear();
  }
  $('login').hidden=!show; $('dashboard').hidden=show;
}
function doForm(id,cb,error=notify){
  $(id).addEventListener('submit',async e=>{
    e.preventDefault(); const form=e.currentTarget, submit=e.submitter||form.querySelector('[type=submit]');
    if(submit)submit.disabled=true;
    try{await cb(form,new FormData(form))}
    catch(e){if(e.status===401&&id!=='login-form'){loginView(true);notify('A sessão terminou. Entre novamente para continuar.',true)}else error(e.message,true)}
    finally{if(submit)submit.disabled=false}
  });
}
function dateMin(input,min){input.min=min;input.max=addDay(min,28)}
function dataUrl(day){
  const params=[];
  if(day)params.push('day='+encodeURIComponent(day));
  if(view==='week')params.push('view=week');
  if(barberFilter)params.push('barber='+encodeURIComponent(barberFilter));
  return '/api/admin/data'+(params.length?'?'+params.join('&'):'');
}
function updateExportLink(){
  const day=snapshot?.day||$('day').value;
  const params=[];
  if(day)params.push('day='+encodeURIComponent(day));
  if(view==='week')params.push('view=week');
  if(barberFilter)params.push('barber='+encodeURIComponent(barberFilter));
  const href='/api/admin/export.csv'+(params.length?'?'+params.join('&'):'');
  if($('export-csv'))$('export-csv').href=href;
}
async function adminData(day,full=false,quiet=false){
  const rev=++revision;
  try{
    const out=await api(dataUrl(day));
    if(rev!==revision)return false;
    const changed=out.day!==snapshot?.day||out.view!==snapshot?.view||out.barber!==snapshot?.barber||
      JSON.stringify(out.bookings)!==JSON.stringify(snapshot?.bookings);
    snapshot=out; $('day').value=out.day;
    $('received').textContent=fmtMoney(out.received);
    $('receivable').textContent=fmtMoney(out.receivable);
    if(changed||full)renderBookings(out.bookings||[]);
    renderSummary(out);
    writeSettings(out,full);
    updateExportLink();
    return true;
  }catch(e){
    if(rev!==revision)return false;
    if(e.status===401)loginView(true);
    if(!quiet)throw e;
  }
}
function writeSettings(out,full){
  const barbers=Array.isArray(out.barbers)?out.barbers:[];
  renderPart('barbers',barbers,()=>{
    $('barber-list').replaceChildren(...barbers.map(barberForm));
    const filter=$('barber-filter'), previous=filter.value||barberFilter;
    const options=[node('option','','Todos os barbeiros')];
    options[0].value='';
    for(const person of barbers){
      const option=node('option','',person.name+(person.active?'':' (inativo)'));
      option.value=String(person.id); options.push(option);
    }
    filter.replaceChildren(...options);
    if([...options].some(option=>option.value===previous))filter.value=previous;
    const manual=$('manual-barber'), manualPrev=manual.value||'';
    const manualOptions=[node('option','','Do serviço')];
    manualOptions[0].value='';
    for(const person of barbers.filter(item=>item.active)){
      const option=node('option','',person.name); option.value=String(person.id); manualOptions.push(option);
    }
    manual.replaceChildren(...manualOptions);
    if([...manualOptions].some(option=>option.value===manualPrev))manual.value=manualPrev;
    const block=$('block-barber'), blockPrev=block.value||'all';
    const blockOptions=[node('option','','Todos os barbeiros')];
    blockOptions[0].value='all';
    for(const person of barbers.filter(item=>item.active)){
      const option=node('option','',person.name); option.value=String(person.id); blockOptions.push(option);
    }
    block.replaceChildren(...blockOptions);
    block.value=[...blockOptions].some(option=>option.value===blockPrev)?blockPrev:'all';
  });
  // Carga completa revela o painel após o login e limpa o aviso de recarga pendente.
  if(full){renderSettings(out);loginView(false);needsSettingsRefresh=false}
}
function summaryEntry(name,entry){
  const box=node('div','summary-card');
  box.append(node('h4','',name));
  const list=node('dl','summary-list');
  const rows=[
    ['Faturamento concluído',fmtMoney(entry?.completedCents||0)],
    ['Previsão ativa',fmtMoney(entry?.activeCents||0)],
    ['Serviço mais pedido',entry?.topService?entry.topService+' ('+entry.topServiceCount+')':'—'],
    ['Taxa de ocupação',entry&&entry.availableMinutes>0?(entry.occupancyPercent??entry.occupancy?.percent??0)+'%':'—']
  ];
  for(const [label,text] of rows){
    const row=node('div');
    row.append(node('dt','',label),node('dd','',text));
    list.append(row);
  }
  if(entry&&entry.availableMinutes>0)
    box.append(node('p','helper',(entry.occupiedMinutes||0)+' min ocupados de '+(entry.availableMinutes||0)+' min disponíveis'));
  else box.append(node('p','helper','Sem minutos de expediente disponíveis no período.'));
  box.append(list);
  return box;
}
function renderSummaryPeriod(id,title,summary){
  const box=$(id); if(!box)return;
  const children=[node('h3','summary-title',title)];
  if(summary){
    const from=summary.from?fmtDay(summary.from):'';
    const to=summary.to&&summary.to!==summary.from?' a '+fmtDay(summary.to):'';
    if(from)children.push(node('p','helper',from+to));
    if(summary.general)children.push(summaryEntry('Geral',summary.general));
    for(const entry of summary.byBarber||[])children.push(summaryEntry(entry.barberName,entry));
  }
  box.replaceChildren(...children);
}
function renderSummary(out){
  const summary=out.summary;
  renderPart('summaryDaily',[out.day,summary?.daily],()=>{
    renderSummaryPeriod('summary-daily','Resumo diário',summary?.daily);
  });
  renderPart('summaryWeekly',[summary?.weekStart,summary?.weekly],()=>{
    renderSummaryPeriod('summary-weekly','Resumo semanal',summary?.weekly);
  });
}
async function action(path,payload,label,full=false){
  await api('/api/admin/'+path,payload);
  // O POST já foi aceito. Uma falha ao reler a agenda não deve pedir que
  // o barbeiro repita a ação nem manter aberto um formulário já enviado.
  let refreshed=false;
  try{if(!pendingDay)refreshed=await adminData($('day').value,full)}
  catch{/* O estado da sessão já é tratado por adminData. */}
  if(full&&!refreshed)needsSettingsRefresh=true;
  refreshWarning=!refreshed||needsSettingsRefresh;
  const recovery=$('dashboard').hidden
    ?' Entre novamente para conferir, sem reenviar.'
    :' Use Atualizar agenda para conferir, sem reenviar.';
  notify(label+(refreshWarning?' A tela pode estar desatualizada.'+recovery:''));
}
function clickAction(label,payload,what){
  return async e=>{
    const b=e.currentTarget;b.disabled=true;
    try{await action(what,payload,label)}
    catch(err){if(err.status===401)loginView(true);notify(err.message,true)}
    finally{b.disabled=false}
  };
}
function whatsAppDigits(phone){
  let digits=String(phone??'').replace(/\D/g,'');
  if(digits.length===10||digits.length===11)digits='55'+digits;
  return /^55\d{10,11}$/.test(digits)?digits:null;
}
function clientWhatsAppUrl(b){
  const digits=whatsAppDigits(b.phone); if(!digits)return null;
  const date=String(b.day).split('-').reverse().join('/');
  const text='Olá, '+b.customer+'! Seu horário de '+b.service_name+(b.barber_name?' com '+b.barber_name:'')+
    ' está marcado para '+date+' às '+fmtTime(b.start_min)+'. Código da reserva: '+b.code+'.';
  return 'https://wa.me/'+digits+'?text='+encodeURIComponent(text);
}
function statusBadge(b){
  if(b.kind==='block')return b.status==='active'?'Bloqueado':b.status==='cancelled'?'Cancelado':'Encerrado';
  if(b.status==='cancelled')return 'Cancelado';
  if(b.status==='completed')return 'Concluído';
  if(b.status==='no_show')return 'Não compareceu';
  return b.received?'Recebido':'A receber';
}
function renderBookings(items){
  const list=$('bookings');list.replaceChildren();
  if(!items.length){
    list.append(node('li','muted',view==='week'?'Nenhum agendamento ou bloqueio nesta semana.':'Nenhum agendamento ou bloqueio neste dia.'));
    return;
  }
  let lastDay=null;
  for(const b of items){
    if(view==='week'&&b.day!==lastDay){
      lastDay=b.day;
      const heading=node('li','agenda-day');
      heading.append(node('strong','',fmtDay(b.day,{weekday:'short',day:'2-digit',month:'2-digit'})));
      list.append(heading);
    }
    const item=node('li'),head=node('div','agenda-head');
    head.append(node('strong','',fmtTime(b.start_min)+' – '+fmtTime(b.end_min)+' · '+b.service_name),node('span','badge',statusBadge(b)));
    item.append(head);
    if(b.kind==='booking'){
      item.append(node('p','',b.customer+(b.phone?' · '+b.phone:'')));
      item.append(node('p','helper',fmtMoney(b.cents)+' · '+(paymentNames[b.payment]||b.payment)+(b.barber_name?' · '+b.barber_name:'')));
      if(reminderNames[b.reminder_state])item.append(node('p','helper',reminderNames[b.reminder_state]));
    }
    const active=b.status==='active';
    const canAnonymize=b.kind==='booking'&&b.customer!=='Cliente anonimizado';
    if(active||canAnonymize){
      const actions=node('div','actions');
      if(active){
        if(b.kind==='booking'){
          actions.append(btn('Concluir','primary small',
            clickAction('Atendimento concluído e registrado como pago.',{id:b.id},'complete')));
          actions.append(btn('Não compareceu','secondary small',async e=>{
            if(!window.confirm('Marcar esta reserva como não compareceu? O horário volta a ficar livre.'))return;
            await clickAction('Reserva marcada como não compareceu.',{id:b.id},'no-show')(e);
          }));
          actions.append(btn(b.received?'Voltar para a receber':'Marcar como recebido','secondary small',
            clickAction('Pagamento atualizado.',{id:b.id,received:!b.received},'received')));
          actions.append(btn('Remarcar','secondary small',()=>{
            moveId=b.id; moveVersion=b.reminder_version; const f=$('move-form');
            $('move-description').textContent=b.customer+' · '+b.service_name+' · '+fmtDay(b.day)+' às '+fmtTime(b.start_min);
            dateMin(value(f,'day'),snapshot.today);value(f,'day').value=b.day;value(f,'time').value=fmtTime(b.start_min);
            message($('move-error'),'');$('move-dialog').showModal();
          }));
          const waUrl=b.phone?clientWhatsAppUrl(b):null;
          if(waUrl){
            const link=node('a','secondary small','Lembrar no WhatsApp');
            link.href=waUrl; link.target='_blank'; link.rel='noopener noreferrer';
            actions.append(link);
          }
        }
        actions.append(btn(b.kind==='block'?'Liberar período':'Cancelar reserva','secondary small',async e=>{
          if(!window.confirm(b.kind==='block'?'Liberar este período?':'Cancelar a reserva? O horário volta a ficar livre.'))return;
          await clickAction('Horário liberado.',{id:b.id},'cancel')(e);
        }));
      }
      if(canAnonymize){
        actions.append(btn('Anonimizar cliente (LGPD)','secondary small',async e=>{
          if(!window.confirm('Anonimizar nome, telefone e e-mail deste cliente? Os valores, serviço, barbeiro e data serão preservados.'))return;
          await clickAction('Dados pessoais anonimizados.',{id:b.id,confirm:true},'anonymize')(e);
        }));
      }
      item.append(actions);
    }
    list.append(item);
  }
}
function field(label,type,n,v,attrs={}){
  const l=node('label','',label),i=node('input');
  i.type=type;i.name=n;i.value=v;
  for(const [k,v] of Object.entries(attrs))i.setAttribute(k,v);
  l.append(i);return l;
}
function check(label,name,checked){
  const l=node('label','check'),i=node('input');i.type='checkbox';i.name=name;i.checked=checked;l.append(i,node('span','',label));return l;
}
function serviceForm(s){
  const f=node('form','stack service-edit'),row=node('div','fields'),b=node('button','secondary small',s?'Salvar serviço':'Adicionar serviço');
  f.append(field(s?'Nome do serviço':'Novo serviço','text','name',s?.name??'',{required:'',maxlength:'70'}));
  row.append(field('Preço (R$)','number','price',s?(s.cents/100).toFixed(2):'',{required:'',min:'0',max:'99999.99',step:'0.01'}),
    field('Duração (minutos)','number','minutes',s?.minutes??60,{required:'',min:'15',max:'180',step:'15'}));
  f.append(row,check('Mostrar para clientes','active',s?!!s.active:true),b); b.type='submit';
  f.onsubmit=async e=>{
    e.preventDefault();b.disabled=true;
    const d=new FormData(f);
    try{await action('service',{id:s?.id??null,name:d.get('name'),minutes:Number(d.get('minutes')),
      cents:Math.round(Number(d.get('price'))*100),active:d.has('active')},'Serviços atualizados.',true)}
    catch(err){if(err.status===401)loginView(true);notify(err.message,true)}finally{b.disabled=false}
  };
  return f;
}
function barberForm(person){
  const f=node('form','stack inlineform barber-edit'),row=node('div','fields'),b=node('button','secondary small','Salvar barbeiro');
  f.append(node('strong','', 'Barbeiro #'+person.id));
  row.append(field('Nome','text','name',person.name,{required:'',maxlength:'60'}),check('Ativo para novos agendamentos','active',!!person.active));
  f.append(row,b); b.type='submit';
  f.onsubmit=async e=>{
    e.preventDefault();b.disabled=true;
    const d=new FormData(f);
    try{await action('barber',{id:person.id,name:d.get('name'),active:d.has('active')},'Barbeiro atualizado.',true)}
    catch(err){if(err.status===401)loginView(true);notify(err.message,true)}finally{b.disabled=false}
  };
  return f;
}
function updateComboPreview(){
  const preview=$('combo-preview'); if(!preview)return;
  const chosen=comboCatalog.filter(item=>comboSelected.has(item.id));
  if(chosen.length<2){preview.textContent='Selecione pelo menos dois serviços.';return}
  const totalMinutes=chosen.reduce((sum,item)=>sum+item.minutes,0);
  const totalCents=chosen.reduce((sum,item)=>sum+item.cents,0);
  const type=$('combo-discount-type')?.value||'';
  const raw=Number($('combo-discount-value')?.value||0);
  let cents=totalCents;
  if(type==='percent'&&Number.isFinite(raw))cents=Math.round(totalCents*(100-Math.max(0,Math.min(100,raw)))/100);
  else if(type==='cents'&&Number.isFinite(raw))cents=Math.max(0,totalCents-Math.round(raw*100));
  preview.textContent='Duração: '+totalMinutes+' min · Preço: '+fmtMoney(cents)+(cents!==totalCents?' (antes '+fmtMoney(totalCents)+')':'');
}
function resetComboSelection(){
  comboSelected.clear();
  for(const input of $('combo-services').querySelectorAll('input[type=checkbox]'))input.checked=false;
  updateComboPreview();
}
const weekdays=['Domingo','Segunda','Terça','Quarta','Quinta','Sexta','Sábado'];
function renderSettings(a){
  renderPart('reminders',[a.reminderChannels,a.shop.reminder_channel],()=>{
    const rc=$('reminder-channel');
    for(const option of rc.options)option.disabled=option.value!=='none'&&!a.reminderChannels.includes(option.value);
    rc.value=a.reminderChannels.includes(a.shop.reminder_channel)?a.shop.reminder_channel:'none';
    $('reminders-config').textContent=a.reminderChannels.length
      ?'Só é possível selecionar canais já configurados. O WhatsApp oficial pode cobrar por envio.'
      :'Nenhum canal foi configurado ainda. Veja as instruções de ativação no pacote; o botão de calendário e o resumo manual do WhatsApp continuam disponíveis.';
  });
  renderPart('shop',[a.shop.name,a.shop.address,a.shop.whatsapp],()=>{
    $('shop-title').textContent=a.shop.name;
    const f=$('shop-form');
    for(const k of ['name','address','whatsapp'])value(f,k).value=a.shop[k];
    $('share-url').value=location.origin+'/';
    $('greeting').value='Olá! Para ver os serviços e reservar um horário na '+a.shop.name+', acesse: '+$('share-url').value;
  });
  const services=Array.isArray(a.services)?a.services:[];
  renderPart('services',services,()=>{
    const list=$('admin-services');list.replaceChildren(...services.map(serviceForm),serviceForm(null));
    const select=$('manual-service'), previous=select.value, active=services.filter(s=>s.active);
    select.replaceChildren(...active.map(s=>{
      const o=node('option','',s.name+' · '+fmtMoney(s.cents));o.value=s.id;return o
    }));
    if(active.some(s=>String(s.id)===previous))select.value=previous;
  });
  comboCatalog=services.filter(s=>s.active);
  for(const id of [...comboSelected])if(!comboCatalog.some(s=>s.id===id))comboSelected.delete(id);
  renderPart('comboServices',comboCatalog,()=>{
    const box=$('combo-services');
    box.replaceChildren(...comboCatalog.map(s=>{
      const label=node('label','check'),input=node('input'),text=node('span','',s.name+' · '+fmtMoney(s.cents)+' · '+s.minutes+' min');
      input.type='checkbox'; input.value=String(s.id);
      input.checked=comboSelected.has(s.id);
      input.onchange=()=>{if(input.checked)comboSelected.add(s.id);else comboSelected.delete(s.id);updateComboPreview()};
      label.append(input,text); return label;
    }));
    updateComboPreview();
  });
  renderPart('hours',[a.hours,a.barber],()=>{
    $('hour-fields').replaceChildren(...(a.hours||[]).map(h=>{
      const d=node('div','hours-row'),n=h.weekday,x=node('div','fields');
      d.append(check(weekdays[n]+' · aberto','open'+n,!!h.opened));
      x.append(field('Início','time','start'+n,fmtTime(h.start_min),{required:''}),
        field(h.end_min===1440?'Fim (00:00 representa meia-noite)':'Fim','time','end'+n,h.end_min===1440?'00:00':fmtTime(h.end_min),{required:''}),
        field('Início da pausa','time','bs'+n,h.break_start==null?'':fmtTime(h.break_start)),
        field('Fim da pausa','time','be'+n,h.break_end==null?'':h.break_end===1440?'00:00':fmtTime(h.break_end)));
      d.append(x);return d;
    }));
    const note=$('hours-barber-note');
    if(note)note.textContent=a.barber?'Editando o expediente do barbeiro filtrado.':'Editando o expediente do barbeiro principal.';
  });
}
for(const [id,target] of [['copy-link','share-url'],['copy-greeting','greeting']]){
  $(id).onclick=async()=>{
    try{await navigator.clipboard.writeText($(target).value);notify('Copiado.')}
    catch{$(target).focus();$(target).select();notify('Texto selecionado. Use a opção Copiar do seu aparelho.')}
  };
}
async function pick(day){
  const serial=++navigation;
  pendingDay=day||undefined;
  if(snapshot)$('day').value=snapshot.day;
  if(!pendingDay){revision++;$('bookings').setAttribute('aria-busy','false');return}
  $('bookings').setAttribute('aria-busy','true');
  try{await adminData(day)}
  catch(e){if(serial===navigation)notify(e.message,true)}
  finally{
    if(serial===navigation){
      pendingDay=undefined;
      $('bookings').setAttribute('aria-busy','false');
    }
  }
}
$('day').onchange=()=>pick($('day').value);
$('day-prev').onclick=()=>pick(addDay(pendingDay||$('day').value,view==='week'?-7:-1));
$('day-next').onclick=()=>pick(addDay(pendingDay||$('day').value,view==='week'?7:1));
$('barber-filter').onchange=()=>{barberFilter=$('barber-filter').value||'';pick($('day').value)};
function setView(next){
  view=next;
  $('view-day').setAttribute('aria-pressed',String(view==='day'));
  $('view-week').setAttribute('aria-pressed',String(view==='week'));
  updateExportLink();
}
$('view-day').onclick=()=>{if(view!=='day'){setView('day');pick($('day').value)}};
$('view-week').onclick=()=>{if(view!=='week'){setView('week');pick($('day').value)}};
$('refresh').onclick=async()=>{
  if(pendingDay)return;
  try{
    if(await adminData($('day').value,needsSettingsRefresh)&&refreshWarning){
      refreshWarning=false;
      notify('Agenda atualizada.');
    }
  }catch(e){notify(e.message,true)}
};
$('block-preset').onchange=()=>{
  const f=$('block'),preset=$('block-preset').value,start=value(f,'start'),end=value(f,'end'),reason=value(f,'name');
  if(preset==='lunch'){start.value='12:00';end.value='13:00';reason.placeholder='Almoço'}
  else if(preset==='off'){start.value='09:00';end.value='18:00';reason.placeholder='Folga'}
  else reason.placeholder='Ex.: compromisso';
};
$('combo-discount-type').onchange=updateComboPreview;
$('combo-discount-value').oninput=updateComboPreview;
$('move-close').onclick=()=>$('move-dialog').close();
$('logout').onclick=async()=>{
  try{await api('/api/admin/logout',{});revision++;navigation++;pendingDay=undefined;snapshot=null;needsSettingsRefresh=false;refreshWarning=false;view='day';barberFilter='';comboSelected.clear();renderedSettings.clear();$('bookings').setAttribute('aria-busy','false');$('bookings').replaceChildren();$('login-form').reset();loginView(true);notify('')}
  catch(e){notify(e.message,true)}
};
doForm('login-form',async(f,d)=>{await api('/api/admin/login',{key:d.get('key')});f.reset();await adminData(null,true);notify('')});
doForm('reminders-form',async(f,d)=>await action('reminders',{channel:d.get('channel')},'Preferência de lembretes salva.',true));
doForm('shop-form',async(f,d)=>await action('shop',Object.fromEntries(d),'Dados salvos.',true));
doForm('manual',async(f,d)=>{
  const barber=d.get('barber');
  await action('create',{day:writeDay(),start:minute(d.get('time')),serviceId:Number(d.get('service')),
    name:d.get('name'),phone:d.get('phone'),payment:d.get('payment'),...(barber?{barberId:Number(barber)}:{})},'Encaixe lançado.');
  f.reset();
});
doForm('block',async(f,d)=>{
  const barber=d.get('barber');
  await action('block',{day:writeDay(),start:minute(d.get('start')),end:d.get('end')==='00:00'?1440:minute(d.get('end')),
    name:d.get('name'),preset:d.get('preset')||'block',...(barber==='all'?{barberId:'all'}:barber?{barberId:Number(barber)}:{})},'Período bloqueado.');
  f.reset();
});
doForm('barber-form',async(f,d)=>{await action('barber',{id:null,name:d.get('name'),active:true},'Barbeiro adicionado.',true);f.reset()});
doForm('combo-form',async(f,d)=>{
  const type=d.get('discountType')||'';
  const raw=Number(d.get('discountValue')||0);
  const discountValue=type==='cents'?Math.round(raw*100):type==='percent'?raw:0;
  await action('combo',{name:d.get('name'),serviceIds:[...comboSelected],discountType:type,discountValue},'Combo criado no catálogo.',true);
  f.reset();resetComboSelection();
});
doForm('hours',async(f,d)=>{
  const hours=weekdays.map((_,n)=>({weekday:n,opened:d.has('open'+n),start:d.get('start'+n),
    end:d.get('end'+n)==='00:00'?'24:00':d.get('end'+n),
    breakStart:d.get('bs'+n),breakEnd:d.get('be'+n)==='00:00'?'24:00':d.get('be'+n)}));
  await action('hours',{hours,barberId:snapshot?.barber||1},'Expediente atualizado.',true);
});
doForm('move-form',async(f,d)=>{
  message($('move-error'),'');
  await action('move',{id:moveId,version:moveVersion,day:d.get('day'),start:minute(d.get('time'))},'Reserva remarcada para '+fmtDay(d.get('day'))+' às '+d.get('time')+'.');
  $('move-dialog').close();
},(s,e)=>message($('move-error'),s,e));
try{
  const s=await api('/api/admin/session');
  if(s.signedIn)await adminData(null,true);else loginView(true);
}catch(e){loginView(true);notify(e.message,true)}
setInterval(()=>{
  if(!pendingDay&&!$('dashboard').hidden&&!document.hidden&&!$('move-dialog').open) adminData($('day').value,false,true);
},15000);
