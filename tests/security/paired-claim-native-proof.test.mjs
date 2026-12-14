import test from 'node:test';
import assert from 'node:assert/strict';

test('upfront source evidence validates exact native receipts without granting a signing permit',async()=>{
 const {pairedClaimFixture}=await import('../helpers/paired-claim-fixture.mjs');
 const {verifyPairedClaimSourceEvidence}=await import('../../server/paired-claim-native-proof.mjs');
 const f=await pairedClaimFixture(),result=await verifyPairedClaimSourceEvidence(f);assert(result);assert.equal(result.financialAdmission,false);assert.equal(result.intentHash,f.pins.intentHash);
 for(const mutation of ['source','source-token-credit','code','genesis']){const bad=await pairedClaimFixture();bad.mutate(mutation);assert.equal(await verifyPairedClaimSourceEvidence(bad),null,mutation);}
 const future=await pairedClaimFixture();future.before.slot=149;assert.equal(await verifyPairedClaimSourceEvidence(future),null);
});

test('native proof identity survives a later finalized observation and preserves native funding time',async()=>{
 const {pairedClaimFixture}=await import('../helpers/paired-claim-fixture.mjs');
 const {verifyPairedClaimPhase,requireVerifiedPairedPhase}=await import('../../server/paired-claim-native-proof.mjs');
 const f=await pairedClaimFixture({kind:'x'}),a=requireVerifiedPairedPhase(await verifyPairedClaimPhase(f),f.pins);
 f.mutate('later-context');const b=requireVerifiedPairedPhase(await verifyPairedClaimPhase(f),f.pins);
 assert.equal(a.blockTime,2);assert(b.accountContextSlot>a.accountContextSlot);assert.equal(a.proofHash,b.proofHash);
 f.native.blockTime=null;assert.equal(await verifyPairedClaimPhase(f),null);
});

// Synthetic transaction/account evidence exercises the actual pure verifier.
// No signer admission, owned-generation permit or live financial acceptance.
test('paired proof capabilities cannot be supplied as copied JSON',async()=>{
 const {requireVerifiedPairedPhase}=await import('../../server/paired-claim-native-proof.mjs');
 assert.throws(()=>requireVerifiedPairedPhase({verified:true},{generationId:'test',intentHash:'a'.repeat(64),phase:'funding',wireHash:'b'.repeat(64),signature:'synthetic'}),/proof|verified|capability/i);
});

test('canonical paired creator referral and X funding originals prove only their exact native delivery',async()=>{
 const {pairedClaimFixture}=await import('../helpers/paired-claim-fixture.mjs');
 const {verifyPairedClaimPhase,requireVerifiedPairedPhase}=await import('../../server/paired-claim-native-proof.mjs');
 for(const kind of ['creator','referral','x'])for(const token2022 of [false,true]){
  const f=await pairedClaimFixture({kind,token2022});const proof=await verifyPairedClaimPhase(f);
  assert(proof,kind+' native proof');const p=requireVerifiedPairedPhase(proof,f.pins);
  assert.equal(p.amountUnits,'100');assert.equal(p.costs.walletRentLamports,kind==='x'?'0':f.ataRent);
  assert.equal(p.costs.networkFeeLamports,'10000');assert.equal(p.quoteMint,f.intent.quoteMint);
  assert.throws(()=>requireVerifiedPairedPhase(structuredClone(p),f.pins));
  assert.throws(()=>requireVerifiedPairedPhase(proof,{...f.pins,wireHash:'0'.repeat(64)}));
 }
});

test('same-original setup proves new automation and vault without asserting a funding payment',async()=>{
 const {pairedClaimFixture}=await import('../helpers/paired-claim-fixture.mjs');
 const {verifyPairedClaimPhase,requireVerifiedPairedPhase}=await import('../../server/paired-claim-native-proof.mjs');
 for(const phase of ['automation','vault']){
  const f=await pairedClaimFixture({kind:'x',phase});const proof=await verifyPairedClaimPhase(f);assert(proof,phase);
  const p=requireVerifiedPairedPhase(proof,f.pins);assert.equal(p.amountUnits,'0');assert.equal(p.costs.feePayer,f.intent.authority);
 }
});

