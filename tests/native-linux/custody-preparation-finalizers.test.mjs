// Each fault runs in a fresh process: lifecycle uncertainty is never cleared.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import pg from 'pg';
import {devnetCustodyFixture} from '../helpers/devnet-isolation-fixture.mjs';
import {requireOwnedCustodyPreparationRepository} from '../../server/postgres-store.mjs';
import {processLifecycle} from '../../server/process-lifecycle.mjs';
import {Transaction} from '@solana/web3.js';
import {custodyPairedWalletFixture} from '../helpers/custody-paired-wallet-fixture.mjs';
import {createCustodyPairedWalletPreparation} from '../../server/custody-paired-wallet-preparation.mjs';

const cases=['read-commit-unknown','read-commit-throw','rollback-unknown','rollback-throw','logical-denial','read-commit-unknown-captured-archive'],mode=process.env.FUNDED_PREPARATION_FINALIZER_CASE;
if(!mode){
 for(const name of cases)test(`preparation SQL finalizer: ${name}`,t=>{
  const env={...process.env,FUNDED_PREPARATION_FINALIZER_CASE:name};delete env.NODE_TEST_CONTEXT;
  const output=execFileSync(process.execPath,['--test',fileURLToPath(import.meta.url)],{env,encoding:'utf8',maxBuffer:1048576});assert.match(output,/fresh process/);assert.match(output,/pass 1/);t.diagnostic(output.trim());
 });
}else{
 assert(cases.includes(mode));
 test(`fresh process ${mode}`,async t=>{
  const scope={preparationId:'0'.repeat(64)},query=pg.Client.prototype.query;
  let armed=false,faulted=0;
  t.mock.method(pg.Client.prototype,'query',function(...args){
   const sql=typeof args[0]==='string'?args[0]:args[0]?.text,result=query.apply(this,args);
   if(armed&&(sql==='COMMIT'&&mode.startsWith('read-commit')||sql==='ROLLBACK'&&mode.startsWith('rollback'))){
    armed=false;faulted++;return Promise.resolve(result).then(ack=>{if(mode.endsWith('throw'))throw Error('Synthetic preparation '+sql+' acknowledgement lost.');return{...ack,command:'UNKNOWN'};});
   }
   return result;
  });
  const captured=mode.endsWith('captured-archive'),f=captured?await custodyPairedWalletFixture(t):await devnetCustodyFixture(t),repository=requireOwnedCustodyPreparationRepository(f.writerStore);
  let producer,capture,walletTransactionBase64;
  if(captured){producer=createCustodyPairedWalletPreparation({custodyResident:f.custodyOwner});t.after(async()=>{producer.stop();await producer.drain();});const prepared=await producer.prepare({intentId:f.intentId});capture=prepared.capture;const tx=Transaction.from(Buffer.from(prepared.preparation.unsignedTransactionBase64,'base64'));tx.partialSign(f.paired.keys.wallet);walletTransactionBase64=tx.serialize({requireAllSignatures:false}).toString('base64');}
  if(mode.startsWith('read-commit')){
   armed=true;await assert.rejects(repository.read(scope),/COMMIT|acknowledgement/i);
  }else{
   await f.control.query("INSERT INTO funded_private.sealed_entities(bucket,entity_key,payload) VALUES('custodyPreparationAliases','conflict-a',$1::jsonb),('custodyPreparationAliases','conflict-b',$2::jsonb)",[JSON.stringify({preparationId:'1'.repeat(64)}),JSON.stringify({preparationId:'2'.repeat(64)})]);
   armed=true;await assert.rejects(repository.read({...scope,aliasKeys:['conflict-a','conflict-b']}),/aliases disagree/i);
  }
  if(mode==='logical-denial'){
   const healthy=await repository.read(scope);assert.equal(healthy.row,null);assert(healthy.receipt);await processLifecycle.drain('operation');
  }else{
   assert.equal(faulted,1,'The actual repository finalizer must receive the injected fault.');
   await assert.rejects(repository.read(scope),/ownership unavailable|uncertain/i);
   assert.throws(()=>requireOwnedCustodyPreparationRepository(f.writerStore),/uncertain/i);
   if(captured){const result=await producer.submitWallet({capture,walletTransactionBase64});assert.equal(result.originalOnly,true);const rows=(await f.control.query("SELECT payload FROM funded_private.sealed_entities WHERE bucket='custodyWalletPartials'")).rows;assert.equal(rows.length,1);assert.equal(rows[0].payload.walletTransactionBase64,walletTransactionBase64);}
   await assert.rejects(processLifecycle.drain('operation'),error=>error.code==='PROCESS_DRAIN_UNCONFIRMED');
  }
 });
}
