import {addDays,weekday,clock} from './time.mjs';

export const weekStartOf = day => addDays(day,-((weekday(day)+6)%7));
export const weekRangeOf = day => {
  const from=weekStartOf(day);
  return {from,to:addDays(from,6)};
};

const overlapMinutes=(a,b,c,d)=>Math.max(0,Math.min(b,d)-Math.max(a,c));

function emptyBucket(barberId,barberName){
  return {barberId,barberName,completedCents:0,activeCents:0,
    serviceCounts:new Map(),occupiedMinutes:0,availableMinutes:0};
}

function finishBucket(bucket){
  let topService=null,topServiceCount=0;
  for(const [name,count] of [...bucket.serviceCounts.entries()].sort((a,b)=>a[0].localeCompare(b[0],'pt-BR'))){
    if(count>topServiceCount){topService=name;topServiceCount=count}
  }
  const percent=bucket.availableMinutes<=0?0:Math.min(100,Math.round((bucket.occupiedMinutes/bucket.availableMinutes)*1000)/10);
  return {
    barberId:bucket.barberId,
    barberName:bucket.barberName,
    completedCents:bucket.completedCents,
    activeCents:bucket.activeCents,
    forecastCents:bucket.activeCents,
    topService,
    topServiceCount,
    occupiedMinutes:bucket.occupiedMinutes,
    availableMinutes:bucket.availableMinutes,
    occupancyPercent:percent,
    occupancy:{occupiedMinutes:bucket.occupiedMinutes,availableMinutes:bucket.availableMinutes,percent}
  };
}

// Calcula o resumo de um período fechado [from,to]. A taxa de ocupação usa
// minutos ativos + concluídos divididos pelas horas abertas menos bloqueios.
export function computeSummary({from,to,bookings=[],barbers=[],hours=[]}){
  const buckets=new Map();
  for(const barber of barbers)buckets.set(Number(barber.id),emptyBucket(Number(barber.id),barber.name));
  const general=emptyBucket(null,'Geral');
  const hoursMap=new Map();
  for(const h of hours)hoursMap.set(Number(h.barber_id)+':'+Number(h.weekday),h);
  const recordsFor=barberId=>{
    const out=[general];
    if(buckets.has(Number(barberId)))out.unshift(buckets.get(Number(barberId)));
    return out;
  };
  const byDay=new Map();
  for(const b of bookings){
    if(b.kind!=='booking')continue;
    const barberId=Number(b.barber_id);
    const occupies=b.status==='active'||b.status==='completed';
    if(occupies){
      const key=b.day+':'+barberId;
      byDay.set(key,(byDay.get(key)||0)+(b.end_min-b.start_min));
    }
    for(const rec of recordsFor(barberId)){
      if(b.status==='completed')rec.completedCents+=b.cents;
      else if(b.status==='active')rec.activeCents+=b.cents;
      if(occupies)rec.serviceCounts.set(b.service_name,(rec.serviceCounts.get(b.service_name)||0)+1);
    }
  }
  for(let day=from;day<=to;day=addDays(day,1)){
    const wd=weekday(day);
    for(const bucket of buckets.values()){
      const h=hoursMap.get(bucket.barberId+':'+wd);
      const openMinutes=h?.opened?h.end_min-h.start_min:0;
      let blockedMinutes=0;
      if(openMinutes>0){
        for(const b of bookings){
          if(b.kind==='block'&&b.status==='active'&&b.day===day&&Number(b.barber_id)===bucket.barberId)
            blockedMinutes+=overlapMinutes(b.start_min,b.end_min,h.start_min,h.end_min);
        }
      }
      const available=Math.max(0,openMinutes-blockedMinutes);
      const occupied=byDay.get(day+':'+bucket.barberId)||0;
      bucket.availableMinutes+=available;
      bucket.occupiedMinutes+=occupied;
      general.availableMinutes+=available;
      general.occupiedMinutes+=occupied;
    }
  }
  return {from,to,byBarber:[...buckets.values()].map(finishBucket),general:finishBucket(general)};
}

export const csvField = value => {
  let s=value===null||value===undefined?'':String(value);
  if(/^\s*[=+\-@\t\r]/.test(s))s="'"+s;
  if(/[";\r\n]/.test(s))s='"'+s.replace(/"/g,'""')+'"';
  return s;
};
export const buildCsv = rows => '\uFEFF'+rows.map(row=>row.map(csvField).join(';')).join('\r\n')+'\r\n';

export const dateLabel = day => String(day).split('-').reverse().join('/');
export const moneyText = cents => (Number(cents||0)/100).toFixed(2).replace('.',',');

export function normalizeWaPhone(phone){
  const digits=String(phone??'').replace(/\D/g,'');
  if(digits.length===10||digits.length===11)return '55'+digits;
  if(/^55\d{10,11}$/.test(digits))return digits;
  return /^\d{10,15}$/.test(digits)?digits:null;
}

export function whatsAppUrl({phone,customer,service,barber,day,start,code,shop}){
  const to=normalizeWaPhone(phone);
  if(!to)return null;
  const text='Olá, '+customer+'! Seu horário de '+service+(barber?' com '+barber:'')+(shop?' na '+shop:'')+
    ' está marcado para '+dateLabel(day)+' às '+clock(start)+'. Código da reserva: '+code+'.';
  return 'https://wa.me/'+to+'?text='+encodeURIComponent(text);
}
