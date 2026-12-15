import test from 'node:test';
import assert from 'node:assert/strict';
import {finishLaunchRegistration} from '../src/features/launch/registration.js';
import {SOLANA_GENESIS} from '../solana-network.js';
import * as handoff from '../src/features/launch/reward-vault-handoff.js';
import {initializeLaunchRegistrationRecovery} from '../src/app/startup/launch-registration-recovery.js';
import {policyMatchesJournal} from '../launch-journal.js';

const mint='33NPS7SsXjrY81c3dmKj1y8PFPtNLr3foCnZ3kJJFZzf',wallet='8'.repeat(43),authority='7'.repeat(43);
const preparationId='b'.repeat(64),messageHash='c'.repeat(64),intentHash='d'.repeat(64),intentId='reward:vault:'+intentHash;
const generationId='generation-qa',generationIdentityDigest='e'.repeat(64);
const ready={schemaVersion:1,kind:'reward-vault',preparationId,messageHash,intentHash,intentId,phase:'vault',walletSigners:[],financialAdmission:false,unsignedTransactionBase64:'AQ=='};
const terminal={schemaVersion:1,version:1,generationId,genesisHash:SOLANA_GENESIS.devnet,authority,family:'reward',intentHash,intentId,messageHash,phase:'vault',
 originalArchived:true,terminalOutcome:'succeeded',terminalSlot:201,signature:'3'.repeat(87),wireHash:'f'.repeat(64),reservationId:'1'.repeat(64),financialAdmission:false};
function fixture(){
 const key='funded.launch.'+mint,policy={chain:'solana',cluster:'devnet',mint,creatorWallet:wallet,signature:'2'.repeat(87),policySignature:'creator-consent',pumpFeeRoute:{initialAuthority:authority,transaction:'2'.repeat(87)},
  rewardVaultSetup:{version:1,cluster:'devnet',generationId,generationIdentityDigest,baselineSlot:200}};
 const store=new Map([[key,JSON.stringify(policy)]]),storage={getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)};
 const f={calls:[],storage,store,key,complete:0,session:{address:wallet},reply:{prepare:ready,execute:{...terminal,terminalSlot:null,terminalOutcome:null},recover:terminal}};
 const app={assertWalletSessionCurrent:s=>assert.equal(s.address,wallet,'Wallet changed'),recordLaunchEvent(){f.complete++;},setLaunchStatus(){},
  async apiRequest(path,{method,body}){
   assert.equal(method,'POST');const action=path.split('/').at(-1);f.calls.push(action);
   if(action==='launches'){
    assert.equal(body.rewardVaultSetup,undefined);
    f.onRegister?.();return {available:true,data:{onchainVerified:true,...policy,...f.registerPatch}};
   }
   assert.equal(path,'/api/custody/reward-vault/'+action);
   const expectedId=f.expectedIds?.shift()??preparationId;
   assert.deepEqual(body,action==='prepare'?{mint}:{mint,preparationId:expectedId});
   if(action!=='prepare'){
    assert.equal(JSON.parse(storage.getItem(key)).rewardVaultSetup.preparationId,expectedId);
    assert(!storage.getItem(key).includes('unsignedTransactionBase64'));
   }
   f.onCustody?.(action);
   const data=f.reply[action];if(data instanceof Error)throw data;
   return {available:true,data};
  }};
 f.run=()=>finishLaunchRegistration(app,{policy:JSON.parse(store.get(key)),session:f.session,journalId:'original',storage});
 return f;
}
test('selected launch retains the vault ID before execute and requires a matching finalized receipt before registration',async()=>{
 const f=fixture();await f.run();
 assert.deepEqual(f.calls,['prepare','execute','recover','launches']);assert.equal(f.complete,1);assert.equal(f.store.size,0);
});
test('unknown execution acknowledgement resumes the exact vault ID without preparing or executing again',async()=>{
 const f=fixture();f.reply.execute=Error('Lost acknowledgement');await assert.rejects(f.run());
 assert.deepEqual(f.calls,['prepare','execute']);assert.equal(f.complete,0);
 await f.run();assert.deepEqual(f.calls,['prepare','execute','recover','launches']);assert.equal(f.complete,1);
});
const successorId='4'.repeat(64),successorMessageHash='5'.repeat(64);
const successor={schemaVersion:1,status:'unsigned-successor',mint,generationId,generationIdentityDigest,
 previousPreparationId:preparationId,previousMessageHash:messageHash,preparationId:successorId,messageHash:successorMessageHash,
 intentHash,financialAdmission:false};
