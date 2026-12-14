import test from 'node:test';
import assert from 'node:assert/strict';
import bs58 from 'bs58';
import {Keypair} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID} from '@solana/spl-token';
import {buildCommunityManifest} from '../../community-merkle.js';
import {communityAddresses} from '../../server/community-claim-chain.mjs';
import {createCommunityAutoDelivery} from '../../server/community-auto-delivery.mjs';
const key=n=>Keypair.fromSeed(new Uint8Array(32).fill(n)).publicKey;
function fixture(){
 const program=key(1),authority={publicKey:key(2)},mint=key(3),eligibility=key(4),wallets=[5,6,7,8].map(n=>String(key(n)));
 const snapshot={finalized:true,coverage:'finalized-exact-slot-v1',slot:100,blockTime:100,mint:String(eligibility),supplyBaseUnits:'400',accounts:wallets.map(wallet=>({wallet,balance:'100'}))};
 const manifest=buildCommunityManifest({drop:String(communityAddresses({programId:program,authority:authority.publicKey,mint}).drop),launchMint:String(mint),eligibilityMint:String(eligibility),
  migrationSignature:bs58.encode(new Uint8Array(64).fill(1)),migrationSlot:100,migrationBlockTime:100,snapshot,amountBaseUnits:'400'});manifest.expiresAt=400;
 const record={mint:String(mint),programId:String(program),authority:String(authority.publicKey),tokenProgram:String(TOKEN_PROGRAM_ID),snapshotBasis:'pump-migration',automaticDeliveryVersion:2,openingSignature:'opening',manifest};
 const f={record,leaves:manifest.leaves,clock:100000,latest:0,rents:[],waves:[],singleProofs:0,executions:[],built:[],rows:{},status:new Map()};
 f.proofs=async({leaves})=>new Map(leaves.map(leaf=>[leaf.recipient,{status:f.status.get(leaf.recipient)||'claimable',payment:'payment',drop:record.manifest.drop,mint:record.mint,recipient:leaf.recipient,amount:leaf.amount,index:leaf.index,root:record.manifest.root,snapshotHash:record.manifest.snapshotHash,expiresAt:record.manifest.expiresAt}]));
 const service={automaticRecipientProofWave:async input=>{f.waves.push(input);return f.proofs(input);},recipientProof:async()=>{f.singleProofs++;return{status:'claimable'};}};
 const connection={getLatestBlockhash:async()=>{f.latest++;return{blockhash:String(key(80+f.latest)),lastValidBlockHeight:1000};},
  getMinimumBalanceForRentExemption:async(size,commitment)=>{assert.equal(commitment,'finalized');f.rents.push(size);return size*10;}};
 f.connection=connection;
 f.delivery=createCommunityAutoDelivery({connection,store:{read:async()=>({communityExecutions:f.rows})},service,authority,programId:String(program),approvedHash:'a'.repeat(64),now:()=>f.clock,
  execute:async args=>{f.executions.push(args);const saved=f.rows[args.key];if(saved?.signature)return{status:'verification-pending',signature:saved.signature};
   const built=await args.prepare();f.built.push(built);return{status:'verification-pending',signature:`tx-${f.executions.length}`};}});
 return f;
}

test('fresh automatic community wave shares one proof blockhash and exact rents without falling back to per-leaf proof reads',async()=>{
 const f=fixture(),run=await f.delivery.prepareWave(f.record,f.leaves);
 await Promise.all(f.leaves.map(leaf=>run(leaf)));
 assert.equal(f.waves.length,1);assert.equal(f.waves[0].leaves.length,4);assert.equal(f.singleProofs,0);assert.equal(f.latest,1);assert.deepEqual(f.rents,[512,92]);
 assert.equal(f.executions.length,4);assert.equal(f.built.length,4);assert.equal(new Set(f.built.map(row=>row.transaction.message.recentBlockhash)).size,1);
 assert(f.built.every(row=>row.estimatedRentLamports==='6040'&&row.lastValidBlockHeight===1000));
 const next=await f.delivery.prepareWave(f.record,f.leaves);await Promise.all(f.leaves.map(leaf=>next(leaf)));
 assert.equal(f.waves.length,2);assert.equal(f.latest,2);assert.deepEqual(f.rents,[512,92,512,92]);
 assert.notEqual(f.built[0].transaction.message.recentBlockhash,f.built[4].transaction.message.recentBlockhash);
});

