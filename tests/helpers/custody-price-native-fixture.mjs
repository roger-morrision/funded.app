// Fixed SDK JSON-RPC serialization over the existing synthetic bank. Ownership
// comes ONLY from the actual Core price initializer and actual isolated PG.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {PublicKey,VersionedMessage,VersionedTransaction} from '@solana/web3.js';
import bs58 from 'bs58';
import {custodyNativeAgencyMarketFixture} from './custody-native-agency-market-fixture.mjs';
import {initializeDevnetGenerationPriceResident,requireDevnetGenerationPriceResident} from '../../server/devnet-generation-price.mjs';
const account=row=>row?{owner:String(row.owner),lamports:row.lamports??0,executable:row.executable,data:[Buffer.from(row.data).toString('base64'),'base64'],rentEpoch:0,space:row.data.length}:null;
function transaction(row){
 if(!row)return null;const m=row.transaction.message,version=m.version,keys=m.staticAccountKeys||m.accountKeys,instructions=m.compiledInstructions?.map(ix=>({programIdIndex:ix.programIdIndex,accounts:Array.from(ix.accountKeyIndexes),data:bs58.encode(ix.data)}))||m.instructions,message={header:m.header,accountKeys:keys.map(String),recentBlockhash:m.recentBlockhash,instructions,...(version===0?{addressTableLookups:m.addressTableLookups.map(l=>({accountKey:String(l.accountKey),writableIndexes:Array.from(l.writableIndexes),readonlyIndexes:Array.from(l.readonlyIndexes)}))}:{})},loadedAddresses={writable:(row.meta.loadedAddresses?.writable||[]).map(String),readonly:(row.meta.loadedAddresses?.readonly||[]).map(String)},zeroes=Array(keys.length+loadedAddresses.writable.length+loadedAddresses.readonly.length).fill(0);
 // Existing synthetic birth/source events intentionally model only signed
 // instructions/logs. Supply required SDK envelope fields, never replace the
 // exact balances/fee of an economic transaction or assert birth cost proof.
 return{...row,version:version===0?0:'legacy',transaction:{signatures:row.transaction.signatures,message},meta:{fee:0,preBalances:zeroes,postBalances:zeroes,...row.meta,loadedAddresses}};
}
export async function custodyIndependentPriceFixture(t,options={}){
 assert(options&&Object.getPrototypeOf(options)===Object.prototype&&Reflect.ownKeys(options).every(name=>name==='primaryPeerUrl'),'Exact price fixture data required.');for(const d of Object.values(Object.getOwnPropertyDescriptors(options)))assert(d.enumerable&&Object.hasOwn(d,'value')&&typeof d.value==='string','Price fixture URL requires data string.');const{primaryPeerUrl}=options;
 let f,failure;const calls=[],directory=await mkdtemp(join(tmpdir(),'custody-price-private-')),token='d'.repeat(64),keyFile=join(directory,'never-open-price-key'),tokenFile=join(directory,'peer-token');await writeFile(tokenFile,token+'\n',{mode:0o400});t.after(async()=>{assert(directory.startsWith('/tmp/custody-price-private-'));await rm(directory,{recursive:true,force:true});});
 const server=createServer((req,res)=>{void(async()=>{
  let body='';for await(const chunk of req)body+=chunk;const request=JSON.parse(body);assert(f,'Native bank not attached.');const{method,params=[]}=request;calls.push(method);const options=params.at(-1)||{},info=address=>{if(f.lookupTables?.has(address)){const table=f.lookupTables.get(address),data=Buffer.alloc(56+table.state.addresses.length*32);data.writeUInt32LE(1);data.writeBigUInt64LE(table.state.deactivationSlot,4);data.writeBigUInt64LE(BigInt(table.state.lastExtendedSlot),12);data[20]=table.state.lastExtendedSlotStartIndex;table.state.addresses.forEach((p,n)=>p.toBuffer().copy(data,56+n*32));return account({owner:new PublicKey('AddressLookupTab1e1111111111111111111111111'),executable:false,lamports:10000000,data});}return account(f.accounts.get(address));};let result;
  switch(method){
   case'getGenesisHash':result=f.policy.generation.genesisHash;break;
   case'getSlot':result=f.clock.slot;break;
   case'getBlock':assert.equal(params[0],f.policy.generation.baseline.slot);result={blockhash:f.policy.generation.baseline.blockhash,previousBlockhash:f.policy.generation.baseline.blockhash,parentSlot:params[0]-1,blockTime:1800000000,blockHeight:100,rewards:[]};break;
   case'getMultipleAccounts':result={context:{slot:f.clock.slot+1},value:params[0].map(info)};break;
   case'getAccountInfo':result={context:{slot:f.clock.slot+1},value:info(params[0])};break;
   case'getBalance':result=await f.connection.getBalanceAndContext(new PublicKey(params[0]),options);break;
   case'getMinimumBalanceForRentExemption':result=await f.connection.getMinimumBalanceForRentExemption(params[0]);break;
   case'getFeeForMessage':result=await f.connection.getFeeForMessage(VersionedMessage.deserialize(Buffer.from(params[0],'base64')),options);break;
   case'isBlockhashValid':result=await f.connection.isBlockhashValid(params[0],options);break;
   case'getBlockHeight':result=await f.connection.getBlockHeight(options);break;
   case'getBlockTime':result=await f.connection.getBlockTime(params[0]);break;
   case'getLatestBlockhash':result=await f.connection.getLatestBlockhashAndContext(options);break;
   case'getSignatureStatuses':{const statuses=await f.connection.getSignatureStatuses(params[0],options);result={...statuses,value:statuses.value.map(row=>row?{...row,confirmations:null}:null)};break;}
   case'getTransaction':result=transaction(f.transactions.get(params[0]));break;
   case'simulateTransaction':{const simulated=await f.connection.simulateTransaction(VersionedTransaction.deserialize(Buffer.from(params[0],'base64')),options);result={...simulated,value:{logs:[],...simulated.value}};break;}
   default:throw Error('Unexpected synthetic price RPC method: '+method);
  }
  res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({jsonrpc:'2.0',id:request.id,result}));
 })().catch(error=>{failure=error;res.writeHead(500);res.end('Synthetic native price RPC unavailable');});});server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));const rpcUrl=`http://127.0.0.1:${server.address().port}`;
 f=await custodyNativeAgencyMarketFixture(t,{residentRuntimeReferences:{SOLANA_RPC_URL:rpcUrl},pricePrivateReferences:{PRICE_SIGNER_KEY_FILE:keyFile,FUNDED_PRICE_PEER_TOKEN_FILE:tokenFile},...(primaryPeerUrl===undefined?{}:{primaryPeerReferences:{FUNDED_PRICE_PEER_URL:primaryPeerUrl,FUNDED_PRICE_PEER_TOKEN_FILE:tokenFile}})});const priceResident=await initializeDevnetGenerationPriceResident({env:f.priceEnv}),priceActual=requireDevnetGenerationPriceResident(priceResident);t.after(()=>priceResident.close());return{...f,priceResident,priceActual,token,tokenFile,keyFile,rpc:{calls,assert(){assert.equal(failure,undefined);}}};
}
