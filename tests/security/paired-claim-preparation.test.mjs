import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PublicKey} from '@solana/web3.js';
import {PUMP_PROGRAM_ID,bondingCurvePda} from '@pump-fun/pump-sdk';
import {deriveMintRouterV3} from '../../mint-router-v3.js';
import {deriveTokenAccountsV3,decodeTokenLedgerV3} from '../../mint-router-v3-token.js';
import {pairedClaimFixture} from '../helpers/paired-claim-fixture.mjs';
import {readPairedClaimPreparations} from '../../server/paired-claim-preparation.mjs';

async function fixture({kind='creator',token2022=false}={}){
 const f=await pairedClaimFixture({kind,token2022}),accounts=new Map(Object.entries(f.before.accounts).map(([a,v])=>[a,v?{owner:new PublicKey(v.owner),executable:v.executable,lamports:Number(v.lamports),data:Buffer.from(v.dataBase64,'base64')}:null]));
 const curve=Buffer.alloc(166);createHash('sha256').update('account:BondingCurve').digest().subarray(0,8).copy(curve);deriveMintRouterV3(f.intent.programId,f.intent.mint).address.toBuffer().copy(curve,49);new PublicKey(f.intent.quoteMint).toBuffer().copy(curve,83);
 const curveAddress=String(bondingCurvePda(new PublicKey(f.intent.mint)));accounts.set(curveAddress,{owner:PUMP_PROGRAM_ID,executable:false,lamports:1000,data:curve});
 const base=f.connection,connection={...base,getSlot:async()=>220,getAccountInfo:async a=>accounts.has(String(a))?accounts.get(String(a)):(await base.getAccountInfoAndContext(a)).value,getAccountInfoAndContext:async a=>accounts.has(String(a))?{context:{slot:220},value:accounts.get(String(a))}:base.getAccountInfoAndContext(a),
  getMultipleAccountsInfoAndContext:async aa=>({context:{slot:220},value:aa.map(a=>accounts.get(String(a))??null)}),getLatestBlockhashAndContext:async()=>({context:{slot:220},value:{blockhash:f.before.blockhash,lastValidBlockHeight:500}}),
  getFeeForMessage:async(message,commitment)=>{assert.equal(commitment,'finalized','Installed web3.js v1 fee API accepts a commitment string.');return{context:{slot:220},value:message.header.numRequiredSignatures*5000};},getMinimumBalanceForRentExemption:async space=>1000+space,
  getSignaturesForAddress:async()=>[{signature:f.intent.sourceMembership[0].signature,slot:150,err:null,confirmationStatus:'finalized'}]};
 return{...f,accounts,connection,curveAddress,params:{connection,generation:{generationId:f.intent.generationId,cluster:'devnet',genesisHash:f.intent.genesisHash,programId:f.intent.programId,programDataSha256:f.intent.programDataSha256,authority:f.intent.authority,baselineSlot:100},launch:f.launch,state:{},wallet:f.intent.wallet,kind,xUserId:kind==='x'?f.intent.xUserId:null,operationsRecipient:f.intent.recipients[0]}};
}

test('finalized paired preparation reconstructs SPL and extension-free Token2022 approvals with exact lifetime and native sources',async()=>{
 for(const token2022 of [false,true]){const f=await fixture({token2022}),result=await readPairedClaimPreparations(f.params);assert.equal(result.intents.length,1);
  const p=result.intents[0];assert.equal(p.preparation.phase,'funding');assert.equal(p.preparation.before.version,2);assert.equal(p.preparation.before.blockhash,f.before.blockhash);assert.equal(p.preparation.before.lastValidBlockHeight,500);assert.equal(p.intent.quoteMint,f.intent.quoteMint);assert.equal(p.intent.tokenProgram,f.intent.tokenProgram);assert(BigInt(p.intent.amountUnits)>0n);assert.equal(result.financialAdmission,false);assert.equal(p.intent.sourceMembership[0].id,f.intent.sourceMembership[0].id);
 }
});

test('a missing automation produces a durable setup preparation before any wallet approval or signing',async()=>{
 const f=await fixture();f.accounts.set(f.intent.automationAddress,null);const result=await readPairedClaimPreparations(f.params);assert.equal(result.intents[0].preparation.phase,'automation');assert.equal(result.intents[0].preparation.before.networkFeeLamports,'5000');
});

test('native paired preparation refuses wrong wallet quote ownership source provenance and unsupported assets',async()=>{
 for(const mutation of ['wallet','curve-owner','curve-quote','source','source-cutoff','mint-extension','stale']){
  const f=await fixture();if(mutation==='wallet')f.params.wallet=f.intent.authority;if(mutation==='curve-owner')f.accounts.get(f.curveAddress).owner=new PublicKey(f.intent.programId);
  if(mutation==='curve-quote')new PublicKey(f.intent.mint).toBuffer().copy(f.accounts.get(f.curveAddress).data,83);
  if(mutation==='source')f.mutate('source-token-credit');if(mutation==='source-cutoff')f.params.generation.baselineSlot=151;
  if(mutation==='mint-extension')f.accounts.get(f.intent.quoteMint).data=Buffer.concat([f.accounts.get(f.intent.quoteMint).data,Buffer.alloc(84),Buffer.from([1,0,0,0])]);
  if(mutation==='stale')f.connection.getMultipleAccountsInfoAndContext=async aa=>({context:{slot:219},value:aa.map(a=>f.accounts.get(String(a))??null)});
  await assert.rejects(readPairedClaimPreparations(f.params),undefined,mutation);
 }
});

test('a wallet recorded at two referral levels gets independent category and withdrawal originals',async()=>{
 const f=await fixture({kind:'referral'});new PublicKey(f.intent.wallet).toBuffer().copy(f.accounts.get(f.intent.automationAddress).data,168);
 const geometry=deriveTokenAccountsV3(f.intent.programId,f.intent.mint,f.intent.quoteMint,f.intent.tokenProgram),second=Buffer.from(f.accounts.get(f.intent.addresses.sourceToken).data);
 geometry.vaults[3].toBuffer().copy(second,32);second.writeBigUInt64LE(decodeTokenLedgerV3(f.accounts.get(f.intent.addresses.ledger).data).paid[3],64);
 f.accounts.set(String(geometry.vaultTokens[3]),{owner:new PublicKey(f.intent.tokenProgram),executable:false,lamports:1165,data:second});
 const result=await readPairedClaimPreparations(f.params);assert.deepEqual(result.intents.map(r=>r.intent.level),[1,2]);
 assert.notEqual(result.intents[0].intent.withdrawalId,result.intents[1].intent.withdrawalId);assert.notEqual(result.intents[0].intentHash,result.intents[1].intentHash);
});

test('paired X authenticates an existing canonical vault without reserving another vault setup',async()=>{
 const f=await fixture({kind:'x'}),result=await readPairedClaimPreparations(f.params);assert.equal(result.intents[0].preparation.phase,'funding');assert.equal(result.intents[0].intent.xUserId,f.intent.xUserId);
});
