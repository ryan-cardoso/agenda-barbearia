import {test} from 'node:test';
import assert from 'node:assert/strict';
const day='2026-12-07';
async function start(t,fetcher){
  const ids=new Map();
  const create=()=>({events:{},children:[],dataset:{},hidden:true,textContent:'',classList:{toggle(){}},
    addEventListener(name,fn){this.events[name]=fn},setAttribute(k,v){this.attrs??={};this.attrs[k]=v},scrollIntoView(){},
    append(...items){this.children.push(...items)},replaceChildren(...items){this.children=items},
    querySelectorAll(){return this.children.filter(x=>x.events.click)}
  });
  const el=id=>{if(!ids.has(id))ids.set(id,create());return ids.get(id)};
  const originals={document:globalThis.document,FormData:globalThis.FormData};
  globalThis.document={getElementById:el,createElement:create};
  globalThis.FormData=class{get(){return ''}has(k){return k==='wantReminder'&&el('want-reminder').checked}};
  t.after(()=>Object.assign(globalThis,originals));
  t.mock.method(globalThis,'fetch',fetcher);
  await import('../public/booking.mjs?cenario='+t.name);
  return el;
}
const catalog=(cents=3500)=>Response.json({today:day,shop:{name:'Barbearia Teste',address:'',reminder_channel:'none'},
  services:[{id:1,name:'Corte adulto',cents,minutes:60}]});
const slots=()=>Response.json({max:day,days:[{day,slots:[600]}]});
const tick=()=>new Promise(resolve=>setImmediate(resolve));

test('recarrega os preços após uma reserva recusada por mudança de preço',async t=>{
  let catalogs=0,submitted;
  const el=await start(t,async (url,opts)=>{
    if(url==='/api/public')return catalog(++catalogs===1?3500:4200);
    if(url.startsWith('/api/slots'))return slots();
    if(url==='/api/book'){submitted=JSON.parse(opts.body);
      return Response.json({error:'O serviço mudou. Confira o preço ou a duração e escolha um horário novamente.'},{status:409})}
    assert.fail(url);
  });
  el('services').children[0].events.click(); await tick();
  el('slots').children[0].events.click();
  await el('book-form').events.submit({preventDefault(){},submitter:{},currentTarget:el('book-form')});
  assert.equal(submitted.quoteCents,3500);
  assert.equal(catalogs,2);
  assert.equal(el('details').hidden,true,'novo preço precisa de confirmação explícita');
  el('slots').children[0].events.click();
  assert.match(el('chosen').textContent,/42,00/);
});

test('falha ao abrir a agenda oferece tentar de novo sem atualizar a página',async t=>{
  let requests=0;
  const el=await start(t,async url=>{
    assert.equal(url,'/api/public');
    if(++requests===1)throw new TypeError('rede indisponível');
    return catalog();
  });
  const retry=el('services').children.find(x=>x.textContent==='Tentar de novo');
  assert.ok(retry,'um botão de recuperação precisa aparecer');
  await retry.events.click();
  assert.equal(requests,2);
  assert.equal(el('error').hidden,true);
  assert.equal(el('services').children[0].children[0].children[0].textContent,'Corte adulto');
});

test('bloqueia troca de serviço e segunda confirmação enquanto aguarda o primeiro envio', async t=>{
 let complete,posts=0;
 const el=await start(t,async (url,opts)=>{
  if(url==='/api/public')return Response.json({today:day,shop:{name:'Teste',reminder_channel:'none'},services:[{id:1,name:'Corte',cents:3500,minutes:60},{id:2,name:'Barba',cents:1800,minutes:30}]});
  if(url.startsWith('/api/slots'))return slots();
  if(url==='/api/book'){posts++;return new Promise(done=>{complete=done})}
  assert.fail(url);
 });
 const {submit}=el('book-form').events;
 const submitForm=()=>submit({preventDefault(){},currentTarget:el('book-form'),submitter:{}});
 el('services').children[0].events.click();await tick();el('slots').children[0].events.click();
 const first=submitForm();await tick();
 el('services').children[1].events.click();
 assert.equal(el('details').hidden,false);assert.match(el('chosen').textContent,/Corte/);
 await submitForm();assert.equal(posts,1);
 complete(Response.json({error:'Horário ocupado.'},{status:409}));await first;
});

test('consentimento para e-mail não é reaproveitado após mudar para WhatsApp',async t=>{
 let catalogs=0;const sent=[];
 const el=await start(t,async (url,opts)=>{
  if(url==='/api/public')return Response.json({today:day,shop:{name:'Teste',reminder_channel:++catalogs===1?'email':'whatsapp'},services:[{id:1,name:'Corte',cents:3500,minutes:60}]});
  if(url.startsWith('/api/slots'))return slots();
  if(url==='/api/book'){sent.push(JSON.parse(opts.body));return Response.json({error:'Escolha de novo.'},{status:409})}
  assert.fail(url);
 });
 const submit=()=>el('book-form').events.submit({preventDefault(){},currentTarget:el('book-form'),submitter:{}});
 el('services').children[0].events.click();await tick();el('slots').children[0].events.click();
 el('want-reminder').checked=true;await submit();
 assert.equal(el('want-reminder').checked,false);
 el('slots').children[0].events.click();await submit();
 assert.equal(sent[0].reminder.channel,'email');assert.equal(sent[1].reminder,null);
});

test('selecionar horário preserva os botões e o foco do teclado',async t=>{
 const el=await start(t,async url=>{
  if(url==='/api/public')return catalog();
  if(url.startsWith('/api/slots'))return Response.json({max:day,days:[{day,slots:[600,660]}]});
  assert.fail(url);
 });
 el('services').children[0].events.click();await tick();
 const [first,second]=el('slots').children;
 first.events.click();
 assert.equal(el('slots').children[0],first);assert.equal(first.attrs['aria-pressed'],'true');
 second.events.click();
 assert.equal(el('slots').children[1],second);assert.equal(second.attrs['aria-pressed'],'true');
 assert.equal(first.attrs['aria-pressed'],'false');
});
