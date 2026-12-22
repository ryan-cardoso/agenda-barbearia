import {$,node,api,message,fmtMoney,fmtTime,fmtDay} from './shared.mjs';
const statusNames={active:'Ativa',cancelled:'Cancelada',completed:'Concluída',no_show:'Não compareceu'};
let current=null, lookupCode='', lookupPhone='', busy=false;
const longDay=d=>fmtDay(d,{weekday:'long',day:'numeric',month:'long',year:'numeric'});
function summaryRows(box,rows){
  const list=node('dl','summary-list');
  for(const [label,value] of rows){
    const row=node('div'); row.append(node('dt','',label),node('dd','',value)); list.append(row);
  }
  box.replaceChildren(list);
}
function render(b,{justCancelled=false}={}){
  current=b;
  $('result').hidden=false;
  $('booking-code').textContent=b.code;
  $('booking-title').textContent='Reserva '+(b.name||'');
  const badge=$('booking-status');
  badge.textContent=statusNames[b.status]||b.status;
  badge.setAttribute('class','badge status-'+(b.status||''));
  const duration=b.end-b.start;
  summaryRows($('booking-summary'),[
    ['Cliente',b.name||'—'],
    ['Serviço',b.service],
    ['Barbeiro',b.barber||'—'],
    ['Data e hora',longDay(b.day)+' às '+fmtTime(b.start)+' — '+fmtTime(b.end)],
    ['Duração',duration+' min'],
    ['Preço',fmtMoney(b.cents)]
  ]);
  const active=b.status==='active';
  $('cancel-area').hidden=!active;
  $('cancel-booking').disabled=!active;
  $('cancel-booking').hidden=!active;
  if(justCancelled)message($('cancel-message'),'Reserva cancelada. O horário foi liberado na agenda e os lembretes pendentes foram cancelados.');
  else if(b.status==='cancelled')message($('cancel-message'),'Esta reserva está cancelada e o horário está livre.');
  else if(b.status==='completed')message($('cancel-message'),'Esta reserva já foi concluída.');
  else if(b.status==='no_show')message($('cancel-message'),'Esta reserva foi marcada como não comparecimento.');
  else message($('cancel-message'),'');
  if(justCancelled&&$('result').scrollIntoView)$('result').scrollIntoView({block:'start'});
}
$('lookup-form').addEventListener('submit',async e=>{
  e.preventDefault();
  if(busy)return;
  const form=e.currentTarget, f=new FormData(form), submit=e.submitter||form.querySelector('[type=submit]');
  const code=String(f.get('code')||'').trim(), phone=String(f.get('phone')||'').trim();
  if(!code||!phone){message($('lookup-error'),'Informe o código e o telefone da reserva.',true);return}
  busy=true;if(submit)submit.disabled=true;form.setAttribute('aria-busy','true');
  message($('lookup-error'),'');message($('cancel-message'),'');
  try{
    const out=await api('/api/booking/lookup',{code,phone});
    lookupCode=code;lookupPhone=phone;
    current=null;
    render(out.booking);
  }catch(err){
    current=null;$('result').hidden=true;
    message($('lookup-error'),err.message,true);
  }finally{busy=false;if(submit)submit.disabled=false;form.setAttribute('aria-busy','false')}
});
$('cancel-booking').addEventListener('click',async e=>{
  if(busy||!current||current.status!=='active')return;
  const button=e.currentTarget;
  busy=true;button.disabled=true;button.setAttribute('aria-busy','true');
  message($('cancel-message'),'');
  try{
    const out=await api('/api/booking/cancel',{code:lookupCode,phone:lookupPhone});
    render(out.booking,{justCancelled:true});
  }catch(err){
    message($('cancel-message'),err.message,true);
  }finally{busy=false;button.disabled=false;button.setAttribute('aria-busy','false')}
});
