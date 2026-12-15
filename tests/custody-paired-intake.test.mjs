import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PublicKey} from '@solana/web3.js';
import {PUMP_PROGRAM_ID,bondingCurvePda} from '@pump-fun/pump-sdk';
import {deriveMintRouterV3} from '../mint-router-v3.js';
import {pairedClaimFixture} from './helpers/paired-claim-fixture.mjs';
import {readPairedClaimPreparations} from '../server/paired-claim-preparation.mjs';
import {restorePairedAccount} from '../server/paired-claim-intent.mjs';
import {snapshotCustodySourceRequest} from '../server/devnet-generation-custody-source.mjs';
import {pairedFundingSelector,requirePairedFundingTerms,requirePairedFundingEnabled} from '../server/custody-paired-source.mjs';

async function nativePreparation(kind,token2022=false){
 const f=await pairedClaimFixture({kind,token2022}),i=f.intent;
 const curve=Buffer.alloc(166);createHash('sha256').update('account:BondingCurve').digest().subarray(0,8).copy(curve);
 deriveMintRouterV3(i.programId,i.mint).address.toBuffer().copy(curve,49);
 new PublicKey(i.quoteMint).toBuffer().copy(curve,83);
 const accounts=new Map(Object.entries(f.before.accounts).map(([name,v])=>[name,restorePairedAccount(v)]));
 const curveAddress=String(bondingCurvePda(new PublicKey(i.mint)));
 accounts.set(curveAddress,{owner:PUMP_PROGRAM_ID,executable:false,lamports:1000,data:curve});
 const result=value=>({context:{slot:220},value});
 const connection={...f.connection,getSlot:async()=>220,
  getAccountInfo:async a=>accounts.has(String(a))?accounts.get(String(a)):(await f.connection.getAccountInfoAndContext(a)).value,
  getAccountInfoAndContext:async a=>accounts.has(String(a))?result(accounts.get(String(a))):f.connection.getAccountInfoAndContext(a),
  getMultipleAccountsInfoAndContext:async aa=>result(aa.map(a=>accounts.get(String(a))??null)),
  getLatestBlockhashAndContext:async()=>result({blockhash:f.before.blockhash,lastValidBlockHeight:500}),
  getFeeForMessage:async(message,commitment)=>{assert.equal(commitment,'finalized');return result(message.header.numRequiredSignatures*5000);},
  getMinimumBalanceForRentExemption:async space=>1000+space,
  getSignaturesForAddress:async()=>[{signature:i.sourceMembership[0].signature,slot:150,err:null,confirmationStatus:'finalized'}]};
 const {intents:[p]}=await readPairedClaimPreparations({connection,generation:{generationId:i.generationId,cluster:'devnet',genesisHash:i.genesisHash,programId:i.programId,programDataSha256:i.programDataSha256,authority:i.authority,baselineSlot:100},launch:f.launch,state:{},wallet:i.wallet,kind,operationsRecipient:i.recipients[0]});
 return {intent:p.intent,...p.preparation};
}
test('private paired intake accepts only closed creator and referral wallet selectors',async()=>{
 const {intent:{mint,wallet}}=await pairedClaimFixture(),data={schemaVersion:1,mint,wallet,kind:'creator'};
 assert.deepEqual(pairedFundingSelector(data),data);
 for(const extra of [{kind:'x'},{kind:'automation'},{amountUnits:'1'},{quoteMint:mint},{intentId:'a'.repeat(64)},{wallet:'unknown'},{schemaVersion:2}])assert.throws(()=>pairedFundingSelector({...data,...extra}));
 let calls=0;Object.defineProperty(data,'kind',{enumerable:true,get(){calls++;return 'creator';}});
 assert.throws(()=>pairedFundingSelector(data));assert.equal(calls,0);
});
test('private paired funding requires its own worker and category flags and never authorizes X',()=>{
 const env={FUNDED_V3_PAIRED_TOKEN_WORKER_ENABLED:'true',FUNDED_V3_CREATOR_WALLET_PAYOUT_ENABLED:'true'};
 requirePairedFundingEnabled(env,'creator');
 assert.throws(()=>requirePairedFundingEnabled(env,'referral'));
 env.FUNDED_V3_PAIRED_PROTOCOL_PAYOUT_ENABLED='true';requirePairedFundingEnabled(env,'referral');
 assert.throws(()=>requirePairedFundingEnabled(env,'x'));
 env.FUNDED_V3_PAIRED_TOKEN_WORKER_ENABLED='false';
 for(const kind of ['creator','referral'])assert.throws(()=>requirePairedFundingEnabled(env,kind));
});
test('private paired funding freezes whole native creator and referral shares and exact SPL or Token2022 costs',async()=>{
 for(const kind of ['creator','referral'])for(const token2022 of [false,true]){
  const input=await nativePreparation(kind,token2022),quote=requirePairedFundingTerms(input);
  assert.equal(quote.feePayer,input.intent.wallet);assert.equal(quote.networkFeeLamports,'10000');
  assert.equal(quote.rentItems.find(i=>i.kind==='destination-ata').space,token2022?170:165);
  assert.equal(quote.rentItems.some(i=>i.kind==='referral-approval'),kind==='referral');
  for(const change of [p=>p.intent.amountUnits='1',p=>p.intent.automationHash=null,p=>p.intent.wallet=p.intent.authority,p=>p.intent.decimals++,p=>p.intent.tokenProgram=p.intent.programId,p=>p.intent.sourceMembership[0].amountUnits='1',p=>delete p.before.accounts[String(bondingCurvePda(new PublicKey(p.intent.mint)))],p=>p.phase='vault']){
   const altered=structuredClone(input);change(altered);assert.throws(()=>requirePairedFundingTerms(altered));
  }
 }
});
test('private paired custody source accepts only fixed protected funding and never legacy paired transport',async()=>{
 const {intent:i}=await pairedClaimFixture(),hash='1'.repeat(64);
 const claim={operation:'custody-sign',family:'paired',phase:'funding',source:{kind:'protected-v3-launch',mint:i.mint},intentId:hash,intentHash:hash,messageHash:hash,reservationId:hash,quoteHash:hash,signerPublicKey:i.authority};
 assert.deepEqual(snapshotCustodySourceRequest(claim),claim);
 const {signerPublicKey,...rest}=claim;assert.equal(snapshotCustodySourceRequest({...rest,operation:'custody-send',wireHash:hash}).family,'paired');
 for(const delta of [{operation:'paired-claim-sign'},{operation:'paired-claim-send'},{phase:'vault'},{phase:'automation'},{phase:'payout'},{intentId:'other'},{source:{...claim.source,kind:'plain-pair-launch'}}])assert.throws(()=>snapshotCustodySourceRequest({...claim,...delta}));
});

