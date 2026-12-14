import test from 'node:test';
import assert from 'node:assert/strict';
import {pairedClaimFixture} from '../helpers/paired-claim-fixture.mjs';
import {verifyPairedClaimPhase,requireVerifiedPairedPhase} from '../../server/paired-claim-native-proof.mjs';

test('paired X context requires native funded capability and preserves deterministic Devnet cadence',async()=>{
 const {buildPairedXContext,requirePairedXContext}=await import('../../server/paired-x-context.mjs');
 const f=await pairedClaimFixture({kind:'x'}),fundingProof=await verifyPairedClaimPhase(f);
 assert.throws(()=>buildPairedXContext({intent:f.intent,fundingProof:{}}));
 const {context,contextHash,plan}=buildPairedXContext({intent:f.intent,fundingProof});
 assert.equal(context.cutoffAt,2);assert.equal(context.payoutAt,2);assert.equal(context.fundingBlockTime,2);
 assert.equal(plan.kind,'x');assert.equal(plan.manifest.asset,f.intent.quoteMint);assert.equal(plan.manifest.leaves.length,1);
 assert.equal(requirePairedXContext(context,{intent:f.intent,fundingProof}).contextHash,contextHash);
 for(const field of ['wallet','quoteMint','authority','fundingProofHash','fundingSlot','cutoffAt','payoutAt','cycleId','root']){
  const bad=structuredClone(context);bad[field]=typeof bad[field]==='number'?bad[field]+1:f.intent.mint;
  assert.throws(()=>requirePairedXContext(bad,{intent:f.intent,fundingProof}),field);
 }
});

test('dedicated reserve cycle and payout require actual finalized exact-original proofs',async()=>{
 const {pairedXFixture}=await import('../helpers/paired-x-fixture.mjs');
 for(const phase of ['reserve','cycle','payout'])for(const token2022 of [false,true]){
  const f=await pairedXFixture({phase,token2022}),proof=await verifyPairedClaimPhase(f);assert(proof,phase);
  const value=requireVerifiedPairedPhase(proof,f.pins);assert.equal(value.amountUnits,phase==='payout'?'100':'0');assert.equal(value.pairedXContextHash,f.before.pairedX.contextHash);
  assert.equal(value.costs.feePayer,f.intent.authority);assert.equal(value.costs.walletRentLamports,'0');
 }
});

test('paired X rejects pending funding, forged original bytes and malformed native phase effects',async()=>{
 const {pairedXFixture}=await import('../helpers/paired-x-fixture.mjs');
 const cases=[
  ['reserve','reserve-asset'],['reserve','reserve-bump'],['reserve','rent-payer'],['reserve','funding-pending'],['reserve','code'],
  ['cycle','root'],['cycle','cycle-bump'],['cycle','cutoff'],['cycle','liability'],['cycle','setup-token-change'],['cycle','message'],
  ['payout','payment-size'],['payout','payment-recipient'],['payout','payment-amount'],['payout','payment-received'],['payout','payment-time'],
  ['payout','token-credit'],['payout','token-owner'],['payout','token-program'],['payout','token-decimals'],['payout','extra-native'],['payout','fee'],['payout','funding-credit'],['payout','funding-missing'],['payout','failure'],
 ];
 for(const [phase,mode]of cases){
  const f=await pairedXFixture({phase}),a=f.context.addresses,account=addr=>f.accounts.get(addr).data;
  if(mode==='reserve-asset')account(a.reserve)[40]^=1;if(mode==='reserve-bump')account(a.reserve)[80]^=1;
  if(mode==='rent-payer'){const keys=f.transaction.compileMessage().accountKeys.map(String);f.native.meta.postBalances[keys.indexOf(f.intent.authority)]++;f.native.meta.postBalances[keys.indexOf(a.reserve)]--;}
  if(mode==='funding-pending')f.funding.native.meta.err={InstructionError:[0,'failed']};if(mode==='code')f.funding.mutate('code');
  if(mode==='root')account(a.cycle)[72]^=1;if(mode==='cycle-bump')account(a.cycle)[172]^=1;if(mode==='cutoff')account(a.cycle).writeBigInt64LE(3n,152);if(mode==='liability')account(a.reserve).writeBigUInt64LE(99n,72);
  if(mode==='setup-token-change')f.native.meta.postTokenBalances[0].uiTokenAmount.amount='99';if(mode==='message')f.native.transaction.message.recentBlockhash=f.intent.mint;
  if(mode==='payment-size')f.accounts.get(a.payment).data=account(a.payment).subarray(0,99);if(mode==='payment-recipient')account(a.payment)[40]^=1;if(mode==='payment-amount')account(a.payment).writeBigUInt64LE(99n,72);if(mode==='payment-received')account(a.payment).writeBigUInt64LE(99n,92);if(mode==='payment-time')account(a.payment).writeBigInt64LE(1n,84);
  if(mode==='token-credit')f.native.meta.postTokenBalances[1].uiTokenAmount.amount='99';if(mode==='token-owner')f.native.meta.postTokenBalances[1].owner=f.intent.authority;if(mode==='token-program')f.native.meta.postTokenBalances[1].programId=f.intent.programId;if(mode==='token-decimals')f.native.meta.postTokenBalances[1].uiTokenAmount.decimals++;
  if(mode==='extra-native')f.native.meta.postBalances[0]++;if(mode==='fee')f.native.meta.fee++;if(mode==='funding-credit')f.funding.mutate('token-credit');if(mode==='funding-missing'){const read=f.connection.getTransaction;f.connection.getTransaction=async(s,o)=>s===f.funding.original.signature?null:read(s,o);}if(mode==='failure')f.native.meta.err={InstructionError:[1,'failed']};
  assert.equal(await verifyPairedClaimPhase(f),null,phase+': '+mode);
 }
});

