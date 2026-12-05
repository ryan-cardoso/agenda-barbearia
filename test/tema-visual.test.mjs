import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import assert from 'node:assert/strict';
import {test} from 'node:test';
const script=readFileSync(new URL('../public/theme.mjs',import.meta.url),'utf8');
const start=(saved,blocked=false)=>{
  const listeners={}, boxEvents={}, writes=[],root={dataset:{}};
  const choices=[{value:'current',checked:true},{value:'classic',checked:false}];
  const picker={hidden:true,querySelectorAll:()=>choices,addEventListener:(k,v)=>{boxEvents[k]=v}};
  runInNewContext(script,{
    document:{documentElement:root,getElementById:()=>picker,addEventListener:(k,v)=>{listeners[k]=v}},
    localStorage:{getItem(){if(blocked)throw Error('privado');return saved},setItem(k,v){if(blocked)throw Error('privado');writes.push(v)}}
  });
  const initial=root.dataset.theme;
  listeners.DOMContentLoaded();
  function choose(i){for(const [n,c] of choices.entries())c.checked=n===i;boxEvents.change({target:choices[i]})}
  return {root,initial,choices,choose,picker,writes};
};
test('Atual é padrão; valores desconhecidos não ligam o tema alternativo',()=>{
  for(const saved of [null,'current','não reconhecido']){
    const x=start(saved);
    assert.equal(x.initial,undefined);
    assert.equal(x.choices[0].checked,true);
    assert.equal(x.picker.hidden,false);
    assert.deepEqual(x.writes,[]);
  }
});
test('Clássico persiste entre visitas e pode voltar a Atual',()=>{
  const x=start(null);x.choose(1);
  assert.equal(x.root.dataset.theme,'classic');
  const y=start(x.writes[0]);
  assert.equal(y.initial,'classic');
  assert.equal(y.choices[1].checked,true);
  y.choose(0);
  assert.equal(y.root.dataset.theme,undefined);
  assert.deepEqual(y.writes,['current']);
});
test('Sem armazenamento o seletor continua funcional nesta página',()=>{
  const x=start(null,true);x.choose(1);
  assert.equal(x.root.dataset.theme,'classic');
  x.choose(0);
  assert.equal(x.root.dataset.theme,undefined);
});
test('simulador local serve o tema com MIME JavaScript nas duas telas',async t=>{
  const {localApp}=await import('../local/server.mjs');
  const app=localApp(),origin=await app.listen();
  t.after(()=>app.close());
  const [script,css,...screens]=await Promise.all(['/theme.mjs','/theme.css','/','/painel'].map(path=>fetch(origin+path)));
  for(const res of [script,css,...screens])assert.equal(res.status,200);
  assert.match(script.headers.get('content-type'),/javascript/);
  assert.match(css.headers.get('content-type'),/text\/css/);
  for(const res of screens)assert.match(await res.text(),/<script src="\/theme.mjs"><\/script>/);
});