function successorFixture(recoveryOnly=false){
 const f=fixture(),draft=JSON.parse(f.store.get(f.key));
 Object.assign(draft.rewardVaultSetup,{preparationId,messageHash,intentHash,recoveryOnly});
 f.store.set(f.key,JSON.stringify(draft));
 f.reply.recover=successor;
 f.reply.execute={...terminal,messageHash:successorMessageHash};
 f.expectedIds=[preparationId,successorId];return f;
}
test('recovery durably adopts the exact unsigned preview successor before executing it',async()=>{
 const f=successorFixture();
 f.onCustody=action=>{
  if(action==='execute')assert.deepEqual(JSON.parse(f.store.get(f.key)).rewardVaultSetup,{
   version:1,cluster:'devnet',generationId,generationIdentityDigest,baselineSlot:200,preparationId:successorId,
   messageHash:successorMessageHash,intentHash,recoveryOnly:false,
  });
 };
 await f.run();
 assert.deepEqual(f.calls,['recover','execute','launches']);assert.equal(f.complete,1);
});
test('post-commit recovery-only preparation adopts an authorized successor after finalized expiry',async()=>{
 const f=fixture(),{unsignedTransactionBase64,...retained}=ready;
 // A failed native-facts read after commit retains the ID without execute authority.
 f.reply.prepare={...retained,status:'recovery-only',originalOnly:true};
 f.reply.recover=Error('Native facts temporarily unavailable');
 await assert.rejects(f.run());
 const original=f.store.get(f.key);
 assert.equal(JSON.parse(original).rewardVaultSetup.recoveryOnly,true);
 assert.deepEqual(f.calls,['prepare','recover']);
 // An ordinary unreserved projection still cannot authorize this old ticket.
 f.reply.recover={schemaVersion:1,preparationId,reservationId:terminal.reservationId,messageHash,status:'prepared',originalOnly:true,financialAdmission:false};
 await assert.rejects(f.run());
 assert.equal(f.store.get(f.key),original);
 assert.deepEqual(f.calls,['prepare','recover','recover']);
 // Only the typed private proof of an expired, never-reserved replacement advances it.
 f.reply.recover=successor;f.reply.execute={...terminal,messageHash:successorMessageHash};
 f.expectedIds=[preparationId,successorId];
 f.onCustody=action=>{
  if(action==='execute')assert.deepEqual(JSON.parse(f.store.get(f.key)).rewardVaultSetup,{
   version:1,cluster:'devnet',generationId,generationIdentityDigest,baselineSlot:200,preparationId:successorId,
   messageHash:successorMessageHash,intentHash,recoveryOnly:false,
  });
 };
 await f.run();
 assert.deepEqual(f.calls,['prepare','recover','recover','recover','execute','launches']);
 assert.equal(f.complete,1);assert.equal(f.store.size,0);
});

