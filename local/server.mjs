// Dependency-free HTTP harness. It runs the same Worker and schema against SQLite;
// use Wrangler as well when validating a real Cloudflare deployment.
import {createServer} from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {Readable} from 'node:stream';
import {existsSync,mkdirSync,readFileSync,promises as fs} from 'node:fs';
import {resolve,dirname,extname,sep} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import worker from '../src/worker.mjs';
export const migrationFiles=['0001_initial.sql','0002_reminders.sql','0003_barbers.sql','0004_fase3.sql'];
const root = fileURLToPath(new URL('../public',import.meta.url));
const types = {'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.mjs':'text/javascript; charset=utf-8'};
export const demoKey = 'piloto-local-chave-de-teste-2026';
export const localConfigKeys=['PUBLIC_ORIGIN','TRUST_PROXY','REMINDER_EMAIL_URL','REMINDER_EMAIL_SECRET','REMINDER_WHATSAPP_ENABLED',
  'WHATSAPP_PHONE_NUMBER_ID','WHATSAPP_ACCESS_TOKEN','WHATSAPP_TEMPLATE_NAME','WHATSAPP_API_VERSION'];
export const trustProxy = value=>value===true||value===1||(typeof value==='string'&&['true','1'].includes(value.trim().toLowerCase()));
// A chave fixa da demo local nunca pode ser promovida a chave de produção.
export function productionAdminKey(value,demo=demoKey){
  return typeof value==='string'&&value.length>=24&&value!==demo?value:null;
}
function parseEnv(text){
  const out={};
  for(const raw of String(text).replace(/^\uFEFF/,'').split(/\r?\n/)){
    const line=raw.trim();
    if(!line||line.startsWith('#'))continue;
    const m=line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if(!m)continue;
    const key=m[1]; let value=m[2].trim();
    if(value.startsWith('"')){
      const end=value.lastIndexOf('"');
      if(end>0){
        value=value.slice(1,end).replace(/\\([nrt"\\])/g,(_,c)=>({n:'\n',r:'\r',t:'\t','"':'"','\\':'\\'}[c]));
      }
    }else if(value.startsWith("'")){
      const end=value.lastIndexOf("'");
      if(end>0)value=value.slice(1,end);
    }else{
      value=value.replace(/\s+#.*$/,'').trim();
    }
    out[key]=value;
  }
  return out;
}
export function loadEnvFile(file=fileURLToPath(new URL('../.env',import.meta.url)),target=process.env){
  if(!existsSync(file))return {};
  const values=parseEnv(readFileSync(file,'utf8'));
  for(const [key,value] of Object.entries(values)){
    if(!Object.hasOwn(target,key))target[key]=value;
  }
  return values;
}
export function sqliteBinding(file=':memory:'){
  const sql=new DatabaseSync(file);
  sql.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  const tables=()=>sql.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(x=>x.name);
  const cols=()=>sql.prepare("PRAGMA table_info(shop)").all().map(x=>x.name);
  const names=tables();
  const current=names.includes('audit_log')?4:names.includes('barbers')?3:cols().includes('reminder_channel')?2:cols().length?1:0;
  for(const name of migrationFiles.slice(current)){
    const schema=readFileSync(new URL('../migrations/'+name,import.meta.url),'utf8');
    sql.exec('BEGIN IMMEDIATE');try{sql.exec(schema);sql.exec('COMMIT')}catch(e){sql.exec('ROLLBACK');throw e}
  }
  function prep(query,args=[]){
    const run=()=>{const r=sql.prepare(query).run(...args);return {meta:{changes:Number(r.changes)}}};
    return {bind:(...a)=>prep(query,a),first:async()=>sql.prepare(query).get(...args)??null,
      all:async()=>({results:sql.prepare(query).all(...args)}),run:async()=>run(),$run:run};
  }
  return {
    prepare:prep,sql,
    batch:async statements=>{
      sql.exec('BEGIN IMMEDIATE');
      try{const r=statements.map(s=>s.$run());sql.exec('COMMIT');return r}
      catch(e){sql.exec('ROLLBACK');throw e}
    }
  };
}
export function localApp({file=':memory:',key=demoKey,demo=true,config={}}={}){
  if(!demo&&key===demoKey)throw new Error('A chave demo fixa não pode ser usada em produção. Defina uma ADMIN_KEY própria.');
  const DB=sqliteBinding(file);
  if(demo)DB.sql.prepare("UPDATE shop SET whatsapp='5500000000000' WHERE whatsapp=''").run();
  const env={DB,ADMIN_KEY:key,...(demo&&key===demoKey?{ALLOW_DEMO_KEY:'true'}:{}),...config,ASSETS:{fetch:async req=>{
    let pathname;
    try{pathname=decodeURIComponent(new URL(req.url).pathname)}catch{return new Response('Página não encontrada',{status:404})}
    const f=resolve(root,'.'+pathname);
    if(!f.startsWith(root+sep)||!types[extname(f)])return new Response('Página não encontrada',{status:404});
    try{return new Response(req.method==='HEAD'?null:await fs.readFile(f),{headers:{'Content-Type':types[extname(f)]}})}
    catch{return new Response('Página não encontrada',{status:404})}
  }}};
  const server=createServer(async (inc,out)=>{
    try{
      const method=inc.method;
      const remote=inc.socket.remoteAddress||'local';
      const trusted=trustProxy(env.TRUST_PROXY);
      const headers={...inc.headers};
      delete headers['cf-connecting-ip'];
      if(!trusted){
        delete headers['x-forwarded-for'];delete headers['x-forwarded-proto'];delete headers['x-forwarded-host'];
      }
      const forwardedFor=trusted?String(inc.headers['x-forwarded-for']||'').split(',')[0].trim().slice(0,128):'';
      headers['cf-connecting-ip']=forwardedFor||remote;
      const body=['GET','HEAD'].includes(method)?undefined:Readable.toWeb(inc);
      const req=new Request('http://'+(inc.headers.host||'127.0.0.1')+inc.url,{method,headers,body,...(body?{duplex:'half'}:{})});
      const r=await worker.fetch(req,env);
      out.writeHead(r.status,Object.fromEntries(r.headers));
      if(r.body)Readable.fromWeb(r.body).pipe(out);else out.end();
    }catch(e){if(!out.headersSent) out.writeHead(500);out.end('Falha no servidor local.');console.error(e.message)}
  });
  return {server,env,listen(port=0,host='127.0.0.1'){return new Promise(r=>server.listen(port,host,()=>r('http://127.0.0.1:'+server.address().port)))},
    close(){return new Promise(r=>{server.close(()=>{DB.sql.close();r()});server.closeAllConnections()})}};
}
if(process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  loadEnvFile();
  // DB_FILE permite guardar o SQLite fora do projeto (ex.: volume /data no Docker).
  const file=process.env.DB_FILE?.trim()||fileURLToPath(new URL('./data/demo.sqlite',import.meta.url));
  if(!existsSync(dirname(file)))mkdirSync(dirname(file),{recursive:true});
  const pi=process.argv.indexOf('--port');
  const rawKey=typeof process.env.ADMIN_KEY==='string'?process.env.ADMIN_KEY.trim():'';
  const envKey=rawKey?productionAdminKey(rawKey):null;
  if(rawKey&&!envKey){
    console.error('ADMIN_KEY inválida: use uma chave única com pelo menos 24 caracteres e diferente da chave demo fixa.');
    process.exit(1);
  }
  const config={};
  for(const k of localConfigKeys)if(process.env[k]!==undefined)config[k]=process.env[k];
  const app=localApp({file,key:envKey||demoKey,demo:!envKey,config});
  // HOST=0.0.0.0 é usado no container; o padrão continua restrito ao loopback.
  const host=process.env.HOST?.trim()||'127.0.0.1';
  // Segurança (MED-01): expor fora do loopback exige chave própria. Sem ADMIN_KEY
  // válida a demo usaria a chave pública fixa em todas as interfaces da máquina
  // (ex.: VPS com docker compose), abrindo o painel a qualquer um na rede.
  const loopbackHosts=['127.0.0.1','localhost','[::1]','::1'];
  if(!loopbackHosts.includes(host.toLowerCase())&&!envKey){
    console.error('Servidor recusado: HOST="'+host+'" não é loopback e não há ADMIN_KEY válida.\n'+
      'Defina ADMIN_KEY no .env (24+ caracteres, única e diferente da chave demo) ou use HOST=127.0.0.1 para a demo local.');
    process.exit(1);
  }
  const url=await app.listen(Number(pi>=0?process.argv[pi+1]:process.env.PORT)||8787,host);
  console.log('Agenda de TESTE: '+url+'\nPainel: '+url+'/painel\n'+
    (envKey?'Chave do painel carregada do .env.':'Chave local: '+demoKey)+
    '\nUse somente dados fictícios; o número WhatsApp da demo não recebe mensagens.');
}
