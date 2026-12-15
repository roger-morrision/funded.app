// Persisted public synthetic chain bytes only. No policy consent, auth cookie,
// credential, QA seed, owner brand or validator execution is represented here.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {open,readFile} from 'node:fs/promises';
import {PublicKey,VersionedMessage} from '@solana/web3.js';
import bs58 from 'bs58';
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const canonical=value=>Buffer.from(JSON.stringify(value));
function exact(value,names){assert(value&&Object.getPrototypeOf(value)===Object.prototype);const d=Object.getOwnPropertyDescriptors(value);
 assert(Reflect.ownKeys(d).length===names.length&&names.every(name=>d[name]?.enumerable&&Object.hasOwn(d[name],'value')),'Exact restart data fields required.');return Object.fromEntries(names.map(name=>[name,d[name].value]));}
export function promotionRestartResumeInput(value){const input=exact(value,['mint','preparationId']);assert(typeof input.mint==='string'&&String(new PublicKey(input.mint))===input.mint&&/^[a-f0-9]{64}$/.test(input.preparationId),'Exact public restart identifiers required.');return input;}
const metaNames=new Set(['err','fee','preBalances','postBalances','loadedAddresses','preTokenBalances','postTokenBalances','innerInstructions','logMessages','computeUnitsConsumed','costUnits','rewards']);
export function encodePromotionRestartBank(value){
 const body={version:1,kind:'paid-promotion-synthetic-restart-bank',genesisHash:value.genesisHash,baseline:value.baseline,slot:value.slot,blockTime:value.blockTime,
  accounts:[...value.accounts].map(([address,account])=>({address,owner:String(account.owner),lamports:account.lamports,executable:account.executable,dataBase64:Buffer.from(account.data).toString('base64')})).sort((a,b)=>a.address.localeCompare(b.address)),
  transactions:[...value.transactions].map(([signature,tx])=>{assert(Object.keys(tx.meta).every(name=>metaNames.has(name)),'Public native metadata fields only.');return{signature,slot:tx.slot,blockTime:tx.blockTime,
   messageBase64:Buffer.from(tx.transaction.message.serialize()).toString('base64'),signatures:tx.transaction.signatures,meta:JSON.parse(JSON.stringify(tx.meta))};}).sort((a,b)=>a.signature.localeCompare(b.signature))};
 const bytes=canonical({body,sha256:digest(canonical(body))});decodePromotionRestartBank(bytes);return bytes;
}
export function decodePromotionRestartBank(bytes){
 assert(Buffer.isBuffer(bytes)&&bytes.length<=32*1024*1024,'Bounded public restart bank required.');const envelope=exact(JSON.parse(bytes),['body','sha256']);
 assert(envelope.sha256===digest(canonical(envelope.body)),'Persisted restart bank digest differs.');
 const body=exact(envelope.body,['version','kind','genesisHash','baseline','slot','blockTime','accounts','transactions']);
 assert(body.version===1&&body.kind==='paid-promotion-synthetic-restart-bank'&&typeof body.genesisHash==='string'&&Number.isSafeInteger(body.slot)&&Number.isSafeInteger(body.blockTime));
 exact(body.baseline,['slot','blockhash']);assert(Number.isSafeInteger(body.baseline.slot)&&body.slot>=body.baseline.slot&&String(new PublicKey(body.baseline.blockhash))===body.baseline.blockhash);
 assert(Array.isArray(body.accounts)&&body.accounts.length<=512&&Array.isArray(body.transactions)&&body.transactions.length<=16);
 const accounts=new Map(),transactions=new Map();
 for(const raw of body.accounts){const row=exact(raw,['address','owner','lamports','executable','dataBase64']);assert(!accounts.has(row.address)&&String(new PublicKey(row.address))===row.address&&String(new PublicKey(row.owner))===row.owner);
  assert(Number.isSafeInteger(row.lamports)&&row.lamports>=0&&typeof row.executable==='boolean'&&typeof row.dataBase64==='string');const data=Buffer.from(row.dataBase64,'base64');assert(data.toString('base64')===row.dataBase64&&data.length<=2*1024*1024);
  accounts.set(row.address,{owner:new PublicKey(row.owner),lamports:row.lamports,executable:row.executable,data});
 }
 for(const raw of body.transactions){const row=exact(raw,['signature','slot','blockTime','messageBase64','signatures','meta']),message=VersionedMessage.deserialize(Buffer.from(row.messageBase64,'base64'));
  assert(!transactions.has(row.signature)&&Number.isSafeInteger(row.slot)&&row.slot<=body.slot&&Number.isSafeInteger(row.blockTime)&&Buffer.from(message.serialize()).toString('base64')===row.messageBase64);
  assert(Array.isArray(row.signatures)&&row.signatures.length===message.header.numRequiredSignatures&&row.signatures.every(signature=>typeof signature==='string'&&bs58.decode(signature).length===64));
  assert(row.meta&&Object.getPrototypeOf(row.meta)===Object.prototype&&Object.keys(row.meta).every(name=>metaNames.has(name)));
  transactions.set(row.signature,{slot:row.slot,blockTime:row.blockTime,transaction:{message,signatures:row.signatures},meta:row.meta});
 }
 return{...body,accounts,transactions};
}
export async function writePromotionRestartBank(path,value){const bytes=encodePromotionRestartBank(value),file=await open(path,'wx',0o600);try{await file.writeFile(bytes);await file.sync();}finally{await file.close();}return{sha256:digest(bytes),bytes:bytes.length};}
export function promotionRestartRPCTransaction(row){
 if(!row)return null;const m=row.transaction.message,version=m.version,keys=m.staticAccountKeys||m.accountKeys,instructions=m.compiledInstructions?.map(ix=>({programIdIndex:ix.programIdIndex,accounts:Array.from(ix.accountKeyIndexes),data:bs58.encode(ix.data)}))||m.instructions;
 // The SDK requires this nullable display field in its JSON envelope. Exact
 // raw token units/decimals and persisted native evidence remain unchanged.
 const meta={...row.meta};for(const side of ['preTokenBalances','postTokenBalances'])if(Array.isArray(meta[side]))meta[side]=meta[side].map(balance=>({...balance,
  uiTokenAmount:{...balance.uiTokenAmount,...(Object.hasOwn(balance.uiTokenAmount,'uiAmount')?{}:{uiAmount:null})}}));
 return{slot:row.slot,blockTime:row.blockTime,version:version===0?0:'legacy',transaction:{signatures:row.transaction.signatures,message:{header:m.header,accountKeys:keys.map(String),recentBlockhash:m.recentBlockhash,instructions,
  ...(version===0?{addressTableLookups:m.addressTableLookups.map(lookup=>({accountKey:String(lookup.accountKey),writableIndexes:Array.from(lookup.writableIndexes),readonlyIndexes:Array.from(lookup.readonlyIndexes)}))}:{})}},meta};
}
export async function openPromotionRestartRPC(t,{snapshotPath}){
 const calls=[],denied=[];let failure;
 const server=createServer((req,res)=>{void(async()=>{
  let text='';for await(const chunk of req){text+=chunk;assert(text.length<=32768);}const input=JSON.parse(text),{method,params=[]}=input;calls.push(method);
  const bank=decodePromotionRestartBank(await readFile(snapshotPath)),account=address=>{const row=bank.accounts.get(address);return row?{owner:String(row.owner),executable:row.executable,lamports:row.lamports,data:[row.data.toString('base64'),'base64'],rentEpoch:0,space:row.data.length}:null;};let result;
  switch(method){
   case'getGenesisHash':result=bank.genesisHash;break;
   case'getSlot':result=bank.slot;break;
   case'getBlock':assert.equal(params[0],bank.baseline.slot);result={blockhash:bank.baseline.blockhash,previousBlockhash:bank.baseline.blockhash,parentSlot:bank.baseline.slot-1,blockTime:bank.blockTime,blockHeight:100,rewards:[]};break;
   case'getMultipleAccounts':result={context:{slot:bank.slot},value:params[0].map(account)};break;
   case'getAccountInfo':result={context:{slot:bank.slot},value:account(params[0])};break;
   case'getBalance':result={context:{slot:bank.slot},value:bank.accounts.get(params[0])?.lamports||0};break;
   case'getBlockTime':result=bank.blockTime;break;
   case'getSignatureStatuses':result={context:{slot:bank.slot},value:params[0].map(signature=>{const tx=bank.transactions.get(signature);return tx?{slot:tx.slot,confirmations:null,err:tx.meta.err,confirmationStatus:'finalized'}:null;})};break;
   case'getTransaction':result=promotionRestartRPCTransaction(bank.transactions.get(params[0]));break;
   default:denied.push(method);throw Error('Forbidden restart RPC method '+method);
  }
  res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({jsonrpc:'2.0',id:input.id,result}));
 })().catch(error=>{failure=error;if(!res.headersSent)res.writeHead(500,{'content-type':'application/json'});res.end(JSON.stringify({error:'Persisted synthetic restart bank refused request.'}));});});
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});let closed=false;
 const close=async()=>{if(closed)return;closed=true;server.closeAllConnections();await new Promise(resolve=>server.close(resolve));};t.after(close);
 return{url:`http://127.0.0.1:${server.address().port}`,calls,denied,close,assert(){assert.equal(failure,undefined);assert.deepEqual(denied,[]);}};
}
