// Actual installed SDK parser; the RPC transport below is in-process only.
// No sockets, SQL, signatures, sends or native acceptance are represented.
import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {Connection,PublicKey,TransactionMessage} from '@solana/web3.js';
import bs58 from 'bs58';
import {custodyPromotionBuildFixture} from './helpers/custody-promotion-build-fixture.mjs';
import {buildCustodyPromotionLaunchTransaction} from '../server/custody-launch-promotion-build.mjs';
import {encodePromotionRestartBank,promotionRestartRPCTransaction} from './helpers/custody-promotion-restart-bank.mjs';

async function transactionFixture(t){
 const f=custodyPromotionBuildFixture(t),built=await buildCustodyPromotionLaunchTransaction(f.options),message=built.transaction.message,loaded=message.resolveAddressTableLookups([f.state.table]),
  keys=[...message.staticAccountKeys,...loaded.writable,...loaded.readonly],amount=f.options.nativeQuote.burnBaseUnits,
  token={accountIndex:keys.map(String).indexOf(String(f.richAta)),mint:String(f.fundedMint),owner:String(f.payer.publicKey),programId:f.options.nativeQuote.tokenProgram,uiTokenAmount:{amount,decimals:6}};
 const row={slot:1001,blockTime:1800000000,transaction:{message,signatures:built.transaction.signatures.map(value=>bs58.encode(value))},
  meta:{err:null,fee:10000,preBalances:keys.map(()=>2000000),postBalances:keys.map(()=>2000000),loadedAddresses:loaded,logMessages:[],innerInstructions:[],preTokenBalances:[structuredClone(token)],postTokenBalances:[structuredClone(token)]}};
 return{...f,row};
}
function parser(t,result){
 const connection=new Connection('http://127.0.0.1:1');let calls=0;
 t.mock.method(connection,'_rpcRequest',async(method)=>{assert.equal(method,'getTransaction');calls++;return{jsonrpc:'2.0',id:'offline',result:JSON.parse(JSON.stringify(result))};});
 return{connection,count:()=>calls};
}

test('restart transaction JSON satisfies the actual SDK without changing token units native money message or signatures',async t=>{
 const f=await transactionFixture(t),before=encodePromotionRestartBank({genesisHash:f.pins.genesisHash,baseline:{slot:1000,blockhash:String(PublicKey.default)},slot:1002,blockTime:f.row.blockTime,accounts:new Map(),transactions:new Map([[f.row.transaction.signatures[0],f.row]])}),
  result=promotionRestartRPCTransaction(f.row),p=parser(t,result),tx=await p.connection.getTransaction(f.row.transaction.signatures[0],{commitment:'finalized',maxSupportedTransactionVersion:1});
 assert(Buffer.from(tx.transaction.message.serialize()).equals(Buffer.from(f.row.transaction.message.serialize())));assert.deepEqual(tx.transaction.signatures,f.row.transaction.signatures);
 assert.equal(tx.meta.fee,f.row.meta.fee);assert.deepEqual(tx.meta.preBalances,f.row.meta.preBalances);assert.deepEqual(tx.meta.postBalances,f.row.meta.postBalances);assert.equal(tx.meta.err,null);
 for(const side of ['preTokenBalances','postTokenBalances']){assert.equal(tx.meta[side][0].uiTokenAmount.amount,f.row.meta[side][0].uiTokenAmount.amount);assert.equal(tx.meta[side][0].uiTokenAmount.decimals,6);assert.equal(tx.meta[side][0].uiTokenAmount.uiAmount,null);assert.equal(Object.hasOwn(f.row.meta[side][0].uiTokenAmount,'uiAmount'),false);}
 assert.equal(p.count(),1);assert.equal(promotionRestartRPCTransaction(null),null);
 const after=encodePromotionRestartBank({genesisHash:f.pins.genesisHash,baseline:{slot:1000,blockhash:String(PublicKey.default)},slot:1002,blockTime:f.row.blockTime,accounts:new Map(),transactions:new Map([[f.row.transaction.signatures[0],f.row]])});assert(before.equals(after));
});

test('restart JSON keeps present token displays native errors and malformed required fields visible to the actual SDK',async t=>{
 const f=await transactionFixture(t);f.row.meta.preTokenBalances[0].uiTokenAmount.uiAmount=1.5;f.row.meta.postTokenBalances[0].uiTokenAmount.uiAmount=null;
 f.row.meta.err={InstructionError:[0,'Custom']};const result=promotionRestartRPCTransaction(f.row),p=parser(t,result),parsed=await p.connection.getTransaction(f.row.transaction.signatures[0]);
 assert.equal(parsed.meta.preTokenBalances[0].uiTokenAmount.uiAmount,1.5);assert.deepEqual(parsed.meta.err,f.row.meta.err);
 const faults=[r=>{r.meta.preTokenBalances[0].uiTokenAmount.amount=1;},r=>{r.meta.postTokenBalances[0].uiTokenAmount.decimals='6';},r=>{r.meta.preTokenBalances[0].uiTokenAmount.uiAmount='1';},r=>{r.meta.fee='10000';},r=>{r.meta.preBalances[0]='1';},r=>{r.meta.postBalances[0]='1';},r=>{r.meta.loadedAddresses.writable[0]='invalid';},r=>{r.meta.logMessages=[1];},r=>{r.meta.innerInstructions=[{index:0,instructions:[{programIdIndex:0,accounts:[0],data:1}]}];},r=>{r.transaction.signatures=[1];},r=>{r.version=2;}];
 for(const change of faults){const bad=JSON.parse(JSON.stringify(result));change(bad);const q=parser(t,bad);await assert.rejects(q.connection.getTransaction(f.row.transaction.signatures[0]),undefined,'Malformed SDK input must not become valid JSON.');}
});

