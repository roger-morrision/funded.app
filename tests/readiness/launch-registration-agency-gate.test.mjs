import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair} from '@solana/web3.js';
import {createLaunchRegistrationRoutes} from '../../server/routes/launch-registration.mjs';
import {buildFeeDistributionPolicy} from '../../distribution-policy.js';
import {PROTOCOL_FEE_SPLIT} from '../../config/protocol-fee-split.js';
import {agencyProtocolSplit} from '../../agency-mint-router-v3.js';
import {MARKETING_AGENCY_POLICY,newLaunchAgencySelection} from '../../config/marketing-agency.js';

async function register({agencyEnabled=false,selection}={}) {
  const address=()=>Keypair.generate().publicKey.toBase58();
  const split=agencyEnabled?agencyProtocolSplit():PROTOCOL_FEE_SPLIT;
  const router=address(),programId=address(),initialAuthority=address();
  const input={mint:address(),chain:'solana',cluster:'devnet',signature:'test-receipt',
    creatorWallet:address(),communityAllocation:3,
    feeDistribution:buildFeeDistributionPolicy({creatorWalletPercent:50,holderAirdropPercent:30,solClaimPercent:0,feeRouterAddress:router},{fundedSplit:split}),
    pumpFeeRoute:{scope:'per-mint-v3',router,programId,initialAuthority,protocolSplit:split},
    ...(agencyEnabled?{marketingAgency:{version:MARKETING_AGENCY_POLICY.version,configRevision:'1',selectedAgents:selection}}:{})};
  let response;
  const handler=createLaunchRegistrationRoutes({solanaCluster:'devnet',body:async()=>input,
    env:agencyEnabled?{FUNDED_V3_AGENCY_ENABLED:'true'}:{},
    store:{readLaunch:async()=>null,read:async()=>({})},
    v3LaunchConfig:async()=>({ready:true,beneficiaryRoutingOnChainEnforced:true,programId,initialAuthority,protocolSplit:split,
      ...(agencyEnabled?{agency:{version:MARKETING_AGENCY_POLICY.version,configRevision:'1'}}:{})}),
    respond:(_res,status,body)=>{response={status,body};}});
  await handler({method:'POST'},{},new URL('http://localhost/api/launches'));
  return response;
}

test('legacy-policy registration reaches service-payment verification without an agency selection',async()=>{
  const response=await register();
  assert.equal(response.status,409);
  assert.match(response.body.error,/saved launch service fee quote and atomic payment/);
});

test('dedicated agency launches still reject a selection that omits the package agents',async()=>{
  const response=await register({agencyEnabled:true,selection:[]});
  assert.equal(response.status,409);
  assert.match(response.body.error,/signed agents must match the launch package/);
});

test('dedicated agency launches retain service-payment verification after matching package agents',async()=>{
  const response=await register({agencyEnabled:true,selection:newLaunchAgencySelection()});
  assert.equal(response.status,409);
  assert.match(response.body.error,/saved launch service fee quote and atomic payment/);
});
