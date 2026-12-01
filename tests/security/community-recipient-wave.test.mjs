import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import bs58 from 'bs58';
import {Keypair,PublicKey} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID,getAssociatedTokenAddressSync} from '@solana/spl-token';
import {buildCommunityManifest} from '../../community-merkle.js';
import {rewardAddresses} from '../../server/automatic-reward-chain.mjs';
import {readProgramDataEvidence} from '../../server/program-data-evidence.mjs';
import {communityAddresses} from '../../server/community-claim-chain.mjs';
import {readCommunityReserveStatus} from '../../server/community-reserve-status.mjs';
import {createCommunityClaimService} from '../../server/community-claim-service.mjs';
import {createCommunityAutoDelivery} from '../../server/community-auto-delivery.mjs';

const key=n=>Keypair.fromSeed(new Uint8Array(32).fill(n)).publicKey;
const disc=name=>createHash('sha256').update('account:'+name).digest().subarray(0,8);
const loader=new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111');
let identity=80;
function fixture(){
 const program=key(identity++),programData=key(identity++),authority=key(2),mint=key(3),eligibility=key(4),recipients=[5,6,7,8].map(key);
 const {vault}=rewardAddresses({programId:program,authority,mint}),{drop}=communityAddresses({programId:program,authority,mint});
 const source=getAssociatedTokenAddressSync(mint,vault,true,TOKEN_PROGRAM_ID),destination=getAssociatedTokenAddressSync(mint,drop,true,TOKEN_PROGRAM_ID);
 const blockTime=Math.floor(Date.now()/1000)-1,migrationSignature=bs58.encode(Buffer.alloc(64,3));
 const snapshot={finalized:true,coverage:'finalized-exact-slot-v1',slot:10,blockTime,mint:String(eligibility),supplyBaseUnits:'400',
  accounts:recipients.map(wallet=>({wallet:String(wallet),balance:'100'}))};
 const manifest=buildCommunityManifest({drop:String(drop),launchMint:String(mint),eligibilityMint:String(eligibility),migrationSignature,
  migrationSlot:10,migrationBlockTime:blockTime,snapshot,amountBaseUnits:'400',excludedWallets:[String(authority),String(vault),String(drop)]});
 manifest.claimWindowSeconds=300;manifest.expiresAt=blockTime+300;
 const record={mint:String(mint),creator:String(authority),programId:String(program),authority:String(authority),eligibilityMint:String(eligibility),
  tokenProgram:String(TOKEN_PROGRAM_ID),snapshotBasis:'pump-migration',automaticDeliveryVersion:2,reservedTokens:400,reservedBaseUnits:'400',
  fundingSignature:'funding',openingSignature:'opening',migrationSignature,snapshot,manifest,snapshotEvidence:{id:'fixture-archive'}};
 const info=(owner,data,extra={})=>({owner,data,lamports:1000000,executable:false,...extra});
 const mintBytes=Buffer.alloc(82);mintBytes[45]=1;
 const vaultBytes=Buffer.alloc(73);disc('RewardVault').copy(vaultBytes);authority.toBuffer().copy(vaultBytes,8);mint.toBuffer().copy(vaultBytes,40);
 const dropBytes=Buffer.alloc(350);disc('CommunityDrop').copy(dropBytes);
 [authority,authority,authority,mint,eligibility].forEach((value,index)=>value.toBuffer().copy(dropBytes,8+index*32));
 Buffer.from(manifest.root,'hex').copy(dropBytes,168);Buffer.from(manifest.snapshotHash,'hex').copy(dropBytes,200);
 dropBytes.writeBigUInt64LE(10n,296);dropBytes.writeBigUInt64LE(10n,304);dropBytes.writeBigUInt64LE(400n,312);
 dropBytes.writeBigInt64LE(BigInt(blockTime),328);dropBytes.writeBigInt64LE(BigInt(manifest.expiresAt),336);dropBytes.writeUInt32LE(4,344);
 const token=(owner,amount)=>{const bytes=Buffer.alloc(165);mint.toBuffer().copy(bytes);owner.toBuffer().copy(bytes,32);bytes.writeBigUInt64LE(amount,64);bytes[108]=1;return info(TOKEN_PROGRAM_ID,bytes);};
 const executable=Buffer.alloc(36);executable.writeUInt32LE(2);programData.toBuffer().copy(executable,4);
 const binary=Buffer.alloc(80,7);binary.writeUInt32LE(3);binary.writeBigUInt64LE(1n,4);
 const expectedHash=createHash('sha256').update(binary).digest('hex');
 const rows=new Map([[String(program),info(loader,executable,{executable:true})],[String(mint),info(TOKEN_PROGRAM_ID,mintBytes)],
  [String(vault),info(program,vaultBytes)],[String(source),token(vault,0n)],[String(drop),info(program,dropBytes)],
  [String(destination),token(drop,400n)],[String(programData),info(loader,binary)]]);
 const payments=new Map(manifest.leaves.map(leaf=>[leaf.recipient,communityAddresses({programId:program,authority,mint,recipient:leaf.recipient}).payment]));
 for(const payment of payments.values())rows.set(String(payment),null);
 const keys=Array.from({length:15},(_,index)=>key(index+20));
 for(const [index,value]of[[0,authority],[1,authority],[3,mint],[4,eligibility],[5,vault],[7,source],[8,drop],[10,destination]])keys[index]=value;
 keys.push(program);
 const balance=(accountIndex,amount)=>({accountIndex,mint:String(mint),uiTokenAmount:{amount:String(amount)}});
 const opening={slot:10,meta:{err:null,preTokenBalances:[balance(7,400),balance(10,0)],postTokenBalances:[balance(7,0),balance(10,400)]},
  transaction:{message:{staticAccountKeys:keys,compiledInstructions:[{programIdIndex:15,accountKeyIndexes:Array.from({length:15},(_,index)=>index),
   data:createHash('sha256').update('global:initialize_community_drop_from_reward_vault').digest().subarray(0,8)}]}}};
 const counts={archive:0,bank:0,genesis:0,program:0,reserve:0,header:0,binary:0,opening:0,status:0,individual:0};
 const f={record,rows,counts,program,programData,mint,vault,source,drop,destination,payments,opening,expectedHash,bankTransform:view=>view,archiveError:null,expectedBankAccounts:10,
  programRead:(...args)=>readProgramDataEvidence(...args),reserveRead:args=>readCommunityReserveStatus(args)};
 const connection={getGenesisHash:async()=>{counts.genesis++;return'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';},
  getMultipleAccountsInfoAndContext:async(addresses,options)=>{
   counts.bank++;assert.deepEqual(options,{commitment:'finalized'});assert.equal(addresses.length,f.expectedBankAccounts);
   assert.equal(new Set(addresses.map(String)).size,f.expectedBankAccounts);assert(!addresses.some(address=>address.equals(programData)));
   return f.bankTransform({context:{slot:20},value:addresses.map(address=>rows.get(String(address))??null)});
  },
  getAccountInfo:async(address,options)=>{
   if(address.equals(programData)){const row=rows.get(String(address));if(options?.dataSlice){counts.header++;return{...row,data:row.data.subarray(0,45)};}counts.binary++;return row;}
   counts.individual++;return rows.get(String(address))??null;
  },
  getSignatureStatus:async signature=>{counts.status++;assert.equal(signature,'opening');return{value:{confirmationStatus:'finalized',err:null}};},
  getTransaction:async signature=>{counts.opening++;assert.equal(signature,'opening');return opening;}};
 const service=createCommunityClaimService({connection,programId:program,authority,eligibilityMint:eligibility,expectedCommunityProgramDataSha256:expectedHash,
  store:{read:async()=>({communityDrops:{[String(mint)]:record}}),transaction:async()=>assert.fail('Recipient proof cannot write state.')},
  snapshotArchive:{identity:'a'.repeat(64),save:async()=>assert.fail('A proof cannot rewrite its archive.'),read:async()=>{counts.archive++;if(f.archiveError)throw Error(f.archiveError);}},
  programEvidence:async(...args)=>{counts.program++;return f.programRead(...args);},
  reserveReader:async args=>{counts.reserve++;return f.reserveRead(args);}});
 Object.assign(f,{service,connection,authority});
 f.run=(input={})=>{f.expectedBankAccounts=6+(input.leaves||record.manifest.leaves).length;return service.automaticRecipientProofWave({record,leaves:record.manifest.leaves,...input});};
 f.claimed=index=>{
  const leaf=manifest.leaves[index],payment=payments.get(leaf.recipient),bytes=Buffer.alloc(92);disc('CommunityPayment').copy(bytes);
  drop.toBuffer().copy(bytes,8);new PublicKey(leaf.recipient).toBuffer().copy(bytes,40);bytes.writeBigUInt64LE(BigInt(leaf.amount),72);bytes.writeUInt32LE(index,80);
  rows.set(String(payment),info(program,bytes));
  const count=manifest.leaves.filter(item=>rows.get(String(payments.get(item.recipient)))).length;
  dropBytes.writeBigUInt64LE(BigInt(count*100),320);rows.get(String(destination)).data.writeBigUInt64LE(BigInt(400-count*100),64);
  return bytes;
 };
 return f;
}

