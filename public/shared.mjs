export const fmtMoney = v => new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(v/100);
export const fromDay=d=>new Date(d+'T12:00:00Z');
export const addDay=(d,n)=>new Date(fromDay(d).getTime()+n*864e5).toISOString().slice(0,10);
export const fmtDay=(d,opts={day:'2-digit',month:'2-digit',year:'numeric'})=>new Intl.DateTimeFormat('pt-BR',{...opts,timeZone:'UTC'}).format(fromDay(d));
export const fmtTime=n=>String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0');
export const minute=s=>s?/^\d{2}:\d{2}$/.test(s)?Number(s.slice(0,2))*60+Number(s.slice(3)):null:null;
export const paymentNames={pix:'Pix',cash:'Dinheiro',card:'Cartão',pending:'A combinar'};
export const $=id=>document.getElementById(id);
export function node(tag,cls='',text=''){
  const e=document.createElement(tag); if(cls)e.className=cls; if(text)e.textContent=text; return e;
}
export function btn(text,cls,cb){
  const b=node('button',cls,text); b.type='button'; b.addEventListener('click',cb); return b;
}
export async function api(path,data){
  let res;
  try{res=await fetch(path,data===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})}
  catch{throw new Error('Não deu para conectar. Confira a internet e tente novamente.')}
  const j=await res.json().catch(()=>null);
  if(!res.ok||!j){const e=new Error(j?.error||'Não foi possível concluir agora. Tente novamente.');e.status=res.status;throw e}
  return j;
}
export function message(el,text,err=false){
  el.textContent=text;el.hidden=!text;el.classList.toggle('error',err);
}
