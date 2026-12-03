// Testa a Edge Function com banco, PDF e SMTP simulados. Não envia mensagens reais.
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { stripTypeScriptTypes } from 'node:module';

const source = stripTypeScriptTypes(fs.readFileSync('supabase/functions/certificados/index.ts', 'utf8').replace(/^import .*;\r?\n/gm, ''));
let kind, allowed, pdfFails, sent, modules, updateFails, queryFails;
const cert = { id:'1', code:'a'.repeat(32), cpf:'00000000000', training_id:'evento', full_name:'Participante' };
function reset() { kind='evento'; allowed=true; pdfFails=false; sent=[]; modules=[];updateFails=false;queryFails=false; }
const db = { from(table) {
  let update=false;
  const q={ select(){return q;},eq(){return q;},in(){return q;},order(){return q;},limit(){return q;},update(){update=true;return q;},insert(){return q;},maybeSingle(){return Promise.resolve(result());},then(resolve,reject){return Promise.resolve(result()).then(resolve,reject);} };
  function result() {
    if(update) return {error:updateFails?new Error('registro indisponível'):null};
    if(table==='trainings') return {data:{kind,number:2,data:{title:'Webinar de teste'}}};
    if(table==='people') return {data:{full_name:'Participante',email:'cadastro@example.org'}};
    if(table==='attendance') return {data:{email:'presenca@example.org'}};
    if(table==='certificates') return {data:[cert],error:queryFails?new Error('consulta indisponível'):null};
    return {data:null};
  } return q;
} };
let handler;
const context={Request,Response,Map,WeakMap,console,
  Deno:{env:{get:k=>k},serve:fn=>handler=fn},
  createClient:(_url,key)=>key==='SUPABASE_SERVICE_ROLE_KEY'?db:{auth:{getUser:async()=>({data:{user:{id:'staff'}}})},rpc:async(_name,p)=>{modules.push(p.p_module);return {data:allowed};}},
  certificateReleased:async()=>true,
  ensureCertificatePdf:async()=>{if(pdfFails) throw new Error('PDF indisponível');return {bytes:new Uint8Array([1])};},
  pdfAttachment:x=>x,siteOf:async()=>'https://example.org',esc:x=>x,maskCpf:x=>x,layout:(...args)=>JSON.stringify(args),
  send:async(...args)=>sent.push(args)
};
vm.runInNewContext(source,context);
async function run(codes=[cert.code]) {return handler(new Request('https://example.org',{method:'POST',headers:{Authorization:'Bearer test'},body:JSON.stringify({action:'email',codes})}));}
reset();let r=await (await run()).json();assert.equal(r.sent,1);assert.equal(modules[0],'eventos');assert.equal(sent[0][0],'presenca@example.org');assert.match(sent[0][1],/Webinar de teste/);assert.equal(sent[0][3].length,1);
reset();allowed=false;r=await(await run()).json();assert.equal(r.failed.length,1);assert.equal(sent.length,0);
reset();pdfFails=true;r=await(await run()).json();assert.equal(r.failed.length,1);assert.equal(sent.length,0);
reset();kind='capacitacao';pdfFails=true;r=await(await run()).json();assert.equal(r.sent,1);assert.equal(modules[0],'avaliacao');assert.equal(sent[0][0],'cadastro@example.org');
reset();updateFails=true;r=await(await run()).json();assert.match(r.failed[0].error,/E-mail enviado/);
reset();queryFails=true;assert.equal((await run()).status,500);
reset();r=await(await run(['b'.repeat(32)])).json();assert.ok(r.failed.some(f=>f.error==='Certificado não encontrado'));
console.log('PASS: permissões, destinatário, assunto, anexo, falhas de PDF/banco e compatibilidade com capacitações.');

// O cliente divide lotes em dez e conserva progresso de falhas parciais.
let batches=[];let progresses=[];
const browser={window:{},SUPABASE_CONFIG:{url:'https://example.org',anonKey:'public'},CapacitaTE:{supabaseClient:{get:()=>({auth:{getSession:async()=>({data:{session:{access_token:'test'}}})}})}},fetch:async(_url,options)=>{
  const codes=JSON.parse(options.body).codes;batches.push(codes);
  return {ok:true,json:async()=>({sent:codes.length-1,failed:[{code:codes[0],error:'falha simulada'}]})};
}};
vm.runInNewContext(fs.readFileSync('js/core/certificateStore.js','utf8'),browser);
const batchResult=await browser.CapacitaTE.certificateStore.email(Array.from({length:23},(_,i)=>String(i)),(...p)=>progresses.push(p));
assert.deepEqual(batches.map(b=>b.length),[10,10,3]);assert.equal(batchResult.sent,20);assert.equal(batchResult.failed.length,3);assert.equal(progresses[2][0],20);
console.log('PASS: lotes 10/10/3, progresso e falhas parciais.');
