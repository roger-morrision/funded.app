import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair} from '@solana/web3.js';
import {pairedClaimFixture} from './helpers/paired-claim-fixture.mjs';
import {restorePairedAccount} from '../server/paired-claim-intent.mjs';
const api=()=>import('../server/custody-paired-discovery.mjs');
const key=n=>String(Keypair.fromSeed(new Uint8Array(32).fill(n)).publicKey);
async function fixture(){
 const f=await pairedClaimFixture({kind:'referral',whole:true}),i=f.intent;
 const descriptor={generationId:i.generationId,generationIdentityDigest:'a'.repeat(64),baselineSlot:100};
 const deployment={programId:i.programId,authority:i.authority},state={launches:{},devnetGenerationSources:{},v3Settlements:{}};
 function register(mint,n){
  const signature='native'+n;
  state.launches[mint]={...f.launch,mint,signature,pumpFeeRoute:{...f.launch.pumpFeeRoute,initialAuthority:i.authority}};
  state.devnetGenerationSources['protected-v3-launch:'+mint]={key:{kind:'protected-v3-launch',mint},sourceHash:'1'.repeat(64),
   binding:{generationId:i.generationId,generationIdentityDigest:descriptor.generationIdentityDigest},native:{slot:150+n,signature}};
 }
 register(i.mint,1);
 const reads=[],account=restorePairedAccount(f.before.accounts[i.automationAddress]);
 const connection={getMultipleAccountsInfoAndContext:async(keys,config)=>{
  reads.push({keys:keys.map(String),config});
  return{context:{slot:220},value:keys.map(k=>String(k)===i.automationAddress?account:null)};
 }};
 return{args:{state,descriptor,deployment,wallet:i.wallet,xUserId:null,cursor:null,connection},reads,register,account,i};
}
test('selected discovery uses only the exact finalized automation recipients when local settlement and referral labels disagree',async()=>{
 const {pairedDiscoveryPage}=await api(),{args,reads,i}=await fixture();
 delete args.state.launches[i.mint].onchainVerified; // Display metadata is not the managed registration.
 args.state.v3Settlements.wrong={mint:i.mint,status:'finalized',slot:171,referralUpline:[key(30)]};
 args.state.referrals={attributions:{[i.creator]:{referrer:key(30)}}};
 const page=await pairedDiscoveryPage(args);assert.equal(page.entries.length,1);
 assert.equal(page.entries[0].launch.mint,i.mint);assert.equal(page.entries[0].recipients[i.level],i.wallet);
 assert.deepEqual(reads,[{keys:[i.automationAddress],config:{commitment:'finalized',minContextSlot:151}}]);
 assert.equal((await pairedDiscoveryPage({...args,wallet:key(30)})).entries.length,0);
 assert.equal(page.discovery.incomplete,false);assert.equal(page.discovery.nextCursor,null);
});
test('paired discovery omits missing, wrong owner, wrong bump and wrong creator automation even when local data names this wallet',async()=>{
 const {pairedDiscoveryPage}=await api(),{args,account,i}=await fixture();
 args.state.v3Settlements.current={mint:i.mint,status:'finalized',slot:170,referralUpline:[i.wallet]};
 const altered=offset=>{const data=Buffer.from(account.data);data[offset]^=1;return{...account,data};};
 for(const bad of [null,{...account,owner:Keypair.generate().publicKey},{...account,executable:true},altered(0),altered(8),altered(40),altered(72),altered(232)]){
  const connection={getMultipleAccountsInfoAndContext:async()=>({context:{slot:222},value:[bad]})};
  assert.equal((await pairedDiscoveryPage({...args,connection})).entries.length,0);
 }
});
test('paired discovery bounds one explicit native batch and rejects stale inventory, identity, generation and receipt cursors',async()=>{
 const {pairedDiscoveryPage}=await api(),{args,register,reads,i}=await fixture();
 for(let n=31;n<44;n++)register(key(n),n);
 const first=await pairedDiscoveryPage(args);assert.equal(first.discovery.incomplete,true);assert.equal(reads.length,1);assert.equal(reads[0].keys.length,12);
 const cursor=first.discovery.nextCursor;assert.match(cursor,/^[a-f0-9]{64}$/);
 const next=await pairedDiscoveryPage({...args,cursor});
 assert.equal(next.discovery.incomplete,false);assert.equal(next.discovery.scope,first.discovery.scope);
 assert.equal(reads.length,2);assert.equal(reads[1].keys.length,2);assert.equal(new Set(reads.flatMap(r=>r.keys)).size,14);
 assert.equal([...first.entries,...next.entries].filter(row=>row.launch.mint===i.mint).length,1);
 for(const changed of [{cursor:'2'.repeat(64)},{wallet:key(75)},{xUserId:'429'},{descriptor:{...args.descriptor,generationId:'other'}}])
  await assert.rejects(pairedDiscoveryPage({...args,cursor,...changed}));
 register(key(88),11);await assert.rejects(pairedDiscoveryPage({...args,cursor}));assert.equal(reads.length,2);
});
test('selected paired discovery refuses an old native context and omits unmanaged sources before any native read',async()=>{
 const {pairedDiscoveryPage}=await api(),{args,reads,i}=await fixture();
 await assert.rejects(pairedDiscoveryPage({...args,connection:{getMultipleAccountsInfoAndContext:async()=>({context:{slot:150},value:[null]})}}));
 delete args.state.devnetGenerationSources['protected-v3-launch:'+i.mint];
 const page=await pairedDiscoveryPage(args);assert.equal(page.entries.length,0);assert.equal(reads.length,0);
});
test('paired receipt and native discovery continuations are independent single-purpose requests',async()=>{
 const {pairedPageRequest}=await import('../server/routes/paired-token-claims.mjs');
 const cursor='2'.repeat(64),parse=search=>pairedPageRequest(new URLSearchParams(search));
 assert.deepEqual(parse('wallet=A'),{discovery:true,receipts:true,cursor:null});
 assert.deepEqual(parse('wallet=A&discoveryAfter='+cursor),{discovery:true,receipts:false,cursor});
 assert.deepEqual(parse('wallet=A&receiptAfter='+cursor),{discovery:false,receipts:true,cursor});
 for(const query of ['wallet=A&receiptAfter='+cursor+'&discoveryAfter='+cursor,'wallet=A&discoveryAfter=bad',
  'wallet=A&wallet=B','wallet=A&discoveryAfter='+cursor+'&discoveryAfter='+cursor,'wallet=A&mint=bad'])
  assert.throws(()=>parse(query));
});
test('selected discovery pins the initialized quote mint owner and decimals for both supported token programs',async()=>{
 const {pairedQuoteIdentity}=await import('../server/paired-token-claims.mjs');
 for(const token2022 of [false,true]){
  const f=await pairedClaimFixture({kind:'creator',token2022}),{quoteMint,tokenProgram,decimals}=f.intent;
  const info=restorePairedAccount(f.before.accounts[quoteMint]);
  assert.deepEqual(pairedQuoteIdentity(quoteMint,info),{tokenProgram,decimals});
  for(const bad of [null,{...info,owner:Keypair.generate().publicKey},{...info,executable:true},
   {...info,data:Buffer.alloc(82)},{...info,data:Buffer.alloc(45)}])
   assert.throws(()=>pairedQuoteIdentity(quoteMint,bad));
 }
});
test('paired listing rejects receipt generation or program changes and binds public authority, wallet and X identity to the page scope',async()=>{
 const {pairedListingScope}=await import('../server/routes/paired-token-claims.mjs');
 const {args}=await fixture(),{descriptor,deployment:pairedDeployment,wallet,xUserId}=args;
 const pins={...descriptor,pairedDeployment},input={pins,wallet,xUserId,programId:pairedDeployment.programId,generationId:descriptor.generationId,history:descriptor};
 const id=pairedListingScope(input);assert.match(id,/^[0-9a-f]{64}$/);
 for(const update of [{wallet:key(70)},{xUserId:'123'},{pins:{...pins,pairedDeployment:{...pairedDeployment,authority:key(71)}}}])
  assert.notEqual(pairedListingScope({...input,...update}),id);
 for(const update of [{programId:key(72)},{generationId:'foreign'},{history:{...descriptor,generationId:'foreign'}},
  {history:{...descriptor,generationIdentityDigest:'c'.repeat(64)}}])assert.throws(()=>pairedListingScope({...input,...update}));
});
async function creatorRows(){
 const {createHash}=await import('node:crypto'),{PublicKey}=await import('@solana/web3.js');
 const {pairedClaimRows}=await import('../server/paired-token-claims.mjs');
 const {pairedDiscoveryPage}=await api(),{args}=await fixture(),f=await pairedClaimFixture({kind:'creator',whole:true});
 const i=f.intent,get=a=>restorePairedAccount(f.before.accounts[String(a)]);
 const curve=Buffer.alloc(166);createHash('sha256').update('account:BondingCurve').digest().subarray(0,8).copy(curve);
 new PublicKey(i.quoteMint).toBuffer().copy(curve,83);
 const mintReads=[];
 async function read(account,slot=223){
  const connection={getMultipleAccountsInfoAndContext:async()=>({context:{slot:222},value:[account]}),
   getAccountInfo:async a=>String(a)===i.quoteMint?get(a):{data:curve},
   getMultipleAccountsInfo:async keys=>keys.map(get),
   getAccountInfoAndContext:async(a,config)=>{mintReads.push(config);return{context:{slot},value:get(a)};}};
  const page=await pairedDiscoveryPage({...args,connection,wallet:i.wallet});
  return pairedClaimRows({connection,programId:i.programId,state:args.state,wallet:i.wallet,discoveryEntries:page.entries});
 }
 return{read,account:get(i.automationAddress),i,mintReads};
}
test('paired discovery preserves creator history but offers no fresh payout for missing or contradictory native automation',async()=>{
 const {read,account,i}=await creatorRows();
 const [ready]=await read(account);assert.equal(ready.claimableUnits,i.amountUnits);
 const changed=offset=>{const data=Buffer.from(account.data);data[offset]^=1;return{...account,data};};
 for(const bad of [null,{...account,owner:Keypair.generate().publicKey},changed(40),changed(232)]){
  const [row]=await read(bad);assert.equal(row.kind,'creator');assert.equal(row.claimableUnits,'0');
  assert.equal(row.fundingUnavailable,true);assert.equal(row.earnedUnits,ready.earnedUnits);
  assert.equal(row.claimedUnits,ready.claimedUnits);assert.equal(row.pendingUnits,i.amountUnits);
 }
});
test('selected quote identity requires a finalized native mint read at or after the automation observation',async()=>{
 const {read,account,mintReads}=await creatorRows();
 await assert.rejects(read(account,221));
 assert.deepEqual(mintReads,[{commitment:'finalized',minContextSlot:222}]);
});
test('fresh paired responses echo the exact current deployment and receipt scope without exposing a stale or oversized handoff',async()=>{
 const {pairedListingScope,pairedPublicEnvelope}=await import('../server/routes/paired-token-claims.mjs');
 const {args,i}=await fixture(),{descriptor,deployment:pairedDeployment,wallet}=args;
 const pins={...descriptor,pairedDeployment},input={pins,wallet,xUserId:'12345',programId:i.programId,generationId:i.generationId};
 const data={schemaVersion:1,mode:'paired-private-v1',wallet,kind:i.kind,mint:i.mint,generationId:i.generationId,results:[],financialAdmission:false};
 const before=pairedListingScope(input);
 const result=pairedPublicEnvelope(data,{...input,before});assert.equal(result.receiptScope,before);assert.deepEqual(result.pairedDeployment,pairedDeployment);
 for(const change of [{xUserId:null},{wallet:key(96)},{programId:key(77)},{pins:{...pins,pairedDeployment:{...pairedDeployment,authority:key(42)}}},
  {pins:{...pins,generationIdentityDigest:'e'.repeat(64)}}])assert.throws(()=>pairedPublicEnvelope(data,{...input,before,...change}));
 for(const change of [{generationId:'different'},{wallet:key(93)},{financialAdmission:true},{results:[{value:'a'.repeat(8192)}]}])
  assert.throws(()=>pairedPublicEnvelope({...data,...change},{...input,before}));
});
