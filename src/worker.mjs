import {configuredChannels,chooseReminder,reminderAt,processReminders,ReminderChannelChanged} from './reminders.mjs';
import {today,validDay,addDays,weekday,minute,fits,upcoming,overlaps} from './time.mjs';
const apiHeaders = {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
const pageHeaders = {
  'Content-Security-Policy':"default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY'
};
const labels = Object.freeze({pix:'Pix',cash:'Dinheiro',card:'Cartão',pending:'A combinar'});
const codeAlphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const te = new TextEncoder();
const hx = a => [...new Uint8Array(a)].map(v=>v.toString(16).padStart(2,'0')).join('');
const json = (v,status=200,headers={})=>new Response(JSON.stringify(v),{status,headers:{...apiHeaders,...headers}});
class Problem extends Error { constructor(status,msg,code){super(msg); this.status=status; this.code=code} }
const bad = (msg,status=400,code)=>{throw new Problem(status,msg,code)};
const stmt=(db,sql,...a)=>db.prepare(sql).bind(...a);
const rows=async (db,sql,...a)=>(await stmt(db,sql,...a).all()).results;
const one=(db,sql,...a)=>stmt(db,sql,...a).first();
const run=(db,sql,...a)=>stmt(db,sql,...a).run();
const int = (x,l,h)=>typeof x==='number' && Number.isInteger(x) && x>=l && x<=h;
const line = (x,max)=>typeof x==='string' ? x.trim().replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,max+1) : '';
const phoneDigits=x=>typeof x==='string'?x.replace(/\D/g,''):'';
const has=(o,k)=>Object.hasOwn(o,k);
const demoKey='piloto-local-chave-de-teste-2026';
const keyOk=env=>typeof env.ADMIN_KEY==='string' && env.ADMIN_KEY.length>=24 &&
  (env.ADMIN_KEY!==demoKey || env.ALLOW_DEMO_KEY==='true');