test('automatic community wave runners bind exact leaves once and cannot accept substituted proofs or another manifest',async()=>{
 const f=fixture(),run=await f.delivery.prepareWave(f.record,f.leaves);
 await assert.rejects(run({...f.leaves[0],amount:'999'}),/wave|leaf|allocation/i);assert.equal(f.executions.length,0);
 await run(f.leaves[0]);await assert.rejects(run(f.leaves[0]),/consumed|already|wave/i);assert.equal(f.executions.length,1);
 for(const leaves of [[],[f.leaves[0],f.leaves[0]],[...f.leaves,f.leaves[0]],[{...f.leaves[0],index:99}]])
  await assert.rejects(f.delivery.prepareWave(f.record,leaves),/wave|leaf|allocation|bound/i);
 assert.equal(f.waves.length,1,'Malformed leaf groups reject before requesting any common proof.');
});

test('claimed or expired automatic community wave leaves never acquire new transaction quotes or signatures',async()=>{
 const f=fixture();f.leaves.forEach(leaf=>f.status.set(leaf.recipient,'claimed'));
 let run=await f.delivery.prepareWave(f.record,f.leaves);const results=await Promise.all(f.leaves.map(leaf=>run(leaf)));
 assert(results.every(row=>row.status==='already-paid'));assert.equal(f.latest,0);assert.deepEqual(f.rents,[]);assert.equal(f.executions.length,0);
 f.status.set(f.leaves[0].recipient,'claimable');run=await f.delivery.prepareWave(f.record,f.leaves);await Promise.all(f.leaves.map(leaf=>run(leaf)));
 assert.equal(f.latest,1);assert.equal(f.executions.length,1);assert.equal(f.singleProofs,0);
 f.clock=400000;run=await f.delivery.prepareWave(f.record,f.leaves);assert.equal((await run(f.leaves[0])).status,'expired');assert.equal(f.latest,1);
});

test('saved community signatures bypass all fresh wave quotes and retain the original recovery execution path',async()=>{
 const f=fixture(),leaf=f.leaves[0],savedKey=`community:${f.record.mint}:${leaf.recipient}`;f.rows[savedKey]={signature:'original-signature',status:'verification-pending'};
 const run=await f.delivery.prepareWave(f.record,[leaf]),result=await run(leaf);
 assert.equal(result.signature,'original-signature');assert.equal(f.singleProofs,1);assert.equal(f.waves.length,0);assert.equal(f.latest,0);assert.deepEqual(f.rents,[]);assert.equal(f.built.length,0);
});

test('a failed common community wave proof or expiry while reading it authorizes no transaction execution',async()=>{
 const f=fixture();f.proofs=async()=>{throw Error('Corrupt common reserve');};
 await assert.rejects(f.delivery.prepareWave(f.record,f.leaves),/Corrupt common reserve/);assert.equal(f.executions.length,0);assert.equal(f.latest,0);
 f.proofs=async({leaves})=>{f.clock=400000;return new Map(leaves.map(leaf=>[leaf.recipient,{status:'claimable',drop:f.record.manifest.drop,mint:f.record.mint,recipient:leaf.recipient,amount:leaf.amount,index:leaf.index,root:f.record.manifest.root,snapshotHash:f.record.manifest.snapshotHash,expiresAt:f.record.manifest.expiresAt}]));};
 const run=await f.delivery.prepareWave(f.record,f.leaves);const results=await Promise.all(f.leaves.map(leaf=>run(leaf)));
 assert(results.every(row=>row.status==='expired'));assert.equal(f.executions.length,0);assert.equal(f.latest,0);
});

test('automatic community wave quote drains every started blockhash and rent read before surfacing failure',async()=>{
 const f=fixture();let release,settled=false;const held=new Promise(resolve=>{release=resolve;});
 f.connection.getLatestBlockhash=async()=>{throw Error('upstream is unavailable');};
 f.connection.getMinimumBalanceForRentExemption=async size=>{if(size===512)await held;return size;};
 const pending=f.delivery.prepareWave(f.record,f.leaves).then(()=>{settled=true;return null;},error=>{settled=true;return error;});
 await new Promise(resolve=>setImmediate(resolve));const beforeDrain=settled;release();const error=await pending;
 assert.equal(beforeDrain,false);assert.match(error.message,/upstream is unavailable/);assert.equal(f.executions.length,0);
});