test('four automatic recipients share one fresh verified account bank program reserve opening and archive read per wave',async()=>{
 const f=fixture(),proofs=await f.run();assert(proofs instanceof Map);assert.equal(proofs.size,4);
 for(const leaf of f.record.manifest.leaves){const proof=proofs.get(leaf.recipient);assert.equal(proof.status,'claimable');assert.equal(proof.amount,leaf.amount);assert.equal(proof.index,leaf.index);}
 assert.deepEqual(f.counts,{archive:1,bank:1,genesis:1,program:1,reserve:1,header:1,binary:1,opening:1,status:1,individual:0});
 f.claimed(1);const second=await f.run();assert.equal(second.get(f.record.manifest.leaves[1].recipient).status,'claimed');
 assert.equal(second.get(f.record.manifest.leaves[0].recipient).status,'claimable');
 assert.deepEqual(f.counts,{archive:2,bank:2,genesis:2,program:2,reserve:2,header:2,binary:1,opening:2,status:2,individual:0});
});

test('smaller automatic recipient waves read only their selected payment accounts in one fresh bank',async()=>{
 for(const indexes of [[1],[0,2],[0,2,3]]){
  const f=fixture(),leaves=indexes.map(index=>f.record.manifest.leaves[index]),proofs=await f.run({leaves});
  assert.deepEqual([...proofs.keys()],leaves.map(leaf=>leaf.recipient));assert([...proofs.values()].every(proof=>proof.status==='claimable'));
  assert.equal(f.counts.bank,1);assert.equal(f.counts.program,1);assert.equal(f.counts.reserve,1);assert.equal(f.counts.archive,1);
 }
});

