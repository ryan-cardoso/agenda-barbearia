// DOM e conexão simulados: executa o módulo real do painel sem enviar dados externos.
import {test} from 'node:test';
import assert from 'node:assert/strict';

test('painel não pede novo envio quando o encaixe foi salvo e só a atualização falhou',async t=>{
  const fill=new Map([['time','10:00'],['service','1'],['name','Pessoa Fictícia'],['phone',''],['payment','pix']]);
  const elements=new Map();
  const el=id=>{
    if(!elements.has(id))elements.set(id,{
      elements:{namedItem:el},value:'2026-12-07',hidden:true,textContent:'',
      events:{},classList:{toggle(){}},options:[],
      addEventListener(event,fn){this.events[event]=fn},replaceChildren(){},append(){},
      reset(){this.resetCount=(this.resetCount||0)+1}
    });
    return elements.get(id);
  };
  t.mock.method(globalThis,'setInterval',()=>0);
  let posts=0,refreshes=0,shouldAccept=true;
  t.mock.method(globalThis,'fetch',async (url,opts)=>{
    if(url==='/api/admin/session')return Response.json({signedIn:false});
    if(url==='/api/admin/create'&&opts.method==='POST'){
      posts++;
      if(!shouldAccept)return Response.json({error:'Horário ocupado.'},{status:409});
      return Response.json({id:'teste'},{status:201});
    }
    if(url.startsWith('/api/admin/data')){
      if(++refreshes===1)throw new TypeError('conexão caiu');
      return Response.json({day:'2026-12-07',today:'2026-12-07',received:0,receivable:3500,bookings:[]});
    }
    assert.fail('requisição inesperada: '+url);
  });
  const originals={document:globalThis.document,FormData:globalThis.FormData};
  globalThis.document={getElementById:el,createElement:el};
  globalThis.FormData=class{get(key){return fill.get(key)}};
  t.after(()=>Object.assign(globalThis,originals));
  await import('../public/admin.mjs');
  el('dashboard').hidden=false;
  const form=el('manual'),submitter={};
  const submit=()=>form.events.submit({preventDefault(){},currentTarget:form,submitter});
  await submit();
  assert.match(el('admin-message').textContent,/Encaixe lançado.*Atualizar agenda.*sem reenviar/);
  assert.equal(form.resetCount,1);
  assert.equal(submitter.disabled,false);
  await el('refresh').onclick();
  assert.match(el('admin-message').textContent,/Agenda atualizada/);
  assert.match(el('receivable').textContent,/35,00/);
  assert.equal(posts,1);
  shouldAccept=false;
  await submit();
  assert.equal(el('admin-message').textContent,'Horário ocupado.');
  assert.equal(form.resetCount,1);
  assert.equal(refreshes,2);
});

test('sessão expirada fecha a remarcação e orienta como entrar novamente',async t=>{
 const ids=new Map(),el=id=>{
  if(!ids.has(id))ids.set(id,{hidden:true,open:false,textContent:'',value:'2026-12-07',events:{},classList:{toggle(){}},
   addEventListener(k,v){this.events[k]=v},close(){this.open=false},replaceChildren(){},append(){}});
  return ids.get(id);
 };
 t.mock.method(globalThis,'setInterval',()=>0);
 t.mock.method(globalThis,'fetch',async url=>url==='/api/admin/session'?Response.json({signedIn:false}):Response.json({error:'Sessão expirada.'},{status:401}));
 const previous={document:globalThis.document,FormData:globalThis.FormData};
 globalThis.document={getElementById:el,createElement:el};globalThis.FormData=class{get(k){return k==='day'?'2026-12-07':'10:00'}};
 t.after(()=>Object.assign(globalThis,previous));
 await import('../public/admin.mjs?expired');
 el('login').hidden=true;el('dashboard').hidden=false;el('move-dialog').open=true;
 await el('move-form').events.submit({preventDefault(){},currentTarget:el('move-form'),submitter:{}});
 assert.equal(el('move-dialog').open,false);assert.equal(el('login').hidden,false);
 assert.match(el('admin-message').textContent,/Entre novamente/);
});
