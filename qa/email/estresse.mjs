import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {emailAddress} from '../../src/reminders.mjs';

const gs = runInNewContext(readFileSync(new URL('../../integrations/google-mail.gs',import.meta.url),'utf8')+'\nemailAddress;');
const groups = [
 ['válido: ponto, + e subdomínio',i=>['Cliente.'+i+'+Agenda@bairro-'+i+'.example.invalid',true]],
 ['inválido: ponto no início',i=>['.cliente'+i+'@example.invalid',false]],
 ['inválido: ponto no fim',i=>['cliente'+i+'.@example.invalid',false]],
 ['inválido: pontos consecutivos',i=>['cliente'+i+'..agenda@example.invalid',false]],
 ['inválido: rótulo inicial com hífen',i=>['cliente@-bairro'+i+'.example.invalid',false]],
 ['inválido: rótulo final com hífen',i=>['cliente@sub.bairro'+i+'-.invalid',false]],
 ['inválido: espaço/controle no meio',i=>['cliente'+i+(i%2?'\r':' ')+'@example.invalid',false]],
 ['inválido: arroba adicional',i=>['cliente'+i+'@bairro@example.invalid',false]],
 ['inválido: controle no fim',i=>['cliente'+i+'@example.invalid'+(i%2?'\n':'\t'),false]],
 ['inválido: rótulo de domínio longo',i=>['cliente@'+('bairro'+i).padEnd(64,'x')+'.example.invalid',false]]
];
const results=[],seen=new Set();
for (const [name,make] of groups) {
 let passed=0,failed=0;const examples=[];
 for(let i=0;i<1000;i++){
  const [email,valid]=make(i);assert.ok(!seen.has(email));seen.add(email);
  try{const expected=valid?email:null;assert.equal(emailAddress(email),expected);assert.equal(gs(email),expected);passed++;}
  catch(e){failed++;if(examples.length<5)examples.push({i,error:e.message});}
 }
 results.push({name,passed,failed,examples});
}
const report={executed:seen.size,passed:results.reduce((n,x)=>n+x.passed,0),failed:results.reduce((n,x)=>n+x.failed,0),coverage:'Worker e adaptador de e-mail em memória; nenhuma mensagem enviada.',results};
if(process.argv[2])writeFileSync(process.argv[2],JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify(report));
process.exitCode=report.failed?1:0;
