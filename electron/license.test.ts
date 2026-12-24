import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,existsSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {HoleriteDatabase} from './database';
import {createLicensing,licenseMode,PRODUCT} from './license';

const EMAIL='cliente@example.com';
function setup(t:test.TestContext,central:(url:string,init?:any)=>Response|Promise<Response>,extra:{vault?:boolean;now?:()=>Date}={}){
  const directory=mkdtempSync(join(tmpdir(),'holerite-licenca-'));t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const databasePath=join(directory,'holerites.sqlite'),calls:string[]=[];
  const vault={available:()=>extra.vault!==false,encrypt:(s:string)=>Buffer.from(s).map(b=>b^90),decrypt:(b:Uint8Array)=>Buffer.from(b).map(x=>x^90).toString()};
  const build=(answer=central)=>createLicensing({directory,databasePath,vault,now:extra.now,fetchImpl:(async(url:any,init:any)=>{calls.push(String(url));return answer(String(url),init);}) as typeof fetch});
  return {directory,databasePath,calls,build,licensing:build()};
}
const activated=(expiresAt:string|null=null)=>(url:string,init?:any)=>url.includes('/verify')
  ?Response.json({licenseId:'license-1',accountEmail:JSON.parse(init.body).email,product:PRODUCT,expiresAt,activatedAt:'2026-12-24T12:00:00Z'})
  :Response.json({product:PRODUCT,active:true,expiresAt});
const offline=()=>{throw new Error('sem rede');};

test('quem já usava o sistema continua sem ativação e sem consultar a internet',async t=>{
  const s=setup(t,offline);
  new HoleriteDatabase(s.databasePath).close();
  assert.deepEqual(await s.licensing.check(),{ok:true,mode:'legacy'});
  assert.deepEqual(await s.build().check(),{ok:true,mode:'legacy'});
  assert.equal(s.calls.length,0);
});
test('instalação nova pede ativação, ativa e continua valendo sem internet',async t=>{
  const s=setup(t,activated());
  assert.deepEqual(await s.licensing.check(),{ok:false,message:''});
  assert.equal(existsSync(s.databasePath),false,'não cria o banco antes de ativar');
  await s.licensing.activate({email:' Cliente@Example.com ',code:'123 456'});
  assert.ok(!readFileSync(join(s.directory,'licenca.bin'),'utf8').includes(EMAIL));
  new HoleriteDatabase(s.databasePath).close();
  assert.deepEqual(await s.build().check(),{ok:true,mode:'commercial'});
  assert.deepEqual(await s.build(offline).check(),{ok:true,mode:'commercial',offline:true});
});
test('apagar o recibo não transforma cliente novo em antigo',async t=>{
  const s=setup(t,activated());
  await s.licensing.activate({email:EMAIL,code:'123456'});
  new HoleriteDatabase(s.databasePath).close();
  rmSync(join(s.directory,'licenca.bin'));
  assert.equal(licenseMode(s.databasePath),'commercial');
  assert.equal((await s.build(offline).check()).ok,false);
});
test('licença cancelada na Central deixa de valer, inclusive depois sem internet',async t=>{
  const s=setup(t,activated());
  await s.licensing.activate({email:EMAIL,code:'123456'});
  const revoked=await s.build(()=>Response.json({product:PRODUCT,active:false})).check();
  assert.equal(revoked.ok,false);assert.match((revoked as {message:string}).message,/não está mais ativa/);
  assert.equal((await s.build(offline).check()).ok,false);
});
test('erro da Central não derruba licença confirmada; vencimento vale mesmo sem internet',async t=>{
  let clock=new Date('2026-12-24T12:00:00Z');
  const s=setup(t,activated('2027-12-24T23:59:59.999Z'),{now:()=>clock});
  await s.licensing.activate({email:EMAIL,code:'123456'});
  assert.equal((await s.build(()=>new Response('x',{status:503})).check()).ok,true);
  clock=new Date('2028-01-01T00:00:00Z');
  const expired=await s.build(offline).check();
  assert.equal(expired.ok,false);assert.match((expired as {message:string}).message,/venceu/);
});
test('dado inválido ou cofre indisponível não gasta o código, e recusa vira aviso claro',async t=>{
  const s=setup(t,activated());
  await assert.rejects(s.licensing.activate({email:'x',code:'123456'}),/e-mail/);
  await assert.rejects(s.licensing.activate({email:EMAIL,code:'123'}),/6 números/);
  assert.equal(s.calls.length,0);
  const locked=setup(t,activated(),{vault:false});
  await assert.rejects(locked.licensing.activate({email:EMAIL,code:'123456'}),/armazenamento seguro/);
  assert.equal(locked.calls.length,0);
  await assert.rejects(s.build(()=>Response.json({error:'x'},{status:400})).activate({email:EMAIL,code:'123456'}),/inválido ou vencido/);
  await assert.rejects(s.build(offline).activate({email:EMAIL,code:'123456'}),/internet/);
  assert.equal((await s.build().check()).ok,false);
});
