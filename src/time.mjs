const tz = 'America/Bahia';
const parts = new Intl.DateTimeFormat('en-CA', {
  timeZone:tz, year:'numeric', month:'2-digit', day:'2-digit',
  hour:'2-digit', minute:'2-digit', hourCycle:'h23'
});
export const today = (at = new Date()) => {
  const p = Object.fromEntries(parts.formatToParts(at).map(({type,value})=>[type,value]));
  return {day:[p.year,p.month,p.day].join('-'), min:Number(p.hour)*60+Number(p.minute)};
};
export function validDay(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  try { return new Date(s+'T12:00:00Z').toISOString().slice(0,10)===s; } catch {return false}
}
export const addDays = (s,n) => new Date(Date.parse(s+'T12:00:00Z')+n*864e5).toISOString().slice(0,10);
export const weekday = (s) => new Date(s+'T12:00:00Z').getUTCDay();
export const clock = (n) => String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0');
export function minute(s) {
  if (typeof s !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$/.test(s)) return -1;
  const [h,m]=s.split(':').map(Number); return h*60+m;
}
export function upcoming(day,start,now=today()) {
  return validDay(day) && day>=now.day && day<=addDays(now.day,28) &&
    (day!==now.day || start>now.min);
}
export const overlaps = (a,b,c,d) => a<d && b>c;
export function fits(h,start,end) {
  return Boolean(h?.opened && start>=h.start_min && end<=h.end_min && end>start &&
    (h.break_start==null || !overlaps(start,end,h.break_start,h.break_end)));
}