test('unsigned successor refuses changed binding, changed draft, and non-durable writes',async()=>{
 for(const recoveryOnly of [false,true]){
 for(const patch of [
  {previousPreparationId:'0'.repeat(64)},{previousMessageHash:'0'.repeat(64)},{preparationId},{messageHash},
  {mint:'other'},{generationId:'other'},{generationIdentityDigest:'0'.repeat(64)},{intentHash:'0'.repeat(64)},
  {preparationId:'malformed'},{signature:terminal.signature},
 ]){
  const f=successorFixture(recoveryOnly),old=f.store.get(f.key);f.reply.recover={...successor,...patch};
  await assert.rejects(f.run());assert.deepEqual(f.calls,['recover']);assert.equal(f.store.get(f.key),old);
 }
 const switched=successorFixture(recoveryOnly);switched.onCustody=()=>switched.store.set(switched.key,'new draft');
 await assert.rejects(switched.run());assert.deepEqual(switched.calls,['recover']);assert.equal(switched.store.get(switched.key),'new draft');
 const blocked=successorFixture(recoveryOnly),saved=blocked.store.get(blocked.key);
 blocked.storage.setItem=()=>{};
 await assert.rejects(blocked.run());assert.deepEqual(blocked.calls,['recover']);assert.equal(blocked.store.get(blocked.key),saved);
 }
});
test('a terminal receipt for the replaced preview cannot complete the successor',async()=>{
 const f=successorFixture();f.reply.execute=terminal;
 await assert.rejects(f.run());assert.deepEqual(f.calls,['recover','execute']);assert.equal(f.complete,0);
 assert.equal(JSON.parse(f.store.get(f.key)).rewardVaultSetup.preparationId,successorId);
});
test('saved vault resumes an exactly prepared original once and leaves any reserved or uncertain original in recovery',async()=>{
 const unreserved={schemaVersion:1,preparationId,reservationId:terminal.reservationId,messageHash,status:'prepared',originalOnly:true,financialAdmission:false};
 const seed=()=>{
  const f=fixture(),draft=JSON.parse(f.store.get(f.key));
  Object.assign(draft.rewardVaultSetup,{preparationId,messageHash,intentHash});f.store.set(f.key,JSON.stringify(draft));
  return f;
 };
 const f=seed();f.reply.recover=unreserved;f.reply.execute=terminal;await f.run();
 assert.deepEqual(f.calls,['recover','execute','launches']);assert.equal(f.complete,1);
 for(const patch of [{status:'reserved'},{transportState:'uncertain'},{originalArchived:false},{messageHash:'0'.repeat(64)},{originalOnly:false},{preparationId:'f'.repeat(64)}]){
  const blocked=seed();blocked.reply.recover={...unreserved,...patch};await assert.rejects(blocked.run());
  assert.deepEqual(blocked.calls,['recover']);assert.equal(blocked.complete,0);
 }
 const closed=seed(),draft=JSON.parse(closed.store.get(closed.key));draft.rewardVaultSetup.recoveryOnly=true;
 closed.store.set(closed.key,JSON.stringify(draft));closed.reply.recover=unreserved;await assert.rejects(closed.run());
 assert.deepEqual(closed.calls,['recover']);
});
test('recovery-only and invalid receipts never authorize registration or request wallet transaction signatures',async()=>{
 for(const patch of [{messageHash:'0'.repeat(64)},{intentId:'foreign'},{family:'paired'},{terminalSlot:199},{terminalOutcome:'failed'},{originalArchived:false},{generationId:'foreign'},{authority:wallet},{signature:null}]){
  const f=fixture();const {unsignedTransactionBase64,...rest}=ready;f.reply.prepare={...rest,status:'recovery-only',originalOnly:true};
  f.reply.recover={...terminal,...patch};await assert.rejects(f.run());
  assert.deepEqual(f.calls,['prepare','recover']);assert.equal(f.complete,0);assert(f.store.has(f.key));
 }
});
test('malformed preparation, changed creator or unavailable durable storage stops before vault execution',async()=>{
 for(const patch of [{kind:'other'},{walletSigners:[wallet]},{financialAdmission:true},{preparationId:'wrong'},{intentId:'wrong'}]){
  const f=fixture();f.reply.prepare={...ready,...patch};await assert.rejects(f.run());assert.deepEqual(f.calls,['prepare']);
 }
 const f=fixture();f.storage.setItem=()=>{};await assert.rejects(f.run());assert.deepEqual(f.calls,['prepare']);
 const switched=fixture();switched.session.address=authority;await assert.rejects(switched.run());assert.deepEqual(switched.calls,[]);
});
test('registration recovery rejects missing originals, changed generations and other clusters before any wallet or custody action',async()=>{
 const f=fixture(),policy=JSON.parse(f.store.get(f.key)),generationAdmission=policy.rewardVaultSetup;
 const config={cluster:'devnet',generationAdmission,initialAuthority:authority,programId:'selected'};
 policy.pumpFeeRoute.programId='selected';
 assert.equal(typeof handoff.requireRewardVaultRecovery,'function');
 handoff.requireRewardVaultRecovery(policy,config);
 assert.throws(()=>handoff.requireRewardVaultRecovery({...policy,rewardVaultSetup:{...generationAdmission,preparationId}},config));
 policy.rewardVaultSetup={...generationAdmission,preparationId,messageHash,intentHash};
 handoff.requireRewardVaultRecovery(policy,config);
 for(const changed of [{cluster:'mainnet-beta'},{programId:'other'},{initialAuthority:wallet},{generationAdmission:null},
  {generationAdmission:{...generationAdmission,generationIdentityDigest:'9'.repeat(64)}}])
  assert.throws(()=>handoff.requireRewardVaultRecovery(policy,{...config,...changed}));
 assert.throws(()=>handoff.requireRewardVaultRecovery({...policy,rewardVaultSetup:undefined},config));
});
test('registration requires the original owner, launch signature, fee-route transaction and unchanged recovery draft',async()=>{
 for(const patch of [{creatorWallet:authority},{signature:'foreign'},{pumpFeeRoute:{transaction:'foreign'}}]){
  const f=fixture();f.registerPatch=patch;await assert.rejects(f.run());assert.equal(f.complete,0);assert(f.store.has(f.key));
 }
 const f=fixture();f.onRegister=()=>f.store.set(f.key,'replacement');await assert.rejects(f.run());
 assert.equal(f.complete,0);assert.equal(f.store.get(f.key),'replacement');
});
test('recovery ignores a matching listing if the wallet or local draft changed while reading it',async t=>{
 const prior=['localStorage','window'].map(name=>[name,Object.getOwnPropertyDescriptor(globalThis,name)]);
 t.after(()=>{for(const [name,descriptor] of prior)if(descriptor)Object.defineProperty(globalThis,name,descriptor);else delete globalThis[name];});
 for(const change of ['wallet','draft']){
  const f=fixture(),policy=JSON.parse(f.store.get(f.key)),id='existing';
  let handle,report,current=true;
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:f.storage});
  Object.defineProperty(globalThis,'window',{configurable:true,value:{
   addEventListener:(_,callback)=>{handle=callback;},dispatchEvent:e=>{report=e.detail.message;},
  }});
  initializeLaunchRegistrationRecovery({
   readLaunchJournal:()=>[{id,mint,payer:wallet,state:'registration-pending',cluster:'devnet',signature:policy.signature}],
   policyMatchesJournal,captureWalletSession:()=>f.session,assertWalletSessionCurrent:()=>{if(!current)throw Error('Wallet changed');},
   recordLaunchEvent:()=>f.complete++,apiRequest:async()=>{
    if(change==='wallet')current=false;else f.store.set(f.key,'replacement');
    return {available:true,data:[{...policy,onchainVerified:true}]};
   },
  });
  await handle({detail:{id,mint}});
  assert.equal(f.complete,0);assert.match(report,/changed/i);
  assert.equal(f.store.get(f.key),change==='wallet'?JSON.stringify(policy):'replacement');
 }
});
