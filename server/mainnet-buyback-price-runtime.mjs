import assert from 'node:assert/strict';import {createServer} from 'node:http';import {createHash,timingSafeEqual} from 'node:crypto';
import {readFile} from 'node:fs/promises';import {fileURLToPath} from 'node:url';
import {PublicKey,VersionedTransaction} from '@solana/web3.js';import nacl from 'tweetnacl';import bs58 from 'bs58';
import {reviewedMainnetManifest} from '../mainnet-program.js';
import {readProductionReference,connectionFor} from './production-conversion-runtime.mjs';
import {reviewBuyback,decodeBuybackRequest} from './price-signer-review.mjs';
import {PUMP_PROGRAM_ID} from './v3-buyback-curve.mjs';import {buybackVaultSpend} from './buyback-balance-proof.mjs';
import {validateMainnetBuybackBaseDeployment,validateMainnetBuybackPriceDeployment,verifyMainnetBuybackPriceContext,mainnetBuybackDigest,mainnetBuybackRuntimeGraph,readMainnetBuybackRuntimeIdentity,verifyMainnetBuybackRuntimeIdentity} from './mainnet-buyback-price-admission.mjs';
import {openMainnetBuybackPriceJournal} from './mainnet-buyback-price-journal.mjs';
import {createMainnetBuybackPriceCustody} from './mainnet-buyback-price-custody.mjs';
const exact=(value,keys)=>value&&Object.getPrototypeOf(value)===Object.prototype&&Object.keys(value).sort().join(',')===[...keys].sort().join(',');
const bytes=value=>typeof value==='string'?Buffer.from(bs58.decode(value)):Buffer.from(value||[]);
function signedOriginal(row,encoded,policy){const raw=Buffer.from(encoded||'','base64');assert(raw.length<=1232&&raw.toString('base64')===encoded);const tx=VersionedTransaction.deserialize(raw),original=VersionedTransaction.deserialize(Buffer.from(row.transactionBase64,'base64')),message=tx.message.serialize();assert(Buffer.from(message).equals(Buffer.from(original.message.serialize()))&&tx.signatures.length===2);for(let n=0;n<2;n++)assert(nacl.sign.detached.verify(message,tx.signatures[n],tx.message.staticAccountKeys[n].toBytes()));if(row.priceSignature)assert(Buffer.from(tx.signatures[1]).equals(Buffer.from(row.priceSignature,'base64')));assert(String(tx.message.staticAccountKeys[0])===policy.authority);return{transaction:tx,signature:bs58.encode(tx.signatures[0])};}
export function assertMainnetBuybackObservationCurrent(transaction,now=Date.now()){
 const args=decodeBuybackRequest(Buffer.from(transaction.message.compiledInstructions.at(-1).data));if(!args.ownCoin)return;
 const age=BigInt(Math.floor(now/1000))-args.observation.observedAt;assert(age>=-5n&&age<=60n,'Own-coin observation expired during awaited price-signing work.');
}
export async function awaitMainnetBuybackPriceWork({transaction,work,now=Date.now}){const value=await work();assertMainnetBuybackObservationCurrent(transaction,now());return value;}
// Import/default construction cannot start a listener, read a key, fabricate a
// journal or turn the current unadmitted release into permission to sign.
export async function prepareMainnetBuybackPriceService({deployment,bindings,sourceRevision,readReference=readProductionReference,connectionFactory=connectionFor,loadCustody,now=Date.now,runtimeRoot,readRuntimeSource=readFile,readRuntimeIdentity=readMainnetBuybackRuntimeIdentity,readRuntimeReview=readMainnetBuybackRuntimeIdentity}={}){
 deployment=structuredClone(deployment);bindings=structuredClone(bindings);
 const release=reviewedMainnetManifest();validateMainnetBuybackBaseDeployment({deployment,bindings,sourceRevision,release});
 const runtimeReview=await readRuntimeReview(bindings.runtimeReviewFile),admission=validateMainnetBuybackPriceDeployment({deployment,bindings,sourceRevision,release,runtimeReview}),policy=deployment.policy;
 const graph=await mainnetBuybackRuntimeGraph({rootDirectory:runtimeRoot||fileURLToPath(new URL('../',import.meta.url)),readSource:readRuntimeSource}),identity=await readRuntimeIdentity(bindings.runtimeIdentityFile);
 verifyMainnetBuybackRuntimeIdentity({identity,graph,sourceRevision,review:admission.runtime});
 const rpc=await readReference(bindings.rpcFile),url=new URL(rpc);assert(url.protocol==='https:'&&!url.username&&!url.password&&!url.hash,'Independent HTTPS RPC required.');const connection=connectionFactory(rpc);
 const context=()=>verifyMainnetBuybackPriceContext({connection,policy,release,allowPaused:deployment.mode==='reconcile-only'});await context();
 const journal=await openMainnetBuybackPriceJournal({path:bindings.journalFile,witnessPath:bindings.restoreWitnessFile,expectedWitnessSha256:deployment.restoreWitnessSha256,contextHash:admission.contextHash,policy});
 let resolver,server,busy=false,closed=false,fatal=false,active,idle=Promise.resolve(),finishOperation,closePromise;
 try{
  const token=await readReference(bindings.authenticationFile);assert(/^[a-f0-9]{64}$/.test(token));
  resolver=deployment.mode==='signing'?(loadCustody||createMainnetBuybackPriceCustody({keyFile:bindings.custodyFile,reference:deployment.references.custody,publicKey:policy.priceSigner,programId:policy.programId,contextHash:admission.contextHash})):null;
  const assertAdmission=(readonly=false)=>{assert(!closed&&(!fatal||readonly));validateMainnetBuybackPriceDeployment({deployment,bindings,sourceRevision,release:reviewedMainnetManifest(),runtimeReview});};
  const beginOperation=()=>{assert(!busy);busy=true;idle=new Promise(done=>{finishOperation=done;});};
  const endOperation=()=>{busy=false;finishOperation();};
  async function signOriginal(request,{signal=new AbortController().signal}={}){
   assert.equal(deployment.mode,'signing','Reconcile-only boot cannot sign.');request=structuredClone(request);
   assertAdmission();assert(!busy,'One signing review at a time.');assert(exact(request,['cluster','programId','transaction'])&&request.cluster==='mainnet-beta'&&request.programId===policy.programId);beginOperation();const started=now();let custodyInvoked=false,reviewedTransaction=null;
   const current=()=>{assertAdmission();assert(!signal.aborted&&now()-started<35000,'Original price review expired.');if(reviewedTransaction)assertMainnetBuybackObservationCurrent(reviewedTransaction,now());};
   try{
    // The real canonical instruction/economic/market/simulation reviewer is
    // fixed here. HTTP callers cannot replace it with an approval callback.
    const review=await reviewBuyback({connection,config:policy,signer:new PublicKey(policy.priceSigner),request,now:started});reviewedTransaction=review.transaction;current();await context();current();
    await awaitMainnetBuybackPriceWork({transaction:review.transaction,now,work:()=>journal.reserve(review,{transactionBase64:request.transaction,now:started})});current();
    const custody=await resolver(deployment.references.custody,{role:'price-attestation',publicKey:policy.priceSigner,contextHash:admission.contextHash});current();assert.equal(String(custody.publicKey),policy.priceSigner);custodyInvoked=true;
    const fresh=await context();assert((await connection.isBlockhashValid(review.blockhash,{commitment:'confirmed',minContextSlot:fresh.slot})).value===true);await journal.checkpoint();current();
    const signature=await custody.signMessage({role:'price-attestation',version:0,contextHash:admission.contextHash,message:review.transaction.message.serialize(),messageHash:review.messageHash,transactionBase64:request.transaction,signal,deadlineAt:started+35000});
    assert(signature instanceof Uint8Array&&signature.length===64&&nacl.sign.detached.verify(review.transaction.message.serialize(),signature,new PublicKey(policy.priceSigner).toBytes()));
    await journal.signed(review.messageHash,signature);current();return{signature:Buffer.from(signature).toString('base64'),messageHash:review.messageHash,contextHash:admission.contextHash};
   }catch(error){if(custodyInvoked)fatal=true;throw error;}finally{endOperation();}
  }
  async function reconcileOriginal(request){
   request=structuredClone(request);
   assertAdmission(true);assert(!busy&&exact(request,['messageHash','signedTransactionBase64']));beginOperation();
   try{
    await context();let row=await journal.original(request.messageHash);assert(['reserved','signed'].includes(row.status));let original=null;
    if(request.signedTransactionBase64){original=signedOriginal(row,request.signedTransactionBase64,policy);if(row.status==='reserved'){await journal.signed(row.messageHash,original.transaction.signatures[1]);row=await journal.original(row.messageHash);}await journal.attachOriginal(row.messageHash,request.signedTransactionBase64,original.signature);}
    if(original){
     const tx=await connection.getTransaction(original.signature,{commitment:'finalized',maxSupportedTransactionVersion:1}),status=(await connection.getSignatureStatuses([original.signature],{searchTransactionHistory:true})).value?.[0];
     if(tx&&status?.confirmationStatus==='finalized'){
      assert(Number.isSafeInteger(tx.slot)&&tx.slot>=row.slot&&status.slot===tx.slot&&Buffer.from(tx.transaction.message.serialize()).equals(Buffer.from(original.transaction.message.serialize()))&&tx.transaction.signatures[0]===original.signature&&tx.meta&&mainnetBuybackDigest(status.err)===mainnetBuybackDigest(tx.meta.err));
      assert(tx.transaction.signatures.length===2&&tx.transaction.signatures.every((signature,index)=>Buffer.from(bs58.decode(signature)).equals(Buffer.from(original.transaction.signatures[index]))));
      if(tx.meta.err!==null){
       assert(Number.isSafeInteger(tx.meta.fee)&&tx.meta.fee>=0&&[tx.meta.preBalances?.[0],tx.meta.postBalances?.[0]].every(value=>Number.isSafeInteger(value)&&value>=0));const payerDelta=BigInt(tx.meta.postBalances[0])-BigInt(tx.meta.preBalances[0]);assert.equal(payerDelta,-BigInt(tx.meta.fee));
       await journal.observeFinalizedFailure(row.messageHash,{classification:'finalized-failed',signature:original.signature,slot:tx.slot,status:structuredClone(status),transactionError:structuredClone(tx.meta.err),networkFeeLamports:String(tx.meta.fee),payerDeltaLamports:String(payerDelta)});row=await journal.original(row.messageHash);
      }else{
      assert(!row.originalStatusEvidence,'A finalized failure cannot be relabelled successful.');
      const message=tx.transaction.message,keys=message.getAccountKeys({accountKeysFromLookups:tx.meta.loadedAddresses||{writable:[],readonly:[]}}),ix=message.compiledInstructions.at(-1),at=n=>keys.get(ix.accountKeyIndexes[n]),args=decodeBuybackRequest(Buffer.from(ix.data));
      assert(String(at(5))===row.vault&&String(at(10))===row.receipt);const receipt=await connection.getAccountInfoAndContext(new PublicKey(row.receipt),{commitment:'finalized',minContextSlot:tx.slot}),info=receipt.value,data=Buffer.from(info?.data||[]),curve=at(14).equals(PUMP_PROGRAM_ID);
      assert(receipt.context?.slot>=tx.slot&&info?.owner.equals(new PublicKey(policy.programId))&&data.length===(args.agency?209:160)&&data.subarray(0,8).equals(createHash('sha256').update('account:'+(args.agency?'AgencyBuybackV3':'MintBuybackV3')).digest().subarray(0,8))&&data.subarray(8,40).equals(args.id)&&data.subarray(40,72).equals(at(2).toBuffer())&&data.subarray(72,104).equals(at(6).toBuffer())&&data.subarray(104,136).equals(at(9).toBuffer()));
      const spent=data.readBigUInt64LE(136),burned=data.readBigUInt64LE(144),vaultIndex=ix.accountKeyIndexes[5],quoteIndex=ix.accountKeyIndexes[8];
      const inner=(tx.meta.innerInstructions||[]).flatMap(group=>group.instructions||[]),closedQuote=inner.some(i=>bytes(i.data)[0]===9&&i.accounts?.[0]===quoteIndex&&i.accounts?.[1]===vaultIndex&&String(keys.get(i.programIdIndex))===String(at(12)));
      const native=buybackVaultSpend({before:tx.meta.preBalances?.[vaultIndex],after:tx.meta.postBalances?.[vaultIndex],curve,quoteBefore:tx.meta.preBalances?.[quoteIndex],quoteAfter:tx.meta.postBalances?.[quoteIndex],quoteClosed:closedQuote});
      assert(native===spent&&spent>0n&&spent<=BigInt(row.quote)&&burned>=BigInt(row.minimum));await context();
      await journal.resolve(row.messageHash,{type:'finalized',signature:original.signature,slot:tx.slot,spentLamports:String(spent),burnedBaseUnits:String(burned)});return{status:'original-finalized',signature:original.signature,financialAcceptance:false};
      }
     }
    }
    const confirmed=await connection.isBlockhashValid(row.blockhash,{commitment:'confirmed',minContextSlot:row.slot});assert(confirmed.value===false&&confirmed.context?.slot>=row.slot);
    const rooted=await connection.isBlockhashValid(row.blockhash,{commitment:'finalized',minContextSlot:confirmed.context.slot});assert(rooted.value===false&&rooted.context?.slot>=confirmed.context.slot);
    const absent=await connection.getAccountInfoAndContext(new PublicKey(row.receipt),{commitment:'finalized',minContextSlot:rooted.context.slot});assert(absent.value===null&&absent.context?.slot>=rooted.context.slot);await context();
    const originalStatus=row.originalStatusEvidence?'finalized-failed':'not-observed';
    await journal.resolve(row.messageHash,{type:'expired-absent',slot:absent.context.slot,originalStatus});return{status:'price-exposure-expired-receipt-absent',originalStatus,...(row.originalStatusEvidence?{signature:row.originalStatusEvidence.signature}:{}),financialAcceptance:false};
   }finally{endOperation();}
  }
  const expected=createHash('sha256').update('Bearer '+token).digest();
  server=createServer(async(req,res)=>{
   const reply=(code,value)=>{if(!res.destroyed){res.writeHead(code,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(value));}};
   if(req.method==='GET'&&req.url==='/health')return reply(fatal||closed?503:200,{status:fatal||closed?'unavailable':deployment.mode==='reconcile-only'?'reconciliation-only':'admitted',cluster:'mainnet-beta',mode:deployment.mode,signingEnabled:deployment.mode==='signing'&&!fatal&&!closed,contextHash:admission.contextHash,financialAcceptance:false});
   if(req.method!=='POST'||!['/sign','/reconcile'].includes(req.url))return reply(404,{error:'Not found.'});
   if(!timingSafeEqual(createHash('sha256').update(String(req.headers.authorization||'')).digest(),expected))return reply(401,{error:'Unauthorized.'});
   if(busy)return reply(429,{error:'An original operation is already running.'});const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),35000);active=abort;res.on('close',()=>{if(!res.writableEnded)abort.abort();});
   try{assert(req.headers['content-type']==='application/json');let text='';for await(const part of req){text+=part;assert(Buffer.byteLength(text)<=4096);}const request=JSON.parse(text);const result=req.url==='/sign'?await signOriginal(request,{signal:abort.signal}):await reconcileOriginal(request);assert(!abort.signal.aborted);reply(200,result);}
   catch{reply(409,{error:'Original request did not pass Mainnet review or reconciliation. Originals retained.'});}finally{clearTimeout(timer);active=null;}
  });server.requestTimeout=45000;server.headersTimeout=5000;server.keepAliveTimeout=1000;
  return{admission:{cluster:'mainnet-beta',contextHash:admission.contextHash,runtimeSourceRevision:sourceRevision,contractSourceRevision:release.sourceRevision,imageId:admission.runtime.imageId,graphSha256:graph.sha256,mode:deployment.mode,signingPolicy:deployment.mode==='signing'?'exact-reviewed-buyback-only':'no-custody-reconciliation-only',financialAcceptance:false},server,signOriginal,reconcileOriginal,checkpoint:()=>journal.checkpoint(),
   async start(){assertAdmission();await context();await journal.checkpoint();await new Promise((ok,bad)=>{server.once('error',bad);server.listen(deployment.listen.port,deployment.listen.host,()=>{server.off('error',bad);ok();});});},
   close(){return closePromise??=(async()=>{closed=true;active?.abort();server.closeAllConnections();if(server.listening)await new Promise(ok=>server.close(ok));await idle;await resolver?.close?.();await journal.close();})();}};
 }catch(error){await resolver?.close?.();await journal.close();throw error;}
}
