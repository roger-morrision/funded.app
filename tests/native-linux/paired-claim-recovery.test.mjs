import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Transaction} from '@solana/web3.js';
import {custodyPairedWalletFixture} from '../helpers/custody-paired-wallet-fixture.mjs';
import {createCustodyPreparedExecution} from '../../server/custody-prepared-execution.mjs';
import {createCustodyResidentClient} from '../../server/custody-resident-client.mjs';
import {createPairedTokenClaimRoutes} from '../../server/routes/paired-token-claims.mjs';
import {quotePairedClaimCosts} from '../../server/paired-claim-costs.mjs';
import {requireOwnedPairedClaimRepository} from '../../server/postgres-store.mjs';
import {verifyPairedClaimPhase} from '../../server/paired-claim-native-proof.mjs';

test('selected paired creator receipt survives private restart and verifies the archived original without authority or send',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'paired-receipt-')),token=join(directory,'receipt-token');
 await writeFile(token,'p'.repeat(48),{mode:0o400});
 let execution,client;const paths=[];
 const server=createServer((req,res)=>{paths.push(req.url);void execution.handle(req,res);});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const endpoint='http://127.0.0.1:'+server.address().port+'/';
 async function stop(){client?.stop();execution?.stop();await client?.drain();await execution?.drain();}
 t.after(async()=>{await stop();await new Promise(resolve=>server.close(resolve));await rm(directory,{recursive:true,force:true});});
 const f=await custodyPairedWalletFixture(t,{residentFinancialReferences:{FUNDED_SIGNER_TOKEN_FILE:token},
  selectedAppReferences:{FUNDED_DEVNET_GENERATION_CUSTODY_API:'true',FUNDED_SIGNER_URL:endpoint,FUNDED_SIGNER_TOKEN_FILE:token}});
 const {paired,journal,intentId}=f,{intent,before,original}=paired,{generationId,mint,wallet,quoteMint,decimals}=intent;
 const pins={generationId,intentId,phase:'funding'},input={generationId,intentId,recoveryOnly:true};
 let account=wallet;
 const start=async()=>{
  execution=await createCustodyPreparedExecution({custodyResident:f.custodyOwner});
  client=createCustodyResidentClient({store:f.appStore,generation:f.appGeneration});
  const route=createPairedTokenClaimRoutes({store:f.appStore,pairedRecovery:client.pairedRecovery,
   referralSession:async()=>({wallet:account,expiresAt:Date.now()+60000}),solanaCluster:'devnet',solanaRpcUrl:'http://127.0.0.1',
   env:{FUNDED_V3_PAIRED_TOKEN_WORKER_ENABLED:'true',FUNDED_V3_CREATOR_WALLET_PAYOUT_ENABLED:'true',FUNDED_V3_FEE_ROUTER_PROGRAM_ID:intent.programId},
   connectionFactory:()=>f.connection,originAllowed:()=>true,body:async req=>req.input,
   listRows:async()=>[{mint,kind:'creator',quoteMint,decimals,earnedUnits:'100',claimedUnits:'0',claimableUnits:'0'}],
   respond:(res,status,data)=>Object.assign(res,{status,data})});
  return async (method,body)=>{
   const res={},path=method==='GET'?'/api/paired-claims?wallet='+wallet:'/api/tokens/'+mint+'/paired-claim/creator';
   await route({method,input:body},res,new URL(path,endpoint));return res;
  };
 };
 let route=await start();
 assert.equal((await fetch(endpoint+'custody/list-paired-receipts',{method:'POST',body:'{}'})).status,401);
 assert.equal((await route('GET')).data.claims[0].recovery,undefined);
 const tx=Transaction.from(Buffer.from(original.transactionBase64,'base64'));
 for(const item of tx.signatures)if(String(item.publicKey)!==wallet)item.signature=null;
 const prepared=await journal.readIntent(pins);
 const approved=await journal.retainWalletApproval({...pins,expectedRevision:prepared.revision,
  transactionBase64:tx.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64')});
 const signing=await journal.reserveSigning({...pins,expectedRevision:approved.revision,messageHash:approved.phases.funding.messageHash,
  costQuote:quotePairedClaimCosts({intent,before,phase:'funding'})});
 const archived=await journal.archiveSigned({...pins,ticket:signing.ticket,original});
 // The writer crashed after reserving transport. No new dispatch is allowed.
 const reserved=await journal.reserveTransport({...pins,expectedRevision:archived.revision,wireHash:original.wireHash});
 await assert.rejects(f.writer.query(`UPDATE funded_private.paired_claim_journal
  SET revision=revision+1,payload=jsonb_set(jsonb_set(payload,'{revision}',to_jsonb(revision+1)),
     '{phases,funding,transport,wireHash}',to_jsonb('changed'::text))
  WHERE generation_id=$1 AND intent_id=$2`,[generationId,intentId]),/Paired transport reopened/);
 const listing=await route('GET');
 assert.deepEqual(listing.data.claims[0].recovery,{generationId,intentId,quoteMint,decimals,amountUnits:intent.amountUnits});
 assert.equal(listing.data.kinds.creator,false);
 assert.equal((await route('POST',{...input,approvedTransactions:[]})).status,400);
 assert.equal((await route('POST',{...input,generationId:'wrong_generation'})).status,503);
 account=intent.authority;assert.equal((await route('POST',input)).status,503);account=wallet;
 const pending=await route('POST',input);
 assert.equal(pending.data.status,'verification-pending');assert.equal(pending.data.amountUnits,undefined);
 await stop();route=await start();
 // The bank now exposes the retained signed funding receipt and its finalized accounts.
 f.transactions.set(original.signature,paired.native);
 for(const [key,value] of paired.accounts)if(value)f.accounts.set(key,value);
 assert(await verifyPairedClaimPhase({...paired,connection:f.connection}),'The isolated bank must prove the original independently.');
 const paid=await route('POST',input);
 assert.equal(paid.status,200);assert.equal(paid.data.status,'paid');assert.equal(paid.data.amountUnits,intent.amountUnits);
 assert.equal(paid.data.originalOnly,true);assert.equal(paid.data.financialAdmission,false);
 assert.deepEqual((await route('POST',input)).data,paid.data);
 assert.equal((await route('GET')).data.claims[0].recovery,undefined);
 const final=await journal.readIntent(pins);assert.equal(final.status,'paid');
 assert.deepEqual(final.phases.funding.original,archived.phases.funding.original);
 assert.deepEqual(final.phases.funding.transport,reserved.row.phases.funding.transport);
 assert(paths.every(path=>['/custody/list-paired-receipts','/custody/recover-paired-receipt'].includes(path)));

 // Database-only pagination sentinels have no wire or authority capability.
 // An authenticated public listing must refuse to treat them as real receipts.
 const repository=requireOwnedPairedClaimRepository(f.store);
 await f.control.query(`INSERT INTO funded_private.paired_claim_journal(generation_id,intent_id,resource_key,intent_hash,revision,payload)
  SELECT $1::text,id,id,id,1,jsonb_build_object('generationId',$1::text,'intentId',id,'intentHash',id,'resourceKey',id,'revision',1,
   'status',CASE WHEN n=74 THEN 'failed' ELSE 'pending' END,
   'intent',jsonb_build_object('wallet',CASE WHEN n=72 THEN 'other' ELSE $2::text END,'kind',CASE WHEN n=73 THEN 'x' ELSE 'creator' END,'xUserId','other'),
   'phases',jsonb_build_object('funding',jsonb_build_object('original','inert-pagination-sentinel')))
  FROM (SELECT n,lpad(to_hex(n),64,'0') id FROM generate_series(1,74) AS n) items`,[generationId,wallet]);
 let cursor=null;const ids=[];
 for(let page=0;page<8;page++){
  const matches=await repository.receiptPage({generationId,wallet,xUserId:null,cursor});
  assert.equal(matches.length,page===7?1:11);
  for(const row of matches.slice(0,10))ids.push(row.intentId);
  cursor=ids.at(-1);
 }
 assert.deepEqual(ids,Array.from({length:71},(_,i)=>(i+1).toString(16).padStart(64,'0')));
 const refused=await route('GET');assert.equal(refused.data.receiptsIncomplete,true);
 assert.equal(refused.data.claims[0].recovery,undefined);
});