test('every readonly restart bank method crosses the actual SDK parser without a socket and legacy receipts retain their exact message',async t=>{
 const f=await transactionFixture(t),legacy=new TransactionMessage({payerKey:f.payer.publicKey,recentBlockhash:String(PublicKey.default),instructions:[]}).compileToLegacyMessage(),legacySignature=bs58.encode(new Uint8Array(64).fill(1)),
  legacyRow={...f.row,transaction:{message:legacy,signatures:[legacySignature]},meta:{err:null,fee:5000,preBalances:[2000000],postBalances:[1995000],loadedAddresses:{writable:[],readonly:[]},preTokenBalances:[],postTokenBalances:[]}},
  accounts=new Map([[String(f.payer.publicKey),{owner:PublicKey.default,executable:false,lamports:2000000,data:Buffer.from([1,2,3])}]]),
  bytes=encodePromotionRestartBank({genesisHash:f.pins.genesisHash,baseline:{slot:1000,blockhash:String(PublicKey.default)},slot:1002,blockTime:1800000000,accounts,transactions:new Map([[f.row.transaction.signatures[0],f.row],[legacySignature,legacyRow]])});
 const controlURL='data:text/javascript,'+encodeURIComponent('export const state={};')+'#'+crypto.randomUUID(),{state}=await import(controlURL);state.bytes=bytes;
 const url=new URL('./helpers/custody-promotion-restart-bank.mjs?offline='+crypto.randomUUID(),import.meta.url).href,
  http='data:text/javascript,'+encodeURIComponent(`import{state as s}from ${JSON.stringify(controlURL)};export function createServer(listener){s.listener=listener;const server={once(){return server;},listen(port,host,done){done();},address(){return{port:12345};},closeAllConnections(){},close(done){done();}};return server;}`),
  fs='data:text/javascript,'+encodeURIComponent(`import{state as s}from ${JSON.stringify(controlURL)};export async function readFile(){return s.bytes;}export function open(){throw Error('No persistence in offline RPC schema audit.');}`),
  hook=registerHooks({resolve(specifier,parent,next){return parent.parentURL===url&&['node:http','node:fs/promises'].includes(specifier)?{url:specifier==='node:http'?http:fs,shortCircuit:true}:next(specifier,parent);}});
 let module;try{module=await import(url);}finally{hook.deregister();}
 const rpc=await module.openPromotionRestartRPC(t,{snapshotPath:'/offline-public-bank'}),connection=new Connection('http://127.0.0.1:1');let id=0;
 t.mock.method(connection,'_rpcRequest',async(method,params)=>new Promise(resolve=>{
  const request={async *[Symbol.asyncIterator](){yield Buffer.from(JSON.stringify({jsonrpc:'2.0',id:String(++id),method,params}));}},response={writeHead(status){assert.equal(status,200);},end(raw){resolve(JSON.parse(raw));}};state.listener(request,response);
 }));
 assert.equal(await connection.getGenesisHash(),f.pins.genesisHash);assert.equal(await connection.getSlot('finalized'),1002);
 assert.equal((await connection.getBlock(1000,{transactionDetails:'none',rewards:false})).blockhash,String(PublicKey.default));
 assert.deepEqual((await connection.getMultipleAccountsInfoAndContext([f.payer.publicKey])).value[0].data,Buffer.from([1,2,3]));
 assert.equal((await connection.getAccountInfoAndContext(f.payer.publicKey)).value.lamports,2000000);assert.equal((await connection.getAccountInfoAndContext(PublicKey.default)).value,null);
 assert.equal((await connection.getBalanceAndContext(f.payer.publicKey)).value,2000000);assert.equal(await connection.getBlockTime(1001),1800000000);
 const statuses=await connection.getSignatureStatuses([f.row.transaction.signatures[0],legacySignature,'unknown']);assert.equal(statuses.value[0].confirmationStatus,'finalized');assert.equal(statuses.value[2],null);
 const native=await connection.getTransaction(f.row.transaction.signatures[0],{maxSupportedTransactionVersion:1}),old=await connection.getTransaction(legacySignature);
 assert(Buffer.from(native.transaction.message.serialize()).equals(Buffer.from(f.row.transaction.message.serialize())));assert(Buffer.from(old.transaction.message.serialize()).equals(Buffer.from(legacy.serialize())));
 assert.equal(await connection.getTransaction('unknown'),null);rpc.assert();assert.deepEqual(new Set(rpc.calls),new Set(['getGenesisHash','getSlot','getBlock','getMultipleAccounts','getAccountInfo','getBalance','getBlockTime','getSignatureStatuses','getTransaction']));
});