test('native proof rejects changed code accounts receipts token metadata message costs and source evidence',async()=>{
 const {pairedClaimFixture}=await import('../helpers/paired-claim-fixture.mjs');
 const {verifyPairedClaimPhase}=await import('../../server/paired-claim-native-proof.mjs');
 for(const mutation of ['genesis','code','code-slot','stale-context','withdrawal-size','withdrawal-id','withdrawal-amount','withdrawal-recipient',
  'token-credit','token-debit','token-owner','token-mint','token-program','token-decimals','token-overflow','extra-token','fee','rent-payer','extra-native','message','source','source-token-credit']){
  const f=await pairedClaimFixture();f.mutate(mutation);assert.equal(await verifyPairedClaimPhase(f),null,mutation);
 }
 for(const mutation of ['approval-size','approval-consumed','approval-beneficiary']){
  const f=await pairedClaimFixture({kind:'referral'});f.mutate(mutation);assert.equal(await verifyPairedClaimPhase(f),null,mutation);
 }
});

test('pure canonical validators preserve original messages wallet contributions priority limits and unsupported states',async()=>{
 const {pairedClaimFixture}=await import('../helpers/paired-claim-fixture.mjs');
 const {buildPairedClaimTransaction,requirePairedClaimIntent,requirePairedClaimOriginal}=await import('../../server/paired-claim-intent.mjs');
 const {quotePairedClaimCosts,requirePairedClaimCostQuote}=await import('../../server/paired-claim-costs.mjs');
 const f=await pairedClaimFixture();assert.equal(requirePairedClaimIntent(f.intent).intentHash,f.pins.intentHash);
 const quote=quotePairedClaimCosts(f);assert.deepEqual(requirePairedClaimCostQuote(quote,f),quote);
 assert.throws(()=>requirePairedClaimCostQuote({...quote,authorityRentLamports:'0'},f));
 for(const field of ['quoteMint','wallet','authority','policyHash','withdrawalId','amountUnits','beneficiary']){
  const intent=structuredClone(f.intent);intent[field]=typeof intent[field]==='number'?99:'changed';assert.throws(()=>requirePairedClaimIntent(intent),field);
 }
 const bad=structuredClone(f.original);bad.transactionBase64+='\n';assert.throws(()=>requirePairedClaimOriginal({...f,original:bad}));
 for(const phase of ['reserve','cycle','payout'])assert.throws(()=>buildPairedClaimTransaction({...f,phase}),/phase|support/i);
 const changed=structuredClone(f.before);changed.priority={units:1400001,microLamports:'1'};assert.throws(()=>buildPairedClaimTransaction({...f,before:changed}));
 assert.throws(()=>buildPairedClaimTransaction({...f,intent:{...f.intent,amountUnits:'50000'}}),/budget|ceiling|entitlement/i);
 const global=structuredClone(f.before),globalBytes=Buffer.from(global.accounts[f.intent.addresses.global].dataBase64,'base64');globalBytes[41]^=1;global.accounts[f.intent.addresses.global].dataBase64=globalBytes.toString('base64');
 assert.throws(()=>buildPairedClaimTransaction({...f,before:global}),/router|authority/i);
 for(const mutation of ['mint-extension','frozen-token','delegated-token','unsupported-account-extension']){
  const g=await pairedClaimFixture({token2022:true});g.mutate(mutation);assert.throws(()=>buildPairedClaimTransaction(g),mutation);
 }
});

