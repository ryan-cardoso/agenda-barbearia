import {$,node,btn,api,message,fmtMoney,fmtTime,fmtDay,addDay,paymentNames,minute} from './shared.mjs';
const reminderNames={pending:'Lembrete agendado',sending:'Enviando lembrete',sent:'Lembrete aceito pelo serviço',failed:'Lembrete não confirmado',skipped:'Lembrete não enviado',cancelled:'Lembrete cancelado'};
const notify=(s,isErr=false)=>message($('admin-message'),s,isErr);
let snapshot, revision=0, moveId, moveVersion, needsSettingsRefresh=false, refreshWarning=false;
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
async function adminData(day,full=false,quiet=false){
  const rev=++revision;
  try{
    const out=await api('/api/admin/data'+(day?'?day='+encodeURIComponent(day):''));
    if(rev!==revision)return false;
    const changed=out.day!==snapshot?.day||JSON.stringify(out.bookings)!==JSON.stringify(snapshot?.bookings);
    snapshot=out; $('day').value=out.day;
    $('received').textContent=fmtMoney(out.received);
    $('receivable').textContent=fmtMoney(out.receivable);
    if(changed||full)renderBookings(out.bookings);
    if(full){renderSettings(out);loginView(false);needsSettingsRefresh=false}
    return true;
  }catch(e){
    if(rev!==revision)return false;
    if(e.status===401)loginView(true);
    if(!quiet)throw e;
  }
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
function renderBookings(items){
  const list=$('bookings');list.replaceChildren();
  if(!items.length){list.append(node('li','muted','Nenhum agendamento ou bloqueio neste dia.'));return}
  for(const b of items){
    const item=node('li'),head=node('div','agenda-head'),badge=b.status==='cancelled'?'Cancelado':b.kind==='block'?'Bloqueado':b.received?'Recebido':'A receber';
    head.append(node('strong','',fmtTime(b.start_min)+' – '+fmtTime(b.end_min)+' · '+b.service_name),node('span','badge',badge)); item.append(head);
    if(b.kind==='booking'){
      item.append(node('p','',b.customer+(b.phone?' · '+b.phone:'')));
      item.append(node('p','helper',fmtMoney(b.cents)+' · '+paymentNames[b.payment]));
      if(reminderNames[b.reminder_state])item.append(node('p','helper',reminderNames[b.reminder_state]));
    }
    if(b.status==='active'){
      const actions=node('div','actions');
      if(b.kind==='booking'){
        actions.append(btn(b.received?'Voltar para a receber':'Marcar como recebido','secondary small',
          clickAction('Pagamento atualizado.',{id:b.id,received:!b.received},'received')));
        actions.append(btn('Remarcar','secondary small',()=>{
          moveId=b.id; moveVersion=b.reminder_version; const f=$('move-form');
          $('move-description').textContent=b.customer+' · '+b.service_name+' · '+fmtDay(b.day)+' às '+fmtTime(b.start_min);
          dateMin(value(f,'day'),snapshot.today);value(f,'day').value=b.day;value(f,'time').value=fmtTime(b.start_min);
          message($('move-error'),'');$('move-dialog').showModal();
        }));
      }
      actions.append(btn(b.kind==='block'?'Liberar período':'Cancelar reserva','secondary small',async e=>{
        if(!window.confirm(b.kind==='block'?'Liberar este período?':'Cancelar a reserva? O horário volta a ficar livre.'))return;
        await clickAction('Horário liberado.',{id:b.id},'cancel')(e);
      }));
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
  renderPart('services',a.services,()=>{
    const list=$('admin-services');list.replaceChildren(...a.services.map(serviceForm),serviceForm(null));
    const select=$('manual-service'), previous=select.value, active=a.services.filter(s=>s.active);
    select.replaceChildren(...active.map(s=>{
      const o=node('option','',s.name+' · '+fmtMoney(s.cents));o.value=s.id;return o
    }));
    if(active.some(s=>String(s.id)===previous))select.value=previous;
  });
  renderPart('hours',a.hours,()=>{
    $('hour-fields').replaceChildren(...a.hours.map(h=>{
      const d=node('div','hours-row'),n=h.weekday,x=node('div','fields');
      d.append(check(weekdays[n]+' · aberto','open'+n,!!h.opened));
      x.append(field('Início','time','start'+n,fmtTime(h.start_min),{required:''}),
        field(h.end_min===1440?'Fim (00:00 representa meia-noite)':'Fim','time','end'+n,h.end_min===1440?'00:00':fmtTime(h.end_min),{required:''}),
        field('Início da pausa','time','bs'+n,h.break_start==null?'':fmtTime(h.break_start)),
        field('Fim da pausa','time','be'+n,h.break_end==null?'':h.break_end===1440?'00:00':fmtTime(h.break_end)));
      d.append(x);return d;
    }));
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
$('day-prev').onclick=()=>pick(addDay(pendingDay||$('day').value,-1));
$('day-next').onclick=()=>pick(addDay(pendingDay||$('day').value,1));
$('refresh').onclick=async()=>{
  if(pendingDay)return;
  try{
    if(await adminData($('day').value,needsSettingsRefresh)&&refreshWarning){
      refreshWarning=false;
      notify('Agenda atualizada.');
    }
  }catch(e){notify(e.message,true)}
};
$('move-close').onclick=()=>$('move-dialog').close();
$('logout').onclick=async()=>{
  try{await api('/api/admin/logout',{});revision++;navigation++;pendingDay=undefined;snapshot=null;needsSettingsRefresh=false;refreshWarning=false;$('bookings').setAttribute('aria-busy','false');$('bookings').replaceChildren();$('login-form').reset();loginView(true);notify('')}
  catch(e){notify(e.message,true)}
};
doForm('login-form',async(f,d)=>{await api('/api/admin/login',{key:d.get('key')});f.reset();await adminData(null,true);notify('')});
doForm('reminders-form',async(f,d)=>await action('reminders',{channel:d.get('channel')},'Preferência de lembretes salva.',true));
doForm('shop-form',async(f,d)=>await action('shop',Object.fromEntries(d),'Dados salvos.',true));
doForm('manual',async(f,d)=>{await action('create',{day:writeDay(),start:minute(d.get('time')),serviceId:Number(d.get('service')),
  name:d.get('name'),phone:d.get('phone'),payment:d.get('payment')},'Encaixe lançado.');f.reset()});
doForm('block',async(f,d)=>{await action('block',{day:writeDay(),start:minute(d.get('start')),end:d.get('end')==='00:00'?1440:minute(d.get('end')),name:d.get('name')},'Período bloqueado.');f.reset()});
doForm('hours',async(f,d)=>{
  const hours=weekdays.map((_,n)=>({weekday:n,opened:d.has('open'+n),start:d.get('start'+n),
    end:d.get('end'+n)==='00:00'?'24:00':d.get('end'+n),
    breakStart:d.get('bs'+n),breakEnd:d.get('be'+n)==='00:00'?'24:00':d.get('be'+n)}));
  await action('hours',{hours},'Expediente atualizado.',true);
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
