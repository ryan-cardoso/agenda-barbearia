import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const source=resolve(process.argv[2]||'qa-agenda-classico'), outfile=process.argv[3];
const T=await import(pathToFileURL(resolve(source,'src/time.mjs')));
const R=await import(pathToFileURL(resolve(source,'src/reminders.mjs')));
const eq=assert.deepStrictEqual, ms=86400000;
const serial=(n)=>new Date(Date.UTC(2017,0,1)+n*ms).toISOString().slice(0,10);
const shift=(d,n)=>new Date(Date.parse(d+'T00:00:00Z')+n*ms).toISOString().slice(0,10);
const pad=(x)=>('0'+x).slice(-2);
const interval=(a,b)=>new Set(Array.from({length:b-a},(_,j)=>a+j));
const groups=[];
function run(name,n,fn){
 const row={name,total:n,passed:0,failed:0,cases:[]};
 for(let i=0;i<n;i++){try{fn(i);row.passed++;}catch(error){row.failed++;if(row.cases.length<8)row.cases.push({i,error:String(error.message).slice(0,280)});}}
 groups.push(row);
}
run('Calendário: datas e dia da semana',10500,i=>{
 const [y,m,d]=serial(i).split('-').map(Number);
 let a=y-(m<3?1:0);
 const weekday=(a+Math.floor(a/4)-Math.floor(a/100)+Math.floor(a/400)+[0,3,2,5,0,3,5,1,4,6,2,4][m-1]+d)%7;
 eq(T.validDay(serial(i)),true);eq(T.weekday(serial(i)),weekday);
});
run('Calendário: dias inexistentes no mês',6000,i=>{
 const year=2020+Math.floor(i/12), month=1+i%12;
 const nonexistent=new Date(Date.UTC(year,month,0)).getUTCDate()+1;
 eq(T.validDay(year+'-'+pad(month)+'-'+pad(nonexistent)),false);
});
run('Calendário: adição e subtração atravessando meses',10000,i=>{
 const date=serial(Math.floor(i/100)),delta=i%100-50;
 eq(T.addDays(date,delta),shift(date,delta));
});
run('Hora: conversão e 24:00 como fronteira',1441,i=>{
 const expected=pad(Math.floor(i/60))+':'+pad(i%60);
 eq(T.clock(i),expected);eq(T.minute(expected),i);
});
run('Hora: minutos fora do intervalo',59,i=>eq(T.minute('10:'+String(60+i)),-1));
run('Calendário: instante UTC para hora civil da Bahia',12000,i=>{
 const day=serial(Math.floor(i/60)*39),min=1455+i%60-30;
 const instant=new Date(Date.parse(day+'T00:00:00Z')+min*60000);
 const local=new Date(instant.valueOf()-180*60000);
 const [d,h]=local.toISOString().split('T'),[hours,minutes]=h.split(':').map(Number);
 eq(T.today(instant),{day:d,min:hours*60+minutes});
});
run('Reservas: horizonte e corte do mesmo dia',10000,i=>{
 const day=serial(Math.floor(i/100)),span=i%50-10,nowMin=600+Math.floor(i%100/50)*45,start=nowMin+(i%3-1);
 eq(T.upcoming(shift(day,span),start,{day,min:nowMin}),span>=0&&span<=28&&(span!==0||start>nowMin));
});
run('Intervalos: interseção por minutos, sem sobrepor bordas',10000,i=>{
 const base=300+Math.floor(i/100),a=base+(i%10)*5,b=a+1+Math.floor(i%100/10),c=base+25,d=c+20;
 const occupancy=interval(a,b);
 eq(T.overlaps(a,b,c,d),[...interval(c,d)].some(j=>occupancy.has(j)));
});
run('Expediente: atividade, limites, pausa e duração',10000,i=>{
 const base=350+Math.floor(i/100),step=i%100,offset=(step%10-2)*15,duration=Math.floor(step/10)*7;
 const start=base+offset,end=start+duration;
 const open=step%13!==0,pausa=step%3===0;
 const h={opened:open?1:0,start_min:base,end_min:base+95,break_start:pausa?base+35:null,break_end:pausa?base+47:null};
 const blocked=pausa?interval(base+35,base+47):new Set();
 const available=new Set([...interval(base,base+95)].filter(j=>!blocked.has(j)));
 eq(T.fits(h,start,end),open&&duration>0&&[...interval(start,end)].every(j=>available.has(j)));
});
run('Lembrete: corte exato de 60 min e virada de dia',10000,i=>{
 const day=serial(Math.floor(i/100)),start=(i%100)*12,delta=i%3-1;
 const booking=Date.parse(day+'T03:00:00Z')+start*60000,due=booking-3600000;
 eq(R.bookingTime(day,start),booking);eq(R.reminderAt(day,start,due+delta),delta<=0?due:null);
});
run('WhatsApp: normalização local de números fictícios',10000,i=>{
 const ddd=String(11+Math.floor(i/200)).padStart(2,'0');
 const local=ddd+(i%2===0?'999':'321')+String(i%200).padStart(i%2===0?6:5,'0');
 eq(R.waNumber(i%4===0?'55'+local:local),'55'+local);
});
run('Lembrete: endereço de teste, sintaxe e limite do tamanho',10000,i=>{
 const prefix='teste'+i;
 for(const [email,accepted] of [[prefix+'@example.invalid',true],[prefix+' @example.invalid',false],[prefix+'@example',false],['a'.repeat(145)+prefix+'@example.invalid',false]])
  eq(R.emailAddress(email),accepted?email:null);
});
const total=groups.reduce((x,r)=>x+r.total,0),passed=groups.reduce((x,r)=>x+r.passed,0);
assert.equal(total,100000);
const hash=name=>createHash('sha256').update(readFileSync(resolve(source,name))).digest('hex');
const result={project:'Agenda de Barbearia',layer:'funções reais em Node, sem Worker/SQLite/navegador nesta rodada; nenhum envio',node:process.version,total,passed,failed:total-passed,hashes:{time:hash('src/time.mjs'),reminders:hash('src/reminders.mjs')},groups};
const json=JSON.stringify(result,null,2)+'\n';
if(outfile)writeFileSync(outfile,json);else process.stdout.write(json);
process.exitCode=result.failed?1:0;
