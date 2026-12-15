import test from 'node:test';
import assert from 'node:assert/strict';
import {NATIVE_MINT} from '@solana/spl-token';
import {pairedLaunchFixture,point,sha} from '../helpers/paired-launch-wire-fixture.mjs';

const api=()=>import('../../server/custody-paired-launch-policy.mjs');
const env={SOLANA_CLUSTER:'devnet',VITE_SOLANA_CLUSTER:'devnet',FUNDED_DEVNET_PAIRED_LAUNCH_ENABLED:'true',
 FUNDED_LAUNCH_PAIRED_POLICY_FILE:'/run/paired/policy.json',FUNDED_LAUNCH_PAIRED_POLICY_SHA256:sha('paired')};
test('paired launch policy is disabled by default and refuses partial pins, getters and nonliteral selectors',async()=>{
 const {pairedLaunchPolicyReferences:refs}=await api();
 assert.equal(refs({}).enabled,false);
 assert.equal(refs({...env,FUNDED_DEVNET_PAIRED_LAUNCH_ENABLED:'false'}).enabled,false);
 const selected=refs(Object.assign(Object.create(null),env));
 assert.equal(selected.enabled,true);assert.equal(selected.financialAdmission,false);
 assert.equal(selected.policyFileVerified,false);
 for(const patch of [{SOLANA_CLUSTER:'mainnet-beta'},{FUNDED_DEVNET_PAIRED_LAUNCH_ENABLED:true},
  {FUNDED_DEVNET_PAIRED_LAUNCH_ENABLED:'1'},{FUNDED_LAUNCH_PAIRED_POLICY_FILE:'/run/../file'},
  {FUNDED_LAUNCH_PAIRED_POLICY_SHA256:undefined},{FUNDED_LAUNCH_PAIRED_POLICY_FILE:undefined}])
  assert.throws(()=>refs({...env,...patch}));
 let called=false;const input={...env};
 Object.defineProperty(input,'FUNDED_LAUNCH_PAIRED_POLICY_FILE',{get(){called=true;}});
 assert.throws(()=>refs(input));assert.equal(called,false);
 assert.throws(()=>refs(new Proxy(env,{ownKeys(){called=true;}})));assert.equal(called,false);
});
test('paired operator policy binds the exact deployment, one external asset, fee keys, table and explicit integer economics',async()=>{
 const {validatePairedLaunchPolicy:validate}=await api();
 const {capture:{deployment:d,terms:t}}=await pairedLaunchFixture();
 const {generationId,generationIdentityDigest,programId,programDataSha256,authority,genesisHash,metadataOrigin,lookupTable,lookupTableHash,lookupAuthority}=d;
 const pins={generationId,generationIdentityDigest,programId,programDataSha256,authority,genesisHash,metadataOrigin,
  baseLaunchServicePolicySha256:sha('base')};
 const {quoteMint,tokenProgram,decimals,feeRecipient,buybackFeeRecipient}=t;
 const policy={version:1,kind:'paired-v3-launch',cluster:'devnet',...pins,lookupTable,lookupTableHash,lookupAuthority,
  quoteMint,tokenProgram,decimals,feeRecipient,buybackFeeRecipient,pricingMode:'exact-sdk-price-v1',maximumQuoteUnits:'9999999999',maxObservationAgeMs:60000};
 const valid=validate(policy,pins);
 assert.deepEqual(valid,policy);assert(Object.isFrozen(valid));assert.notEqual(valid,policy);
 for(const patch of [{quoteMint:String(NATIVE_MINT)},{programId:String(point('other'))},{genesisHash:sha('else')},{pricingMode:'allow-slippage'},
  {maximumQuoteUnits:'0'},{maximumQuoteUnits:'01'},{maximumQuoteUnits:'18446744073709551616'},{maximumQuoteUnits:100},
  {maxObservationAgeMs:0},{maxObservationAgeMs:600001},{feeRecipient:buybackFeeRecipient},{lookupTableHash:'bad'},
  {lookupAuthority:null},{metadataOrigin:'https://else.invalid'},{allowedTiers:['pro']},{financialAdmission:true},
  {baseLaunchServicePolicySha256:sha('changed')},{tokenProgram:programId},{decimals:'6'}])
  assert.throws(()=>validate({...policy,...patch},pins));
 for(const name of Object.keys(policy)){
  const copy={...policy};delete copy[name];assert.throws(()=>validate(copy,pins));
 }
});
test('paired quote request admits only mint-bound creator selections and no caller price, policy, referral or recovery override',async()=>{
 const {pairedLaunchInput:parse}=await api();
 const {capture:{terms:t}}=await pairedLaunchFixture();
 const {mint,payer,quoteMint,communityAllocation,creatorWalletPercent,holderAirdropPercent}=t;
 const request={mint,payer,quoteMint,communityAllocation,creatorWalletPercent,holderAirdropPercent,preparationId:'5ab47b27-7e8a-4805-a828-1b6e230e8040'};
 assert.deepEqual(parse(request),request);
 for(const patch of [{payer:mint},{quoteMint:mint},{communityAllocation:2},{communityAllocation:3.2},{creatorWalletPercent:41},
  {xUserId:'2'},{solClaimPercent:0},{developerBaseUnits:'1'},{tier:'pro'},{quoteId:'new'},{maximumQuoteUnits:'10'},
  {clock:Date.now},{native:{}},{policy:{}},{preparationId:''}])assert.throws(()=>parse({...request,...patch}));
 let called=false;
 const getter={...request};Object.defineProperty(getter,'mint',{get(){called=true;}});
 assert.throws(()=>parse(getter));assert(!called);
});