test('paired wallet and custody fees use the installed finalized commitment API and reject stale replies',async()=>{
 const {readPairedFundingFee}=await import('../server/custody-paired-source.mjs');
 const connection={getFeeForMessage:async(message,commitment)=>{assert.equal(commitment,'finalized');return{context:{slot:123},value:10000};}};
 assert.equal((await readPairedFundingFee(connection,{},123,'10000')).context.slot,123);
 await assert.rejects(readPairedFundingFee(connection,{},124,'10000'));
 await assert.rejects(readPairedFundingFee(connection,{},123,'9999'));
});
test('private paired intake rejects fabricated resident, injected connection and untrusted custody executor',async()=>{
 const {createCustodyPairedIntake}=await import('../server/custody-paired-intake.mjs');
 assert.equal(typeof createCustodyPairedIntake,'function');
 let calls=0;const unsafe={get custodyResident(){calls++;return {};}};assert.throws(()=>createCustodyPairedIntake(unsafe));assert.equal(calls,0);
 for(const value of [{custodyResident:{}},{custodyResident:{},connection:{}},{custodyResident:{},execution:{}}])assert.throws(()=>createCustodyPairedIntake(value));
});

test('paired execution and recovery require all saved original IDs and reject caller financial terms',async()=>{
 const {pairedOriginalSelector}=await import('../server/custody-paired-intake.mjs');
 const data={schemaVersion:1,preparationId:'a'.repeat(64),messageHash:'b'.repeat(64),intentId:'c'.repeat(64)};
 assert.deepEqual(pairedOriginalSelector(data),data);
 for(const key of Object.keys(data)){const incomplete={...data};delete incomplete[key];assert.throws(()=>pairedOriginalSelector(incomplete));}
 for(const extra of [{reservationId:'d'.repeat(64)},{walletTransactionBase64:'AA=='},{phase:'funding'},{kind:'creator'},{approve:true},{intentId:'bad'}])assert.throws(()=>pairedOriginalSelector({...data,...extra}));
 assert.throws(()=>pairedOriginalSelector(data,true));
 assert.throws(()=>pairedOriginalSelector({...data,walletTransactionBase64:'x'.repeat(1645)},true));
});
test('paired source rechecks the retained contribution, native proof, exact costs and authority floor under lock',async()=>{
 const {requirePairedFundingQuote}=await import('../server/custody-paired-source.mjs');
 const {pairedClaimDigest}=await import('../server/paired-claim-intent.mjs');
 const input=await nativePreparation('referral'),i=input.intent,quote=requirePairedFundingTerms(input);
 const requiredSigners=[i.wallet,i.authority],walletContributions=[{publicKey:i.wallet,signature:'frozen'}];
 const facts={activeGeneration:true,requiredSigners,walletContributions,quote,maximumWalletDebitLamports:quote.maximumWalletDebitLamports,maximumAuthorityDebitLamports:quote.maximumAuthorityDebitLamports,
  nativeSource:{intentHash:quote.intentHash,sourceMembershipHash:pairedClaimDigest(i.sourceMembership),preparationSlot:input.before.slot},policy:{authorityFloorLamports:'3000000000',authorityFloorComparison:'gte'}};
 const row={requiredSigners,walletContributions,quote:facts,request:{family:'paired',phase:'funding',sources:[{kind:'protected-v3-launch',mint:i.mint}],receivingWallets:[i.wallet],adapter:{kind:'paired-phase-v1',input}}};
 requirePairedFundingQuote(row,facts);
 for(const change of [q=>q.activeGeneration=false,q=>q.requiredSigners.reverse(),q=>q.walletContributions=[],q=>q.quote.walletRentLamports='0',q=>q.maximumAuthorityDebitLamports='0',q=>q.nativeSource.sourceMembershipHash='other',q=>q.policy.authorityFloorLamports='0']){
  const altered=structuredClone(facts);change(altered);assert.throws(()=>requirePairedFundingQuote(row,altered));
 }
});