test('paired X exact preparations bind funding before, receiving wallet, costs and phase ABI',async()=>{
 const {pairedXFixture}=await import('../helpers/paired-x-fixture.mjs');
 const {buildPairedClaimTransaction,requirePairedClaimOriginal}=await import('../../server/paired-claim-intent.mjs');
 for(const phase of ['reserve','cycle','payout']){
  const f=await pairedXFixture({phase}),before=structuredClone(f.before);before.pairedX.fundingOriginal.signature=f.original.signature;
  assert.throws(()=>buildPairedClaimTransaction({...f,before}),'funding original');
  const priority=structuredClone(f.before);priority.priority={units:200000,microLamports:'1'};
  assert.throws(()=>buildPairedClaimTransaction({...f,before:priority}),'unsupported downstream priority');
  const changed=structuredClone(f.before);changed.blockhash=f.intent.mint;
  assert.throws(()=>requirePairedClaimOriginal({...f,before:changed}),'changed retained message');
 }
});

test('dedicated X service and read-only plan adapter refuse fake ownership and changed authentication',async()=>{
 const {createPairedXClaimService,requirePairedXSession}=await import('../../server/paired-x-claim-service.mjs');
 const {createPairedXPlanStore}=await import('../../server/paired-x-plan-store.mjs');
 const f=await pairedClaimFixture({kind:'x'}),session={wallet:f.intent.wallet,xUserId:f.intent.xUserId,expiresAt:Date.now()+60000};
 assert.equal(requirePairedXSession({session,intent:f.intent}),f.intent.wallet);
 assert.throws(()=>requirePairedXSession({session:{...session,xUserId:'another'},intent:f.intent}));
 assert.throws(()=>requirePairedXSession({session:{...session,wallet:f.intent.authority},intent:f.intent}));
 assert.throws(()=>createPairedXPlanStore({store:{financialAdmission:true}}));
 assert.throws(()=>createPairedXClaimService({store:{financialAdmission:true},authority:new Proxy({},{get(){assert.fail('Fake store touched custody.');}})}));
});

test('paired X payment keeps native receipt clock time without assuming RPC blockTime equality',async()=>{
 const {pairedXFixture}=await import('../helpers/paired-x-fixture.mjs'),f=await pairedXFixture();
 f.accounts.get(f.context.addresses.payment).data.writeBigInt64LE(6n,84);
 const proof=await verifyPairedClaimPhase(f);assert(proof);assert.equal(requireVerifiedPairedPhase(proof,f.pins).paymentPaidAt,'6');
});