test('wallet-only contributions retain their blockhash and signatures; complete proofs and costs refuse substitutions',async()=>{
 const {pairedClaimFixture}=await import('../helpers/paired-claim-fixture.mjs');
 const {buildPairedClaimTransaction,requirePairedClaimOriginal}=await import('../../server/paired-claim-intent.mjs');
 const {quotePairedClaimCosts}=await import('../../server/paired-claim-costs.mjs');
 const {verifyPairedClaimPhase}=await import('../../server/paired-claim-native-proof.mjs');
 const {SystemProgram}=await import('@solana/web3.js');
 const f=await pairedClaimFixture(),partial=buildPairedClaimTransaction(f);partial.partialSign(f.keys.wallet);
 const walletOnly={transactionBase64:partial.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64')};
 const accepted=requirePairedClaimOriginal({...f,original:walletOnly});assert.equal(accepted.cryptographicallyComplete,false);assert.deepEqual(accepted.missingSigners,[f.intent.authority]);
 assert.equal(await verifyPairedClaimPhase({...f,original:walletOnly}),null);
 const changed=buildPairedClaimTransaction(f);changed.add(SystemProgram.transfer({fromPubkey:f.keys.wallet.publicKey,toPubkey:f.keys.authority.publicKey,lamports:1}));changed.sign(f.keys.wallet,f.keys.authority);
 assert.throws(()=>requirePairedClaimOriginal({...f,original:{transactionBase64:changed.serialize().toString('base64')}}),/original message/);
 const floor=structuredClone(f.before);floor.accounts[f.intent.authority].lamports='3000000000';assert.throws(()=>quotePairedClaimCosts({...f,before:floor}),/reserve/);
 const carry=structuredClone(f.before),bytes=Buffer.from(carry.accounts[f.intent.addresses.ledger].dataBase64,'base64');bytes.writeBigUInt64LE(0n,72);carry.accounts[f.intent.addresses.ledger].dataBase64=bytes.toString('base64');
 assert.throws(()=>buildPairedClaimTransaction({...f,before:carry}),/conservation|carry/);
 assert.equal(await verifyPairedClaimPhase({...f,expectedContext:{...f.expectedContext,authority:f.intent.wallet}}),null);
});

test('one wallet can own independent canonical referral levels while wrapped assets and false X identities refuse',async()=>{
 const {pairedClaimFixture}=await import('../helpers/paired-claim-fixture.mjs');
 const {buildPairedClaimIntent,requirePairedClaimIntent}=await import('../../server/paired-claim-intent.mjs');
 const {verifyPairedClaimPhase}=await import('../../server/paired-claim-native-proof.mjs');
 const {NATIVE_MINT,NATIVE_MINT_2022}=await import('@solana/spl-token');
 const identities=[];
 for(const level of [1,2,3]){const f=await pairedClaimFixture({kind:'referral',level});assert(await verifyPairedClaimPhase(f));identities.push(requirePairedClaimIntent(f.intent).resourceKey);}
 assert.equal(new Set(identities).size,3);
 const f=await pairedClaimFixture({kind:'x'});
 for(const quoteMint of [String(NATIVE_MINT),String(NATIVE_MINT_2022)])assert.throws(()=>buildPairedClaimIntent({...f,context:{...f.context,quoteMint},xUserId:'12345'}),/quote/);
 assert.throws(()=>buildPairedClaimIntent({...f,xUserId:'12346'}));
 const {PublicKey}=await import('@solana/web3.js');
 assert.throws(()=>buildPairedClaimIntent({...f,share:{kind:'creator',claimable:'100'},launch:{...f.launch,creatorWallet:String(PublicKey.default)},wallet:String(PublicKey.default)}),/Ed25519/);
});

test('valid later ledger growth cannot attribute a different transaction-local token payment',async()=>{
 const {pairedClaimFixture}=await import('../helpers/paired-claim-fixture.mjs');
 const {verifyPairedClaimPhase}=await import('../../server/paired-claim-native-proof.mjs');
 const {agencyCategoryTargets,agencyProtocolUnits}=await import('../../agency-mint-router-v3.js');
 const f=await pairedClaimFixture(),ledger=f.accounts.get(f.intent.addresses.ledger).data,paid=agencyCategoryTargets(200000n,agencyProtocolUnits());
 ledger.writeBigUInt64LE(200000n,72);paid.forEach((v,n)=>ledger.writeBigUInt64LE(v,80+n*8));
 ledger.writeBigUInt64LE(300n,144);ledger.writeBigUInt64LE(300n,208);ledger.writeBigUInt64LE(paid[0]/2n,297);ledger.writeBigUInt64LE(paid[0]/2n,313);ledger.writeBigUInt64LE(paid[0],345);
 f.accounts.get(f.intent.addresses.sourceToken).data.writeBigUInt64LE(paid[0]-300n,64);f.accounts.get(f.intent.addresses.recipientToken).data.writeBigUInt64LE(300n,64);
 assert(await verifyPairedClaimPhase(f),'Unrelated later growth does not replace the original local payment proof.');
 f.mutate('token-credit');assert.equal(await verifyPairedClaimPhase(f),null);
});
