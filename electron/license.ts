import {DatabaseSync} from 'node:sqlite';
import {existsSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';

/** Ativação pela Central de Licenças ArtiSys: e-mail e código de 6 dígitos. Só a ativação usa internet. */
export const PRODUCT='HOLERITE';
export const CENTRAL='https://pdv-artisys.sistema-artisys.workers.dev';
const EMAIL=/^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type LicenseMode='legacy'|'commercial';
export type Receipt={licenseId:string;accountEmail:string;product:string;installationId:string;expiresAt:string|null;activatedAt:string};
export type Vault={available():boolean;encrypt(text:string):Uint8Array;decrypt(bytes:Uint8Array):string};
export type Access={ok:true;mode:LicenseMode;offline?:boolean}|{ok:false;message:string};

/**
 * Quem já usava o sistema antes desta versão continua sem ativação, para sempre.
 * A marca fica dentro do banco: apagar o recibo de licença não transforma um cliente novo em antigo.
 */
export function licenseMode(databasePath:string):LicenseMode{
  if(!existsSync(databasePath))return 'commercial';
  const db=new DatabaseSync(databasePath,{timeout:5000});
  try{
    const has=(name:string)=>Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
    if(has('app_license')){
      const row=db.prepare('SELECT mode FROM app_license WHERE id=1').get() as {mode?:string}|undefined;
      return row?.mode==='legacy'?'legacy':'commercial';
    }
    if(!has('companies'))return 'commercial';
    writeMode(db,'legacy');
    return 'legacy';
  }finally{db.close();}
}
function writeMode(db:DatabaseSync,mode:LicenseMode){
  db.exec("CREATE TABLE IF NOT EXISTS app_license (id INTEGER PRIMARY KEY CHECK (id=1), mode TEXT NOT NULL CHECK (mode IN ('legacy','commercial')), created_at TEXT NOT NULL)");
  db.prepare('INSERT OR IGNORE INTO app_license (id,mode,created_at) VALUES (1,?,?)').run(mode,new Date().toISOString());
}
/** Chamado antes de o banco ser criado, para o cliente novo já nascer marcado. */
export function markCommercial(databasePath:string){
  const db=new DatabaseSync(databasePath,{timeout:5000});
  try{writeMode(db,'commercial');}finally{db.close();}
}

export function createLicensing({directory,databasePath,vault,fetchImpl=fetch,now=()=>new Date()}:{
  directory:string;databasePath:string;vault:Vault;fetchImpl?:typeof fetch;now?:()=>Date;
}){
  const receiptFile=join(directory,'licenca.bin'),idFile=join(directory,'instalacao.json');
  function installationId():string{
    try{const {id}=JSON.parse(readFileSync(idFile,'utf8'));if(/^holerite-[a-f0-9-]{36}$/.test(id))return id;}catch{/* primeira abertura */}
    const id='holerite-'+randomUUID();
    writeFileSync(idFile,JSON.stringify({id}),{mode:0o600});
    return id;
  }
  function readReceipt():Receipt|null{
    if(!existsSync(receiptFile)||!vault.available())return null;
    try{
      const receipt=JSON.parse(vault.decrypt(readFileSync(receiptFile))) as Receipt;
      return receipt.product===PRODUCT&&receipt.installationId===installationId()&&receipt.licenseId?receipt:null;
    }catch{return null;}
  }
  async function json(path:string,init:RequestInit={}):Promise<{ok:boolean;status:number;body:any}>{
    const response=await fetchImpl(CENTRAL+path,{...init,signal:AbortSignal.timeout(10_000)});
    return {ok:response.ok,status:response.status,body:await response.json().catch(()=>({}))};
  }
  /** Licença já confirmada continua valendo sem internet. Falta de rede nunca libera quem não ativou. */
  async function check():Promise<Access>{
    if(licenseMode(databasePath)==='legacy')return {ok:true,mode:'legacy'};
    const receipt=readReceipt();
    if(!receipt)return {ok:false,message:''};
    const expired={ok:false as const,message:'Sua licença venceu. Fale com a ArtiSys para renovar.'};
    try{
      const {ok,body}=await json('/v1/license/status?installationId='+encodeURIComponent(receipt.installationId)+'&product='+PRODUCT);
      if(ok&&body.product===PRODUCT&&typeof body.active==='boolean'){
        if(!body.active){
          rmSync(receiptFile,{force:true});
          return receipt.expiresAt&&Date.parse(receipt.expiresAt)<=now().getTime()?expired:{ok:false,message:'Esta licença não está mais ativa. Fale com a ArtiSys.'};
        }
        const expiresAt=body.expiresAt||null;
        if(expiresAt!==receipt.expiresAt)save({...receipt,expiresAt});
        return {ok:true,mode:'commercial'};
      }
    }catch{/* sem internet */}
    if(receipt.expiresAt&&Date.parse(receipt.expiresAt)<=now().getTime())return expired;
    return {ok:true,mode:'commercial',offline:true};
  }
  function save(receipt:Receipt){writeFileSync(receiptFile,vault.encrypt(JSON.stringify(receipt)),{mode:0o600});}
  async function activate(input:{email?:unknown;code?:unknown}):Promise<Receipt>{
    const email=String(input?.email??'').trim().toLowerCase(),code=String(input?.code??'').replace(/\D/g,'');
    if(!EMAIL.test(email)||email.length>254)throw new Error('Confira o e-mail.');
    if(code.length!==6)throw new Error('O código tem 6 números.');
    // Antes de gastar o código, que é de uso único.
    if(!vault.available())throw new Error('O Windows não liberou o armazenamento seguro. Reinicie o computador e tente de novo.');
    const id=installationId();
    let result:Awaited<ReturnType<typeof json>>;
    try{result=await json('/v1/activation/verify',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email,code,product:PRODUCT,installationId:id})});}
    catch{throw new Error('Não consegui falar com a ArtiSys. Confira a internet e tente de novo.');}
    const {ok,status,body}=result;
    if(!ok)throw new Error(status===400?'Código inválido ou vencido. Confira o e-mail da compra ou peça outro código.':String(body.error||'Não foi possível ativar agora. Tente de novo em instantes.'));
    if(body.product!==PRODUCT||body.accountEmail!==email||!body.licenseId)throw new Error('A resposta da ArtiSys não confere com este sistema.');
    const receipt:Receipt={licenseId:body.licenseId,accountEmail:email,product:PRODUCT,installationId:id,expiresAt:body.expiresAt||null,activatedAt:body.activatedAt||now().toISOString()};
    save(receipt);
    markCommercial(databasePath);
    return receipt;
  }
  return {check,activate};
}
