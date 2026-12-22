import {test} from 'node:test';
import assert from 'node:assert/strict';

const base='2026-12-07';
const data=(day=base)=>({day,today:base,received:0,receivable:0,bookings:[],services:[],
  shop:{name:'Barbearia Teste',address:'Endereço original',whatsapp:'',reminder_channel:'none'},reminderChannels:[],
  hours:[{weekday:1,opened:1,start_min:540,end_min:1080,break_start:null,break_end:null}]});
async function open(t,fetcher){
  const elements=new Map();
  const el=id=>{
    if(!elements.has(id))elements.set(id,{
      value:'',open:false,textContent:'',hidden:true,children:[],options:[],
      elements:{namedItem:el},events:{},classList:{toggle(){}},setAttribute(){},
      addEventListener(event,fn){this.events[event]=fn},replaceChildren(...x){this.children=x},
      append(...x){this.children.push(...x)},reset(){},close(){this.open=false}
    });
    return elements.get(id);
  };
  t.mock.method(globalThis,'setInterval',()=>0);
  t.mock.method(globalThis,'fetch',fetcher);
  const old={document:globalThis.document,FormData:globalThis.FormData,location:globalThis.location};
  globalThis.document={getElementById:el,createElement:()=>el(Symbol())};
  globalThis.FormData=class{get(){return 'none'}};
  globalThis.location={origin:'http://localhost'};
  t.after(()=>Object.assign(globalThis,old));
  await import('../public/admin.mjs?'+encodeURIComponent(t.name));
  return el;
}

test('salvar lembretes não apaga um rascunho no endereço nem recria o formulário de expediente',async t=>{
  let saved=0;
  const el=await open(t,async url=>{
    if(url==='/api/admin/session')return Response.json({signedIn:true});
    if(url.startsWith('/api/admin/data'))return Response.json(data());
    if(url==='/api/admin/reminders'){saved++;return Response.json({ok:true})}
    assert.fail(url);
  });
  el('address').value='Novo endereço ainda não salvo';
  const hourRow=el('hour-fields').children[0];
  await el('reminders-form').events.submit({preventDefault(){},currentTarget:el('reminders-form'),submitter:{}});
  assert.equal(saved,1);
  assert.equal(el('address').value,'Novo endereço ainda não salvo');
  assert.equal(el('hour-fields').children[0],hourRow);
  assert.match(el('admin-message').textContent,/Preferência de lembretes salva/);
});

test('login bem-sucedido revela o painel e esconde o formulário de acesso',async t=>{
  const el=await open(t,async url=>{
    if(url==='/api/admin/session')return Response.json({signedIn:false});
    if(url==='/api/admin/login')return Response.json({ok:true});
    if(url.startsWith('/api/admin/data'))return Response.json(data());
    assert.fail(url);
  });
  assert.equal(el('login').hidden,false,'sem sessão o formulário de acesso aparece');
  assert.equal(el('dashboard').hidden,true);
  await el('login-form').events.submit({preventDefault(){},currentTarget:el('login-form'),submitter:{}});
  assert.equal(el('dashboard').hidden,false,'login bem-sucedido precisa revelar o painel');
  assert.equal(el('login').hidden,true);
});

test('dois cliques rápidos avançam dois dias e uma resposta antiga não troca a data novamente',async t=>{
  const targets=[],waiting=[];
  const el=await open(t,async url=>{
    if(url==='/api/admin/session')return Response.json({signedIn:true});
    if(url==='/api/admin/data')return Response.json(data());
    const [,day]=url.split('?day=');
    targets.push(day);
    return await new Promise(resolve=>waiting.push(()=>resolve(Response.json(data(day)))));
  });
  const first=el('day-next').onclick(),second=el('day-next').onclick();
  assert.deepEqual(targets,['2026-12-08','2026-12-09']);
  await el('refresh').onclick();
  assert.equal(targets.length,2,'atualizar não substitui a navegação em andamento');
  await el('manual').events.submit({preventDefault(){},currentTarget:el('manual'),submitter:{}});
  assert.match(el('admin-message').textContent,/Aguarde carregar o dia/);
  assert.equal(targets.length,2,'nenhum encaixe deve ser lançado em data ambígua');
  waiting[1]();await second;
  waiting[0]();await first;
  assert.equal(el('day').value,'2026-12-09');
});
