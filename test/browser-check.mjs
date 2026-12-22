// Optional: run with Playwright available in the environment and CHROMIUM_PATH if needed.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {localApp,demoKey} from '../local/server.mjs';
import {today,addDays,weekday} from '../src/time.mjs';
const require=createRequire(import.meta.url);
const {chromium}=require('playwright');
const app=localApp();
const url=await app.listen();
let browser;
try{
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||undefined,args:['--no-sandbox']});
  const ctx=await Promise.all([390,360,768].map(width=>browser.newContext({viewport:{width,height:844},acceptDownloads:true})));
  const [first,second,staff]=await Promise.all(ctx.map(c=>c.newPage()));
  const bad=[];
  for(const p of [first,second,staff])p.on('pageerror',e=>bad.push(e.message));
  let day=addDays(today().day,1); if(weekday(day)===0)day=addDays(day,1);
  async function fill(p,name){
    await p.goto(url);
    await p.getByRole('button',{name:/Corte adulto/}).click();
    await p.locator('#days [data-day="'+day+'"]').click();
    await p.getByRole('button',{name:'10:00',exact:true}).click();
    await p.getByLabel('Seu nome').fill(name);
    await p.getByLabel('Seu telefone').fill('73000000000');
    await p.getByLabel('Forma de pagamento').selectOption('pix');
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  }
  await Promise.all([fill(first,'João Teste'),fill(second,'Maria Teste')]);
  const res=await Promise.all([first,second].map(async p=>{
    const [r]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/api/book')),p.getByRole('button',{name:'Confirmar horário'}).click()]);
    return {p,status:r.status()};
  }));
  assert.deepEqual(res.map(v=>v.status).sort(),[201,409]);
  const win=res.find(x=>x.status===201).p, lose=res.find(x=>x.status===409).p;
  await win.getByText('Seu corte está marcado.').waitFor();
  await lose.getByText(/período acabou de ficar indisponível/).waitFor();
  assert.equal(await lose.getByRole('button',{name:'10:00',exact:true}).count(),0);
  const link=await win.getByRole('link',{name:'Confirmar no WhatsApp'}).getAttribute('href');
  const waText=decodeURIComponent(link);
  assert.match(waText,/wa\.me\/.+BRB-.*Corte adulto.*Barbeiro principal.*10:00.*35,00.*Pix/);
  assert.equal(await win.locator('#booking-code').textContent().then(c=>/^BRB-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/.test(c)),true);
  assert.equal(await win.getByRole('link',{name:'Consultar / cancelar minha reserva'}).getAttribute('href'),'/minha-reserva');
  const [download]=await Promise.all([win.waitForEvent('download'),win.getByRole('button',{name:/Adicionar à agenda do celular/}).click()]);
  const ics=await readFile(await download.path(),'utf8');
  assert.match(ics,/TRIGGER:-PT1H/);
  assert.match(ics,new RegExp('DTSTART:'+day.replaceAll('-','')+'T130000Z'));
  await staff.goto(url+'/painel');
  await staff.getByLabel('Chave de acesso').fill(demoKey);
  await staff.getByRole('button',{name:'Entrar',exact:true}).click();
  await staff.getByRole('heading',{name:'Agenda do dia'}).waitFor();
  await staff.locator('#day').fill(day);
  await staff.getByText(/10:00 – 11:00 · Corte adulto/).waitFor();
  assert.match(await staff.locator('#receivable').textContent(),/35,00/);
  await staff.getByRole('button',{name:'Marcar como recebido'}).click();
  await staff.getByRole('button',{name:'Voltar para a receber'}).waitFor();
  assert.match(await staff.locator('#received').textContent(),/35,00/);
  await staff.getByRole('button',{name:'Voltar para a receber'}).click();
  await staff.getByRole('button',{name:'Marcar como recebido'}).waitFor();
  staff.once('dialog',d=>d.accept());
  await staff.getByRole('button',{name:'Cancelar reserva'}).click();
  await staff.getByText('Cancelado',{exact:true}).waitFor();
  await lose.reload();
  await lose.getByRole('button',{name:/Corte adulto/}).click();
  await lose.locator('#days [data-day="'+day+'"]').click();
  await lose.getByRole('button',{name:'10:00',exact:true}).waitFor();
  assert.deepEqual(bad,[]);
  console.log('Navegador: duas sessões móveis concorrentes, reserva, WhatsApp (sem enviar), ICS, painel, Pix e cancelamento aprovados.');
}finally{
  await browser?.close();
  await app.close();
}