test('paired continuation requires affirmative empty invocation history and the exact two wallet-first signers',async()=>{
 const {pairedSignerUninvoked}=await import('../server/custody-reservation-journal.mjs');
 const input=await nativePreparation('creator'),{wallet,authority}=input.intent,messageHash='1'.repeat(64);
 const row={request:{family:'paired',phase:'funding',authority,adapter:{kind:'paired-phase-v1',input}},
  revision:1,signing:{consumed:true,messageHash},messageHash,signerInvocations:[],requiredSigners:[wallet,authority],walletContributions:[{publicKey:wallet,signature:'original'}]};
 assert.equal(pairedSignerUninvoked(row),true);
 for(const change of [r=>delete r.signerInvocations,r=>r.signerInvocations=[{publicKey:authority}],r=>r.revision++,r=>r.signing.messageHash='other',
  r=>r.request.family='reward',r=>r.requiredSigners.reverse(),r=>r.walletContributions=[],r=>r.walletContributions[0].publicKey=authority,r=>r.signing.consumed=false,
  ...['original','transport','contributions','terminal'].map(k=>r=>r[k]=null)]){
  const next=structuredClone(row);change(next);assert.equal(pairedSignerUninvoked(next),false);
 }
});
test('paired expiry needs finalized height beyond lifetime, explicit invalid blockhash and a current observation slot',async()=>{
 const {pairedExpiryObserved,pairedUnsignedOnly}=await import('../server/custody-paired-source.mjs');
 const {before}=await nativePreparation('referral'),valid={value:false,context:{slot:before.slot}};
 assert.equal(pairedExpiryObserved(before,before.lastValidBlockHeight+1,valid),true);
 for(const [height,v] of [[before.lastValidBlockHeight,valid],[NaN,valid],[501,{...valid,value:null}],[501,{...valid,value:true}],[501,{value:false,context:{slot:before.slot-1}}],[501,null]])assert.equal(pairedExpiryObserved(before,height,v),false);
 const row={status:'prepared',phases:{funding:{before,beforeHash:'saved',messageHash:'saved'}}};
 assert.equal(pairedUnsignedOnly(row),true);
 for(const k of ['walletApproval','custody','signing','signerInvocations','transport','original','proof','failure','unsignedExpiry','terminal','costQuote']){
  const altered=structuredClone(row);altered.phases.funding[k]=null;assert.equal(pairedUnsignedOnly(altered),false);
 }
 assert.equal(pairedUnsignedOnly({...row,status:'pending'}),false);
});
test('paired native failure binds the exact wallet fee and cannot be inferred from a pending or successful transaction',async()=>{
 const {pairedFailureEvidence}=await import('../server/custody-paired-source.mjs');
 const terminal={outcome:'failed',transactionSlot:512,wireHash:'wire',signature:'saved',proofHash:'proof',actualWalletDebitLamports:'10000',actualAuthorityDebitLamports:'0',
  nativeEvidence:{kind:'exact-finalized-failure-v1',error:{InstructionError:[0,'InvalidArgument']},feeLamports:'10000'}};
 assert.equal(pairedFailureEvidence(terminal,'10000').feeLamports,'10000');
 for(const delta of [{outcome:'pending'},{outcome:'succeeded'},{nativeEvidence:null},{actualWalletDebitLamports:'10001'},{actualAuthorityDebitLamports:'1'},{nativeEvidence:{...terminal.nativeEvidence,error:null}}])
  assert.throws(()=>pairedFailureEvidence({...terminal,...delta},'10000'));
 assert.throws(()=>pairedFailureEvidence(terminal,'5000'));
});

test('unsealed paired expiry needs explicit absence of every alias, preparation, wallet partial and global reservation',async()=>{
 const {pairedUnsealedInventoryClear}=await import('../server/postgres/paired-claims.mjs');
 const clear={aliased:false,sealed:false,archived:false,reserved:false,reservationAlias:false};
 assert.equal(pairedUnsealedInventoryClear(clear),true);
 for(const key of Object.keys(clear)){
  for(const value of [true,null,undefined,'false',0])assert.equal(pairedUnsealedInventoryClear({...clear,[key]:value}),false);
 }
 assert.equal(pairedUnsealedInventoryClear(null),false);
});