test('automatic delivery wave uses one physical fresh proof and blockhash rent setup without per-leaf fallback',async()=>{
 const f=fixture();let latest=0,executions=0;const rents=[];
 f.connection.getLatestBlockhash=async commitment=>{assert.equal(commitment,'finalized');latest++;return{blockhash:String(key(63)),lastValidBlockHeight:100};};
 f.connection.getMinimumBalanceForRentExemption=async(size,commitment)=>{assert.equal(commitment,'finalized');rents.push(size);return size;};
 const delivery=createCommunityAutoDelivery({connection:f.connection,store:{read:async()=>({communityExecutions:{}})},
  service:f.service,authority:{publicKey:f.authority},programId:String(f.program),approvedHash:f.expectedHash,execute:async args=>{
   executions++;assert.equal(args.intent.root,f.record.manifest.root);assert.equal(args.intent.snapshotHash,f.record.manifest.snapshotHash);
   return args.prepare();
  }});
 for(let wave=1;wave<=2;wave++){
  const runner=await delivery.prepareWave(f.record,f.record.manifest.leaves);
  assert.equal(typeof runner,'function');const built=await Promise.all(f.record.manifest.leaves.map(leaf=>runner(leaf)));
  assert.equal(built.length,4);for(const plan of built){assert.equal(plan.estimatedRentLamports,'604');assert.equal(plan.lastValidBlockHeight,100);
   assert.equal(plan.transaction.message.header.numRequiredSignatures,1);assert.equal(plan.transaction.message.compiledInstructions.length,2);}
  assert.equal(latest,wave);assert.deepEqual(rents,Array.from({length:wave},()=>[512,92]).flat());assert.equal(executions,4*wave);
  assert.deepEqual(f.counts,{archive:wave,bank:wave,genesis:wave,program:wave,reserve:wave,header:wave,binary:1,opening:wave,status:wave,individual:0});
 }
});

test('automatic recipient waves reject duplicate oversized changed-record or corrupt local leaves before bank RPCs',async()=>{
 const cases=[f=>({leaves:[]}),f=>({leaves:Array(5).fill(f.record.manifest.leaves[0])}),
  f=>({leaves:[f.record.manifest.leaves[0],f.record.manifest.leaves[0]]}),
  f=>({leaves:[{...f.record.manifest.leaves[0],amount:'101'}]}),
  f=>({leaves:[{...f.record.manifest.leaves[0],index:1}]}),
  f=>({leaves:[{...f.record.manifest.leaves[0],recipient:String(key(60))}]}),
  f=>({leaves:[{...f.record.manifest.leaves[0],proof:['f'.repeat(64)]}]}),
  f=>({record:{...f.record,openingSignature:'another-opening'}}),f=>({record:{...f.record,programId:String(key(60))}}),
  f=>({record:{...f.record,eligibilityMint:String(key(61))}}),
  f=>({record:{...f.record,creator:String(key(60))}}),f=>({record:{...f.record,authority:String(key(60))}}),
  f=>({record:{...f.record,mint:String(key(61))}}),f=>({record:{...f.record,reservedBaseUnits:'401'}}),
  f=>({record:{...f.record,tokenProgram:String(key(62))}}),
  f=>({record:{...f.record,manifest:{...f.record.manifest,snapshotHash:'f'.repeat(64)}}}),
  f=>({record:{...f.record,manifest:{...f.record.manifest,expiresAt:f.record.manifest.expiresAt+1}}}),
  f=>({record:{...f.record,manifest:{...f.record.manifest,root:'f'.repeat(64)}}})];
 for(const change of cases){const f=fixture();await assert.rejects(f.run(change(f)));assert.equal(f.counts.bank,0);assert.equal(f.counts.program,0);assert.equal(f.counts.reserve,0);}
});

