// Dependency-free HTTP harness. It runs the same Worker and schema against SQLite;
// use Wrangler as well when validating a real Cloudflare deployment.
import {createServer} from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {Readable} from 'node:stream';
import {existsSync,mkdirSync,readFileSync,promises as fs} from 'node:fs';
import {resolve,dirname,extname,sep} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import worker from '../src/worker.mjs';
const migrationFiles=['0001_initial.sql','0002_reminders.sql'];
const root = fileURLToPath(new URL('../public',import.meta.url));
const types = {'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.mjs':'text/javascript; charset=utf-8'};
export const demoKey = 'piloto-local-chave-de-teste-2026';
export function sqliteBinding(file=':memory:'){
  const sql=new DatabaseSync(file);
  sql.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  const cols=()=>sql.prepare("PRAGMA table_info(shop)").all().map(x=>x.name);
  const current=cols().includes('reminder_channel')?2:cols().length?1:0;
  for(const name of migrationFiles.slice(current)){
    const schema=readFileSync(new URL('../migrations/'+name,import.meta.url),'utf8');
    sql.exec('BEGIN');try{sql.exec(schema);sql.exec('COMMIT')}catch(e){sql.exec('ROLLBACK');throw e}
  }
  function prep(query,args=[]){
    const run=()=>{const r=sql.prepare(query).run(...args);return {meta:{changes:Number(r.changes)}}};
    return {bind:(...a)=>prep(query,a),first:async()=>sql.prepare(query).get(...args)??null,
      all:async()=>({results:sql.prepare(query).all(...args)}),run:async()=>run(),$run:run};
  }
  return {
    prepare:prep,sql,
    batch:async statements=>{
      sql.exec('BEGIN');
      try{const r=statements.map(s=>s.$run());sql.exec('COMMIT');return r}
      catch(e){sql.exec('ROLLBACK');throw e}
    }
  };
}
export function localApp({file=':memory:',key=demoKey,demo=true,config={}}={}){
  const DB=sqliteBinding(file);
  if(demo)DB.sql.prepare("UPDATE shop SET whatsapp='5500000000000' WHERE whatsapp=''").run();
  const env={DB,ADMIN_KEY:key,...config,ASSETS:{fetch:async req=>{
    let pathname;
    try{pathname=decodeURIComponent(new URL(req.url).pathname)}catch{return new Response('Página não encontrada',{status:404})}
    const f=resolve(root,'.'+pathname);
    if(!f.startsWith(root+sep)||!types[extname(f)])return new Response('Página não encontrada',{status:404});
    try{return new Response(req.method==='HEAD'?null:await fs.readFile(f),{headers:{'Content-Type':types[extname(f)]}})}
    catch{return new Response('Página não encontrada',{status:404})}
  }}};
  const server=createServer(async (inc,out)=>{
    try{
      const method=inc.method, headers={...inc.headers,'CF-Connecting-IP':inc.socket.remoteAddress||'local'};
      const body=['GET','HEAD'].includes(method)?undefined:Readable.toWeb(inc);
      const req=new Request('http://'+inc.headers.host+inc.url,{method,headers,body,...(body?{duplex:'half'}:{})});
      const r=await worker.fetch(req,env);
      out.writeHead(r.status,Object.fromEntries(r.headers));
      if(r.body)Readable.fromWeb(r.body).pipe(out);else out.end();
    }catch(e){if(!out.headersSent) out.writeHead(500);out.end('Falha no servidor local.');console.error(e.message)}
  });
  return {server,env,listen(port=0){return new Promise(r=>server.listen(port,'127.0.0.1',()=>r('http://127.0.0.1:'+server.address().port)))},
    close(){return new Promise(r=>{server.close(()=>{DB.sql.close();r()});server.closeAllConnections()})}};
}
if(process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const file=fileURLToPath(new URL('./data/demo.sqlite',import.meta.url));
  if(!existsSync(dirname(file)))mkdirSync(dirname(file),{recursive:true});
  const pi=process.argv.indexOf('--port');
  const app=localApp({file});const url=await app.listen(Number(pi>=0?process.argv[pi+1]:process.env.PORT)||8787);
  console.log('Agenda de TESTE: '+url+'\nPainel: '+url+'/painel\nChave local: '+demoKey+'\nUse somente dados fictícios; o número WhatsApp da demo não recebe mensagens.');
}