const trustProxy=env=>{const v=env?.TRUST_PROXY;return v===true||v===1||(typeof v==='string'&&['true','1'].includes(v.trim().toLowerCase()))};
const eq=(a,b)=>{
  if(a.length!==b.length)return false;
  let n=0; for(let i=0;i<a.length;i++) n|=a.charCodeAt(i)^b.charCodeAt(i);
  return n===0;
};
async function sign(key,s) {
  const k=await crypto.subtle.importKey('raw',te.encode(key),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  return hx(await crypto.subtle.sign('HMAC',k,te.encode(s)));
}
async function signedIn(request,env) {
  if(!keyOk(env)) return false;
  const value=request.headers.get('cookie')?.match(/(?:^|;\s*)barber_session=([^;]*)/)?.[1];
  if(!value || !/^\d{10}\.[\da-f-]{36}\.[\da-f]{64}$/.test(value)) return false;
  const [exp,nonce,sig]=value.split('.');
  return Number(exp)>Date.now()/1000 && eq(sig,await sign(env.ADMIN_KEY,'session:'+exp+'.'+nonce));
}
export function bookingCode(rand=crypto){
  const bytes=rand.getRandomValues(new Uint8Array(8));
  let s=''; for(const b of bytes)s+=codeAlphabet[b & 31];
  return 'BRB-'+s.slice(0,4)+'-'+s.slice(4);
}
function headerToken(req,name){
  const raw=req.headers.get(name);
  if(!raw)return '';
  return raw.split(',')[0].trim();
}
function validOrigin(s){
  try{
    const u=new URL(s);
    return (u.protocol==='http:'||u.protocol==='https:') && u.username==='' && u.password==='' &&
      u.pathname==='/' && !u.search && !u.hash;
  }catch{return false}
}
function effectiveOrigin(req,url,env){
  if(typeof env.PUBLIC_ORIGIN==='string' && validOrigin(env.PUBLIC_ORIGIN.trim()))
    return new URL(env.PUBLIC_ORIGIN.trim()).origin;
  // Cabeçalhos de proxy só valem com TRUST_PROXY explícito; sem isso, um cliente
  // local poderia forjar origem/HTTPS ou trocar o IP usado no rate limit.
  if(!trustProxy(env)) return url.origin;
  const proto=headerToken(req,'x-forwarded-proto').toLowerCase();
  const host=headerToken(req,'x-forwarded-host');
  const useProto=proto==='https'||proto==='http'?proto+':':url.protocol;
  const useHost=/^(?:[a-z0-9.-]+|\[[0-9a-f:.]+\])(?::\d{1,5})?$/i.test(host||url.host)?(host||url.host):url.host;
  const candidate=useProto+'//'+useHost;
  return validOrigin(candidate)?new URL(candidate).origin:url.origin;
}
function sameOrigin(req,expected){
  const value=req.headers.get('origin');
  if(!value)return false;
  try{return new URL(value).origin===expected}catch{return false}
}
function cookie(req,val,age,env) {
  const origin=new URL(effectiveOrigin(req,new URL(req.url),env));
  const local=['127.0.0.1','localhost','[::1]'].includes(origin.hostname) && origin.protocol==='http:';
  return 'barber_session='+val+'; Path=/; Max-Age='+age+'; SameSite=Strict; HttpOnly'+(local?'':'; Secure');
}
async function bump(db,env,req,type,max,period){
  if(!keyOk(env)) bad('A agenda ainda não foi configurada pela barbearia.',503);
  const ip=req.headers.get('CF-Connecting-IP')||'unknown';
  const at=Math.floor(Date.now()/1000), until=(Math.floor(at/period)+1)*period;
  const key=await sign(env.ADMIN_KEY,'limit:'+type+':'+until+':'+ip);
  const rec=await one(db,`INSERT INTO rate_limits(key,hits,expires_at) VALUES (?,1,?)
    ON CONFLICT(key) DO UPDATE SET hits=hits+1 WHERE hits < ? RETURNING hits`,key,until,max);
  if(!rec) bad('Muitas tentativas. Aguarde um pouco e tente novamente.',429);
  if(rec.hits===1) await run(db,'DELETE FROM rate_limits WHERE expires_at < ?',at);
}
async function body(req) {
  if(!req.headers.get('content-type')?.toLowerCase().startsWith('application/json')) bad('Formato inválido.',415);
  if(Number(req.headers.get('content-length'))>8192) bad('Dados muito longos.',413);
  const stream=req.body?.getReader();
  if(!stream) bad('Dados inválidos.');
  const decoder=new TextDecoder(); let size=0, str='';
  while(true){
    const {done,value}=await stream.read(); if(done)break;
    size+=value.byteLength;
    if(size>8192){await stream.cancel().catch(()=>{});bad('Dados muito longos.',413)}
    str+=decoder.decode(value,{stream:true});
  }
  let out; try {out=JSON.parse(str+decoder.decode())} catch {bad('Dados inválidos.')}
  if(!out||typeof out!=='object'||Array.isArray(out))bad('Dados inválidos.');
  return out;
}
async function publicShop(db,env){
  const shop=await one(db,'SELECT name,address,whatsapp,reminder_channel FROM shop WHERE id=1');
  if(!configuredChannels(env).includes(shop.reminder_channel))shop.reminder_channel='none';
  const services=await rows(db,'SELECT id,barber_id,name,minutes,cents FROM services WHERE active=1 ORDER BY id');
  const barbers=await rows(db,'SELECT id,name FROM barbers WHERE active=1 ORDER BY id');
  return {shop,services,barbers};
}
async function checkSlot(db,day,start,minutes,internal=false,barberId=1) {
  const now=today();
  if(!validDay(day)||!int(start,0,1439)||start+minutes>1440||!upcoming(day,start,now))
    bad('Escolha um horário futuro dentro dos próximos 28 dias.');
  const h=await one(db,'SELECT * FROM hours WHERE barber_id=? AND weekday=?',barberId,weekday(day));
  if(!fits(h,start,start+minutes) || (!internal && (start-h.start_min)%15!==0))
    bad('O serviço não cabe nesse horário. Escolha outro.',409,'slot_conflict');
}
async function availability(db,url){
  const serviceParam=url.searchParams.get('service')??url.searchParams.get('serviceId');
  const id=Number(serviceParam), from=url.searchParams.get('from'), now=today();
  if(!int(id,1,1e9)||!validDay(from)||from<now.day||from>addDays(now.day,28)) bad('Semana ou serviço inválido.');
  const service=await one(db,'SELECT minutes,barber_id FROM services WHERE id=? AND active=1',id);
  if(!service)bad('Esse serviço não está disponível.',404);
  const requested=url.searchParams.get('barber')??url.searchParams.get('barberId');
  if(requested!==null && !int(Number(requested),1,1e9))bad('Barbeiro inválido.');
  const barberId=requested!==null?Number(requested):service.barber_id;
  const barber=await one(db,'SELECT id FROM barbers WHERE id=? AND active=1',barberId);
  if(!barber)bad('Esse barbeiro não está disponível.',404);
  const [hours,busy]=await Promise.all([rows(db,'SELECT * FROM hours WHERE barber_id=?',barberId),
    rows(db,`SELECT day,start_min,end_min FROM bookings WHERE status='active' AND barber_id=? AND day BETWEEN ? AND ?`,barberId,from,addDays(from,6))]);
  const days=[];
  for(let i=0;i<7;i++){
    const day=addDays(from,i); if(day>addDays(now.day,28))break;
    const h=hours.find(x=>x.weekday===weekday(day)), slots=[];
    if(h?.opened) for(let start=h.start_min;start+service.minutes<=h.end_min;start+=15){
      const end=start+service.minutes;
      if(upcoming(day,start,now)&&fits(h,start,end)&&!busy.some(b=>b.day===day&&overlaps(start,end,b.start_min,b.end_min))) slots.push(start);
    }
    days.push({day,slots});
  }
  return {from,days,max: addDays(now.day,28),barberId};
}
function getBookingInput(b,internal=false) {
  const name=line(b.name,80), phone=phoneDigits(b.phone), payment=b.payment;
  if(name.length<2||name.length>80||(!internal && phone.length<10)||phone.length>15||
     (phone.length>0&&phone.length<10)||typeof payment!=='string'||!has(labels,payment))bad('Informe nome, telefone e forma de pagamento válidos.');
  if(!int(b.serviceId,1,1e9))bad('Selecione um serviço.');
  return {name,phone,payment,day:b.day,start:b.start};
}
async function book(db,b,env,internal=false){
  const v=getBookingInput(b,internal);
  const s=await one(db,'SELECT id,name,minutes,cents,barber_id FROM services WHERE id=? AND active=1',b.serviceId);
  if(!s)bad('Serviço indisponível.',409,'service_changed');
  if(!internal && ((b.quoteCents!==undefined && b.quoteCents!==s.cents) || (b.quoteMinutes!==undefined && b.quoteMinutes!==s.minutes)))
    bad('O serviço mudou. Confira o preço ou a duração e escolha um horário novamente.',409,'service_changed');
  let barberId=s.barber_id;
  if(b.barberId!==undefined && b.barberId!==null){
    if(!int(b.barberId,1,1e9))bad('Barbeiro inválido.');
    barberId=b.barberId;
  }
  const barber=await one(db,'SELECT id FROM barbers WHERE id=? AND active=1',barberId);
  if(!barber)bad('Esse barbeiro não está disponível.',404);
  await checkSlot(db,v.day,v.start,s.minutes,internal,barberId);
  const cfg=await one(db,'SELECT reminder_channel FROM shop WHERE id=1');
  let reminder;
  try{reminder=chooseReminder(internal?null:b.reminder,cfg.reminder_channel,env,v.phone,v.day,v.start)}
  catch(e){bad(e.message,e instanceof ReminderChannelChanged?409:400,e instanceof ReminderChannelChanged?'service_changed':undefined)}
  // Validate settings again inside the write to avoid using a stale schedule or service.
  let id,code,q;
  for(let attempt=0;attempt<6;attempt++){
    id=crypto.randomUUID(); code=bookingCode();
    try{
      q=await run(db,`INSERT INTO bookings(id,barber_id,code,day,start_min,end_min,kind,service_id,service_name,customer,phone,payment,cents,created_at,
        reminder_channel,reminder_email,reminder_at,reminder_state,reminder_consent_at)
      SELECT ?,?,?,?,?,?, 'booking',s.id,s.name,?,?,?,s.cents,?, ?,?,?,?,?
      FROM services s, hours h, barbers br WHERE s.id=? AND s.active=1 AND s.minutes=? AND
      s.cents=? AND br.id=? AND br.active=1 AND h.barber_id=? AND h.weekday=? AND h.opened=1 AND h.start_min<=? AND h.end_min>=? AND
      (h.break_start IS NULL OR h.break_start>=? OR h.break_end<=?) AND (?=1 OR (? - h.start_min)%15=0)
      AND (?='none' OR EXISTS (SELECT 1 FROM shop WHERE id=1 AND reminder_channel=?))`,
      id,barberId,code,v.day,v.start,v.start+s.minutes,v.name,v.phone,v.payment,Date.now(),reminder.channel,reminder.email,reminder.due,reminder.state,reminder.consent,
      s.id,s.minutes,s.cents,barberId,barberId,weekday(v.day),v.start,v.start+s.minutes,v.start+s.minutes,v.start,internal?1:0,v.start,reminder.channel,reminder.channel);
    }catch(e){
      if(/UNIQUE constraint failed: bookings\.code/i.test(String(e)))continue;
      throw e;
    }
    break;
  }
  if(!q?.meta.changes)bad('A agenda mudou. Escolha novamente.',409,'slot_conflict');
  const snapshot=await one(db,'SELECT service_name,cents FROM bookings WHERE id=?',id);
  const shop=await one(db,'SELECT name,address,whatsapp FROM shop WHERE id=1');
  const barberRow=await one(db,'SELECT name FROM barbers WHERE id=?',barberId);
  return {id,barberId,barberName:barberRow?.name||'',code,day:v.day,start:v.start,end:v.start+s.minutes,name:v.name,service:snapshot.service_name,cents:snapshot.cents,payment:v.payment,shop,reminder:{state:reminder.state,channel:reminder.channel}};
}
async function adminSnapshot(db,url,env){
  const now=today().day, day=url.searchParams.get('day')||now;
  if(!validDay(day))bad('Data inválida.');
  const barberParam=url.searchParams.get('barber');
  let barber=null;
  if(barberParam!==null){
    if(!int(Number(barberParam),1,1e9))bad('Barbeiro inválido.');
    barber=Number(barberParam);
  }
  const [shop,services,hours,bookings,barbers]=await Promise.all([
    one(db,'SELECT * FROM shop WHERE id=1'),rows(db,'SELECT * FROM services ORDER BY id'),
    rows(db,'SELECT * FROM hours WHERE barber_id=? ORDER BY weekday',barber??1),
    rows(db,`SELECT id,barber_id,code,day,start_min,end_min,kind,service_name,customer,phone,payment,cents,status,received,reminder_state,reminder_version
      FROM bookings WHERE day=?${barber!==null?' AND barber_id=?':''} ORDER BY start_min,created_at`,...(barber!==null?[day,barber]:[day])),
    rows(db,'SELECT * FROM barbers ORDER BY id')]);
  let received=0,receivable=0;
  for(const b of bookings) if(b.kind==='booking'&&b.status==='active') b.received?received+=b.cents:receivable+=b.cents;
  return {shop,services,hours,bookings,barbers,day,today:now,received,receivable,reminderChannels:configuredChannels(env)};
}
async function adminAction(db,req,path,env){
  const b=await body(req);
  if(path==='/api/admin/create')return json(await book(db,b,env,true),201);
  if(path==='/api/admin/shop'){
    const name=line(b.name,80), address=line(b.address,160), w=phoneDigits(b.whatsapp);
    if(name.length<2||name.length>80||address.length>160||(w&&!/^55\d{10,11}$/.test(w)))bad('Nome, endereço ou WhatsApp inválido. Inclua 55 e o DDD.');
    await run(db,'UPDATE shop SET name=?,address=?,whatsapp=? WHERE id=1',name,address,w);
  }else if(path==='/api/admin/reminders'){
    const c=b.channel;
    if(c!=='none'&&!configuredChannels(env).includes(c))bad('O canal ainda não foi configurado no servidor.',409);
    await db.batch([
      stmt(db,'UPDATE shop SET reminder_channel=? WHERE id=1',c),
      stmt(db,"UPDATE bookings SET reminder_state='cancelled',reminder_email=NULL,reminder_version=reminder_version+1 WHERE reminder_channel!=? AND reminder_state NOT IN ('none','cancelled','sent')",c)
    ]);
  }else if(path==='/api/admin/service'){
    const name=line(b.name,70);
    if(name.length<2||name.length>70||!int(b.minutes,15,180)||b.minutes%15||!int(b.cents,0,9999999)||
      typeof b.active!=='boolean'||(b.id!==null&&!int(b.id,1,1e9)))bad('Preencha nome, preço e duração em múltiplos de 15 minutos.');
    let barberId=b.barberId;
    if(barberId!==undefined){
      if(!int(barberId,1,1e9)||!(await one(db,'SELECT id FROM barbers WHERE id=?',barberId)))bad('Barbeiro não encontrado.',404);
    }
    if(b.id===null)await run(db,'INSERT INTO services(barber_id,name,minutes,cents,active) VALUES (?,?,?,?,?)',barberId??1,name,b.minutes,b.cents,+b.active);
    else if(!(await run(db,'UPDATE services SET name=?,minutes=?,cents=?,active=?,barber_id=COALESCE(?,barber_id) WHERE id=?',name,b.minutes,b.cents,+b.active,barberId??null,b.id)).meta.changes)bad('Serviço não encontrado.',404);
  }else if(path==='/api/admin/hours'){
    if(!Array.isArray(b.hours)||b.hours.length!==7||b.hours.some(h=>!h||typeof h!=='object')||new Set(b.hours.map(h=>h.weekday)).size!==7)bad('Preencha os sete dias.');
    const barberId=b.barberId===undefined?1:b.barberId;
    if(!int(barberId,1,1e9)||!(await one(db,'SELECT id FROM barbers WHERE id=?',barberId)))bad('Barbeiro não encontrado.',404);
    const updates=b.hours.map(h=>{
      const start=minute(h.start),end=minute(h.end),bs=h.breakStart===''?null:minute(h.breakStart),be=h.breakEnd===''?null:minute(h.breakEnd);
      if(!int(h.weekday,0,6)||typeof h.opened!=='boolean'||!int(start,0,1439)||!int(end,start+1,1440)||
        ((bs===null)!==(be===null))||(bs!==null&&(!int(bs,start,end-1)||!int(be,bs+1,end))))bad('Revise horário e pausa de cada dia.');
      return [h.weekday,+h.opened,start,end,bs,be];
    });
    // Validação e gravação na mesma instrução: uma reserva concorrente não pode
    // aparecer entre a conferência do novo expediente e a gravação.
    const now=today();
    const saved=await run(db,`WITH proposed(day,opened,start_min,end_min,break_start,break_end) AS
      (VALUES ${updates.map(()=>'(?,?,?,?,?,?)').join(',')})
      INSERT INTO hours(barber_id,weekday,opened,start_min,end_min,break_start,break_end)
      SELECT ?,p.day,p.opened,p.start_min,p.end_min,p.break_start,p.break_end FROM proposed p
      WHERE NOT EXISTS (
        SELECT 1 FROM bookings b JOIN proposed q ON q.day=CAST(strftime('%w',b.day) AS INTEGER)
        WHERE b.barber_id=? AND b.day>=? AND (b.day>? OR b.end_min>?) AND b.status='active' AND b.kind='booking'
        AND (q.opened=0 OR b.start_min<q.start_min OR b.end_min>q.end_min OR
          (q.break_start IS NOT NULL AND b.start_min<q.break_end AND b.end_min>q.break_start))
      )
      ON CONFLICT(barber_id,weekday) DO UPDATE SET opened=excluded.opened,start_min=excluded.start_min,
        end_min=excluded.end_min,break_start=excluded.break_start,break_end=excluded.break_end`,
      ...updates.flat(),barberId,barberId,now.day,now.day,now.min);
    if(saved.meta.changes!==7)bad('O novo expediente entra em conflito com um corte confirmado. Remarque ou cancele o agendamento antes de salvar.',409);
  }else if(path==='/api/admin/block'){
    const now=today(),start=b.start,end=b.end,name=line(b.name,70)||'Bloqueio';
    if(!int(start,0,1439)||!int(end,start+1,1440)||!upcoming(b.day,start,now)||name.length>70)bad('Informe um período futuro válido.');
    const barberId=b.barberId===undefined?1:b.barberId;
    if(!int(barberId,1,1e9)||!(await one(db,'SELECT id FROM barbers WHERE id=? AND active=1',barberId)))bad('Barbeiro não encontrado.',404);
    await run(db,`INSERT INTO bookings(id,barber_id,code,day,start_min,end_min,kind,service_name,customer,payment,cents,created_at)
      VALUES (?,?,?,?,?,?,'block',?,'','none',0,?)`,crypto.randomUUID(),barberId,bookingCode(),b.day,start,end,name,Date.now());
  }else if(path==='/api/admin/status'||path==='/api/admin/complete'||path==='/api/admin/no-show'){
    if(typeof b.id!=='string'||!/^[-\da-f]{36}$/.test(b.id))bad('Identificador inválido.');
    const next=path==='/api/admin/status'?b.status:path==='/api/admin/complete'?'completed':'no_show';
    if(!['completed','no_show'].includes(next))bad('Status inválido.');
    const old=await one(db,"SELECT * FROM bookings WHERE id=? AND status='active'",b.id);
    if(!old)bad('Item não encontrado ou cancelado.',404);
    if(old.kind!=='booking')bad('Status inválido para bloqueio.');
    const q=await run(db,"UPDATE bookings SET status=?,reminder_state=CASE WHEN reminder_state IN ('pending','sending','skipped','failed') THEN 'cancelled' ELSE reminder_state END,reminder_email=NULL,reminder_version=reminder_version+1 WHERE id=? AND status='active'",next,b.id);
    if(!q.meta.changes)bad('A agenda mudou. Atualize e tente novamente.',409);
  }else if(['/api/admin/cancel','/api/admin/received','/api/admin/move'].includes(path)){
    if(typeof b.id!=='string'||!/^[-\da-f]{36}$/.test(b.id))bad('Identificador inválido.');
    const old=await one(db,"SELECT * FROM bookings WHERE id=? AND status='active'",b.id);
    if(!old)bad('Item não encontrado ou cancelado.',404);
    let q;
    if(path.endsWith('/cancel')){
      if(old.received)bad('Desmarque o recebimento antes de cancelar.',409);
      q=await run(db,"UPDATE bookings SET status='cancelled',reminder_state=CASE WHEN reminder_state IN ('pending','sending','skipped','failed') THEN 'cancelled' ELSE reminder_state END,reminder_email=NULL,reminder_version=reminder_version+1 WHERE id=? AND status='active' AND received=0",b.id);
    }else if(path.endsWith('/received')){
      if(typeof b.received!=='boolean'||old.kind!=='booking')bad('Recebimento inválido.');
      q=await run(db,"UPDATE bookings SET received=? WHERE id=? AND status='active' AND kind='booking'",+b.received,b.id);
    }else{
      if(old.kind!=='booking')bad('Para mudar um bloqueio, remova e cadastre novamente.');
      if(b.version!==undefined && !int(b.version,0,Number.MAX_SAFE_INTEGER))bad('Versão de reserva inválida.');
      if(b.version!==undefined && b.version!==old.reminder_version)
        bad('A reserva mudou em outra sessão. Feche a edição e atualize a agenda.',409);
      const len=old.end_min-old.start_min, end=b.start+len;
      await checkSlot(db,b.day,b.start,len,true,old.barber_id);
      if(b.day===old.day&&b.start===old.start_min)return json({ok:true});
      const due=reminderAt(b.day,b.start);
      q=await run(db,`UPDATE bookings SET day=?,start_min=?,end_min=?,
      reminder_at=CASE WHEN reminder_channel!='none' AND reminder_state!='cancelled' THEN ? ELSE NULL END,
      reminder_state=CASE WHEN reminder_channel='none' OR reminder_state='cancelled' THEN reminder_state
        WHEN NOT EXISTS (SELECT 1 FROM shop WHERE id=1 AND reminder_channel=bookings.reminder_channel) THEN 'cancelled'
        WHEN ? IS NULL THEN 'skipped' ELSE 'pending' END,
      reminder_version=reminder_version+1,reminder_claimed_at=NULL,reminder_sent_at=NULL
      WHERE id=? AND status='active' AND reminder_version=? AND EXISTS (
      SELECT 1 FROM hours h WHERE h.barber_id=bookings.barber_id AND h.weekday=? AND h.opened=1 AND h.start_min<=? AND h.end_min>=?
      AND (h.break_start IS NULL OR h.break_start>=? OR h.break_end<=?))`,
      b.day,b.start,end,due,due,b.id,old.reminder_version,weekday(b.day),b.start,end,end,b.start);
    }
    if(!q.meta.changes)bad('A agenda mudou. Atualize e tente novamente.',409);
  }else bad('Ação não encontrada.',404);
  return json({ok:true});
}
const bookingCodePattern=/^BRB-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/;
const LOOKUP_GENERIC='Reserva não encontrada. Confira o código e o telefone.';
const canonicalPhone=v=>{
  const d=phoneDigits(typeof v==='string'?v:'');
  return (d.length===12||d.length===13)&&d.startsWith('55')?d.slice(2):d;
};
async function samePhone(env,stored,input){
  // Compara HMACs de tamanho fixo em tempo constante, sem guardar o telefone na URL.
  const a=await sign(env.ADMIN_KEY,'phone:'+canonicalPhone(stored));
  const b=await sign(env.ADMIN_KEY,'phone:'+canonicalPhone(input));
  return eq(a,b);
}
const OWN_BOOKING_SELECT=`SELECT b.id,b.barber_id,b.code,b.day,b.start_min,b.end_min,b.service_name,b.customer,b.phone,b.cents,b.status,b.kind,br.name AS barber_name
  FROM bookings b LEFT JOIN barbers br ON br.id=b.barber_id`;
async function findOwnBooking(db,env,b){
  const code=typeof b.code==='string'?b.code.trim().toUpperCase():'';
  const phone=canonicalPhone(typeof b.phone==='string'?b.phone:'');
  const row=code?await one(db,`${OWN_BOOKING_SELECT} WHERE b.code=? AND b.kind='booking'`,code):null;
  const same=await samePhone(env,row?.phone??'',phone);
  if(!row||!same||phone.length<10||phone.length>15||!bookingCodePattern.test(code))return null;
  return row;
}
function publicBooking(row){
  const first=(String(row.customer??'').trim().split(/\s+/)[0]||'').slice(0,40);
  return {code:row.code,service:row.service_name,barber:row.barber_name||'',day:row.day,start:row.start_min,
    end:row.end_min,status:row.status,cents:row.cents,name:first};
}
async function fetchHandler(req,env){
  const url=new URL(req.url), path=url.pathname, m=req.method;
  try{
    if(!path.startsWith('/api/')){
      if(!['GET','HEAD'].includes(m))return new Response('Método não permitido',{status:405});
      const dest=path==='/'?'/index.html':path==='/painel'||path==='/painel/'?'/painel.html':
        path==='/minha-reserva'||path==='/minha-reserva/'?'/minha-reserva.html':path;
      const resp=await env.ASSETS.fetch(new Request(new URL(dest,url),req));
      const headers=new Headers(resp.headers);
      for(const [k,v] of Object.entries(pageHeaders))headers.set(k,v);
      return new Response(resp.body,{status:resp.status,headers});
    }
    if(m==='POST' && !sameOrigin(req,effectiveOrigin(req,url,env)))bad('Origem não permitida.',403);
    const db=env.DB;
    if(m==='GET'&&path==='/api/public')return json({...await publicShop(db,env),today:today().day});
    if(m==='GET'&&path==='/api/slots')return json(await availability(db,url));
    if(m==='POST'&&path==='/api/book'){
      const b=await body(req);
      await bump(db,env,req,'book',16,3600);
      return json(await book(db,b,env),201);
    }
    if(path==='/api/booking/lookup'||path==='/api/booking/cancel'||path.startsWith('/api/booking/')){
      if(m!=='POST')bad('Método não permitido.',405);
      const isLookup=path==='/api/booking/lookup', isCancel=path==='/api/booking/cancel';
      if(!isLookup&&!isCancel)bad('Página não encontrada.',404);
      const b=await body(req);
      // Limites próprios: tentativas inválidas de código+telefone não podem virar força bruta.
      await bump(db,env,req,isLookup?'lookup':'cancel',isLookup?10:6,900);
      const row=await findOwnBooking(db,env,b);
      if(!row)bad(LOOKUP_GENERIC,404);
      if(isLookup)return json({booking:publicBooking(row)});
      if(row.status!=='active')return json({error:'Esta reserva não pode mais ser cancelada.',code:'not_active',booking:publicBooking(row)},409);
      const q=await run(db,`UPDATE bookings SET status='cancelled',
        reminder_state=CASE WHEN reminder_state IN ('pending','sending','skipped','failed') THEN 'cancelled' ELSE reminder_state END,
        reminder_email=NULL,reminder_version=reminder_version+1
        WHERE id=? AND status='active' AND kind='booking'`,row.id);
      if(!q.meta.changes)bad('A agenda mudou. Consulte a reserva novamente.',409,'not_active');
      const updated=await one(db,`${OWN_BOOKING_SELECT} WHERE b.id=?`,row.id);
      return json({ok:true,booking:publicBooking(updated)});
    }
    if(m==='POST'&&path==='/api/admin/login'){
      const b=await body(req);
      await bump(db,env,req,'login',8,900);
      if(typeof b.key!=='string'||b.key.length>256||!eq(await sign(env.ADMIN_KEY,b.key),await sign(env.ADMIN_KEY,env.ADMIN_KEY)))
        bad('Chave incorreta.',401);
      const v=String(Math.floor(Date.now()/1000)+43200)+'.'+crypto.randomUUID();
      return json({ok:true},200,{'Set-Cookie':cookie(req,v+'.'+await sign(env.ADMIN_KEY,'session:'+v),43200,env)});
    }
    if(path.startsWith('/api/admin/')){
      if(m==='GET'&&path==='/api/admin/session')return json({signedIn:await signedIn(req,env)});
      if(!await signedIn(req,env))bad('Entre no painel para continuar.',401);
      if(m==='GET'&&path==='/api/admin/data')return json(await adminSnapshot(db,url,env));
      if(m==='POST'&&path==='/api/admin/logout')return json({ok:true},200,{'Set-Cookie':cookie(req,'',0,env)});
      if(m==='POST')return await adminAction(db,req,path,env);
    }
    bad('Página não encontrada.',404);
  }catch(e){
    if(e instanceof Problem)return json({error:e.message,...(e.code?{code:e.code}:{})},e.status);
    if(String(e).includes('slot_unavailable'))return json({error:'Esse período acabou de ficar indisponível. Escolha outro horário.',code:'slot_conflict'},409);
    console.error('Erro interno no Worker',e?.name||'Error');
    return json({error:'Não foi possível concluir agora. Tente novamente.'},500);
  }
}
export default {fetch:fetchHandler,scheduled(_controller,env,ctx){ctx.waitUntil(processReminders(env))}};