test('automatic recipient wave fails closed on bad archive bank context missing common accounts code or opening proof',async()=>{
 const cases=[f=>{f.archiveError='Archived raw evidence differs.';},f=>{f.bankTransform=view=>({...view,context:{slot:0}});},
  f=>{f.bankTransform=view=>({...view,value:view.value.slice(1)});},
  ...['program','mint','vault','source','drop','destination'].map(name=>f=>{f.rows.set(String(f[name]),null);}),
  f=>{const row=f.rows.get(String(f.programData));row.data.writeBigUInt64LE(2n,4);},
  f=>{f.opening.meta.err={InstructionError:[0,1]};}];
 for(const change of cases){const f=fixture();const initial=await f.run();assert([...initial.values()].every(proof=>proof.status==='claimable'));
  change(f);let authorized=false;try{const proofs=await f.run();authorized=[...proofs.values()].some(proof=>['claimable','claimed'].includes(proof.status));}catch{}
  assert.equal(authorized,false,'Invalid common evidence must authorize no recipient.');}
});

test('positive payment in a fresh wave cannot bypass its owner allocation index or common verification',async()=>{
 for(const change of [bytes=>bytes.writeBigUInt64LE(99n,72),bytes=>bytes.writeUInt32LE(0,80),bytes=>key(60).toBuffer().copy(bytes,40)]){
  const f=fixture(),bytes=f.claimed(1);change(bytes);await assert.rejects(f.run(),/payment|allocation|proof/i);
 }
 const f=fixture();f.claimed(1);const payment=f.payments.get(f.record.manifest.leaves[1].recipient);f.rows.get(String(payment)).owner=key(60);
 await assert.rejects(f.run(),/payment|allocation|proof/i);
});

test('a subsequent recipient wave observes changed ProgramData and expiry instead of reusing prior claimability',async()=>{
 const f=fixture();await f.run();const row=f.rows.get(String(f.programData));row.data.writeBigUInt64LE(2n,4);
 await assert.rejects(f.run(),/differs from the reviewed build/);assert.equal(f.counts.header,2);assert.equal(f.counts.binary,2);
 const expired=fixture();expired.record.manifest.claimWindowSeconds=1;expired.record.manifest.expiresAt=expired.record.snapshot.blockTime+1;
 expired.rows.get(String(expired.drop)).data.writeBigInt64LE(BigInt(expired.record.manifest.expiresAt),336);
 const proofs=await expired.run();assert([...proofs.values()].every(proof=>proof.status==='expired'));
});

test('automatic recipient wave drains every started common proof read before surfacing a transport failure',async()=>{
 const f=fixture();let release,entered,settled=false;
 const held=new Promise(resolve=>{release=resolve;}),reserveEntered=new Promise(resolve=>{entered=resolve;});
 f.programRead=async()=>{throw Error('upstream is unavailable');};
 f.reserveRead=async args=>{entered();await held;return readCommunityReserveStatus(args);};
 const pending=f.run().then(value=>{settled=true;return value;},error=>{settled=true;return error;});
 await reserveEntered;await new Promise(resolve=>setImmediate(resolve));const settledBeforeDrain=settled;
 release();const failure=await pending;
 assert.equal(settledBeforeDrain,false,'A failed common proof must keep the wave owned until other started reads finish.');
 assert(failure instanceof Error);assert.match(failure.message,/upstream is unavailable/);
 assert.equal(f.counts.bank,1);assert.equal(f.counts.program,1);assert.equal(f.counts.reserve,1);
});

test('automatic recipient wave drains nested opening status RPCs after the parallel receipt read fails',async()=>{
 const f=fixture();let release,settled=false;const held=new Promise(resolve=>{release=resolve;});
 f.connection.getSignatureStatus=async()=>{f.counts.status++;await held;return{value:{confirmationStatus:'finalized',err:null}};};
 f.connection.getTransaction=async()=>{f.counts.opening++;throw Error('opening receipt transport unavailable');};
 const pending=f.run().then(()=>{settled=true;return null;},error=>{settled=true;return error;});
 await new Promise(resolve=>setImmediate(resolve));const beforeDrain=settled;release();const error=await pending;
 assert.equal(beforeDrain,false);assert.match(error.message,/opening receipt transport unavailable/);
 assert.equal(f.counts.status,1);assert.equal(f.counts.opening,1);
});
