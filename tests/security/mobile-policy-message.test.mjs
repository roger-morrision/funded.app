import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair} from '@solana/web3.js';
import nacl from 'tweetnacl';
import {createMobileWalletRelay} from '../../server/mobile-wallet-relay.mjs';
import {launchPolicyStatement} from '../../launch-policy-auth.js';
import {APPROVED_PROTOCOL_FEE_SPLIT} from '../../distribution-policy.js';
import {MARKETING_AGENCY_POLICY,newLaunchAgencySelection} from '../../config/marketing-agency.js';
const payer=Keypair.fromSeed(new Uint8Array(32).fill(85)),key=String(payer.publicKey);
const origin='https://funded.vip',id='a'.repeat(48),pollToken='b'.repeat(64);
const message=launchPolicyStatement({mint:key,creatorWallet:key,cluster:'devnet',signature:'1'.repeat(88),
  communityAllocation:3,developerLockSeconds:300,xUserId:'2076871542202638336',
  feeDistribution:{creatorDirected:{shares:{creatorWalletPercent:50,holderAirdropPercent:20,solClaimPercent:10},recipients:{xAccount:'@JohnTrand83'}}},
  pumpFeeRoute:{scope:'per-mint-v3',router:key,programId:key,initialAuthority:key,protocolSplit:APPROVED_PROTOCOL_FEE_SPLIT},
  marketingAgency:{version:MARKETING_AGENCY_POLICY.version,configRevision:'1',selectedAgents:newLaunchAgencySelection()},
  launchServiceFee:{quoteId:'q'.repeat(64),policyHash:'f'.repeat(64),amountLamports:'20000000',recipient:key}});
function fixture(){const relay=createMobileWalletRelay({appOrigin:origin});return async(path,body,method='POST')=>{
  let status,data;await relay.handle({method,headers:{origin,'x-mobile-wallet-token':pollToken}},
    {writeHead(s){status=s;},end(v){data=JSON.parse(String(v));}},new URL(path,origin),async()=>body);return{status,data};
};}
test('mobile relay accepts the current launch policy and verifies its exact full message',async()=>{
  assert(message.length>1024);const call=fixture();
  assert.equal((await call('/api/mobile-wallet/relay',{id,pollToken,signRequest:{message,publicKey:key}})).status,201);
  assert.equal((await call('/api/mobile-wallet/sign-request/'+id,null,'GET')).data.message,message);
  const signature=Buffer.from(nacl.sign.detached(new TextEncoder().encode(message),payer.secretKey)).toString('base64');
  assert.equal((await call('/api/mobile-wallet/sign/'+id,{signature})).status,200);
});
test('mobile relay keeps a bounded message limit',async()=>{
  const call=fixture();assert.equal((await call('/api/mobile-wallet/relay',{id,pollToken,signRequest:{message:'x'.repeat(8193),publicKey:key}})).status,400);
});
