import {clock} from './time.mjs';
const enc = new TextEncoder();
const hour = 3600_000;
const grace = 12*60_000;
export const bookingTime = (day,start)=> Date.parse(day+'T00:00:00-03:00')+start*60_000;
export const reminderAt = (day,start,now=Date.now())=>{
  const due=bookingTime(day,start)-hour;
  // Uma reserva feita exatamente 60 min antes ainda está no prazo.
  return Number.isFinite(due)&&due>=now ? due : null;
};
function emailUrl(v){
  try{
    const u=new URL(v);
    return u.protocol==='https:'&&u.host==='script.google.com'&&u.username===''&&u.password===''&&
      /^\/macros\/s\/[\w-]+\/exec$/.test(u.pathname)&&!u.search&&!u.hash?u.href:null;
  }catch{return null}
}
export function emailAddress(value) {
  if (typeof value !== 'string' || value.length > 160 || /[\s\u0000-\u001f\u007f]/.test(value)) return null;
  const parts = value.split('@');
  if (parts.length !== 2) return null;
  const [local, domain] = parts;
  // Mantém a sintaxe simples do formulário, incluindo endereços com + e subdomínios.
  if (!local || local.length > 64 || !/^[A-Za-z0-9!#$%&'*+\/=?^_{}|~.-]+$/.test(local) ||
      local.startsWith('.') || local.endsWith('.') || local.includes('..')) return null;
  const labels = domain.split('.');
  if (labels.length < 2 || !labels.every(label => /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(label))) return null;
  return value;
}
export const waNumber=v=>typeof v==='string'&&/^(?:55)?[1-9]\d\d{8,9}$/.test(v)?(v.length<12?'55'+v:v):null;
export function configuredChannels(env){
  const out=[];
  if(emailUrl(env.REMINDER_EMAIL_URL)&&typeof env.REMINDER_EMAIL_SECRET==='string'&&env.REMINDER_EMAIL_SECRET.length>=24)out.push('email');
  if(env.REMINDER_WHATSAPP_ENABLED==='true'&&/^\d{5,30}$/.test(env.WHATSAPP_PHONE_NUMBER_ID||'')&&
    typeof env.WHATSAPP_ACCESS_TOKEN==='string'&&env.WHATSAPP_ACCESS_TOKEN.length>=24&&
    /^[a-z][a-z0-9_]{2,127}$/.test(env.WHATSAPP_TEMPLATE_NAME||'')&&/^v\d+\.\d+$/.test(env.WHATSAPP_API_VERSION||''))out.push('whatsapp');
  return out;
}
export class ReminderChannelChanged extends Error {}
export function chooseReminder(b,channel,env,phone,day,start,now=Date.now()){
  if(!b||!configuredChannels(env).includes(channel))return {channel:'none',email:null,due:null,state:'none',consent:null};
  if(b.channel!==channel)throw new ReminderChannelChanged('O canal de lembrete mudou. Escolha o horário novamente e confira a nova opção.');
  if(b.consent!==true)throw new Error('Confirme a opção de lembrete ou reserve sem lembrete.');
  const email=channel==='email'?emailAddress(typeof b.email==='string'?b.email.trim():''):null;
  if(channel==='email'&&!email)throw new Error('Informe um e-mail válido ou desmarque o lembrete.');
  if(channel==='whatsapp'&&!waNumber(phone))throw new Error('Informe um telefone brasileiro válido ou desmarque o lembrete.');
  const due=reminderAt(day,start,now);
  return {channel,email,due,state:due?'pending':'skipped',consent:now};
}
const dateLabel=d=>d.split('-').reverse().join('/');
async function signature(secret,text){
  const key=await crypto.subtle.importKey('raw',enc.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  return [...new Uint8Array(await crypto.subtle.sign('HMAC',key,enc.encode(text)))].map(x=>x.toString(16).padStart(2,'0')).join('');
}
export async function sendReminder(env,b,send=fetch,now=Date.now()){
  const hourText=clock(b.start_min),dateText=dateLabel(b.day);
  if(b.reminder_channel==='email'){
    // Registros anteriores podem ter sido salvos com a validação antiga.
    const to=emailAddress(b.reminder_email);
    if(!to)throw new Error('recipient');
    const msg={
      id:b.id+'-'+b.reminder_version,
      to,
      subject:'Lembrete: seu horário na '+b.shop_name,
      text:'Olá, '+b.customer+'! Seu horário de '+b.service_name+' na '+b.shop_name+' está marcado para '+dateText+', às '+hourText+' (horário da Bahia).'
    };
    const data=JSON.stringify(msg),ts=String(Math.floor(now/1000));
    const r=await send(emailUrl(env.REMINDER_EMAIL_URL),{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({ts,data,sig:await signature(env.REMINDER_EMAIL_SECRET,ts+'.'+data)}),signal:AbortSignal.timeout(16000)});
    if(!r.ok)throw new Error('provider');
    const ok=await r.json();
    if(ok?.ok!==true)throw new Error('provider');
  }else if(b.reminder_channel==='whatsapp'){
    const to=waNumber(b.phone);
    if(!to)throw new Error('recipient');
    const r=await send('https://graph.facebook.com/'+env.WHATSAPP_API_VERSION+'/'+env.WHATSAPP_PHONE_NUMBER_ID+'/messages',{
      method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+env.WHATSAPP_ACCESS_TOKEN},
      body:JSON.stringify({messaging_product:'whatsapp',to,type:'template',template:{name:env.WHATSAPP_TEMPLATE_NAME,
        language:{code:'pt_BR'},components:[{type:'body',parameters:[b.customer,b.service_name,b.shop_name,dateText,hourText].map(text=>({type:'text',text}))}]}}),
      signal:AbortSignal.timeout(16000)});
    if(!r.ok)throw new Error('provider');
    const v=await r.json(); if(!v?.messages?.[0]?.id)throw new Error('provider');
  }else throw new Error('channel');
}
const stmt=(db,sql,...a)=>db.prepare(sql).bind(...a);
export async function processReminders(env,{now,send=fetch,clock=now===undefined?Date.now:()=>now}={}){
  // A seleção só enumera candidatos; cada nova tentativa usa o relógio no momento da disputa.
  const started=now??clock();
  const channels=configuredChannels(env);
  if(!channels.length)return {sent:0,failed:0};
  const db=env.DB,shop=await stmt(db,'SELECT name,reminder_channel FROM shop WHERE id=1').first();
  if(!shop||!channels.includes(shop.reminder_channel))return {sent:0,failed:0};
  const channel=shop.reminder_channel;
  await db.batch([
    stmt(db,"UPDATE bookings SET reminder_state='skipped' WHERE status='active' AND reminder_state='pending' AND reminder_channel=? AND reminder_at < ?",channel,started-grace),
    stmt(db,"UPDATE bookings SET reminder_state='failed' WHERE reminder_state='sending' AND reminder_claimed_at < ?",started-3*60_000)
  ]);
  const candidates=(await stmt(db,"SELECT id,reminder_version FROM bookings WHERE status='active' AND reminder_state='pending' AND reminder_channel=? AND reminder_at BETWEEN ? AND ? ORDER BY reminder_at LIMIT 24",channel,started-grace,started).all()).results;
  let sent=0,failed=0;
  for(const c of candidates){
    const claimedAt=clock();
    const claimed=await stmt(db,`UPDATE bookings SET reminder_state='sending',reminder_claimed_at=?
      WHERE id=? AND status='active' AND reminder_channel=? AND reminder_state='pending' AND reminder_version=?
      AND reminder_at BETWEEN ? AND ? AND EXISTS (SELECT 1 FROM shop WHERE id=1 AND reminder_channel=?) RETURNING id`,
      claimedAt,c.id,channel,c.reminder_version,claimedAt-grace,claimedAt,channel).first();
    if(!claimed){
      await stmt(db,`UPDATE bookings SET reminder_state='skipped'
        WHERE id=? AND status='active' AND reminder_channel=? AND reminder_state='pending' AND reminder_version=? AND reminder_at < ?`,
        c.id,channel,c.reminder_version,claimedAt-grace).run();
      continue;
    }
    const b=await stmt(db,`SELECT b.*,s.name AS shop_name FROM bookings b
      JOIN shop s ON s.id=1 AND s.reminder_channel=b.reminder_channel
      WHERE b.id=? AND b.status='active' AND b.reminder_state='sending' AND b.reminder_version=?`,c.id,c.reminder_version).first();
    if(!b)continue;
    const dispatchAt=clock();
    if(b.reminder_at<dispatchAt-grace){
      await stmt(db,"UPDATE bookings SET reminder_state='skipped' WHERE id=? AND reminder_state='sending' AND reminder_version=?",
        b.id,c.reminder_version).run();
      continue;
    }
    let ok=false;
    try{await sendReminder(env,b,send,dispatchAt);ok=true;sent++}catch{failed++}
    const confirmedAt=ok?Math.max(dispatchAt,clock()):null;
    await stmt(db,"UPDATE bookings SET reminder_state=?,reminder_sent_at=? WHERE id=? AND reminder_state='sending' AND reminder_version=?",
      ok?'sent':'failed',confirmedAt,b.id,c.reminder_version).run();
  }
  return {sent,failed};
}
