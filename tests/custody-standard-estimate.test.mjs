import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,SystemProgram} from '@solana/web3.js';
import {readCustodyStandardEstimate,custodyStandardEstimateInstructions} from '../src/features/launch/custody-standard-estimate.js';
import {launchServiceFeeInstructions} from '../launch-service-fee.js';
import {DEFAULT_SERVICE_FEES} from '../service-fees.js';

function fixture(){
 const payer=Keypair.generate().publicKey,mint=Keypair.generate().publicKey,recipient=String(Keypair.generate().publicKey),calls=[];
 const generationAdmission={generationIdentityDigest:'a'.repeat(64)};
 const config={ready:true,standardLaunch:true,cluster:'devnet',programId:recipient,initialAuthority:recipient,generationAdmission,
  reserve:{lookupTable:recipient},agency:{version:1},protocolSplit:{fixed:true},serviceFees:{policy:DEFAULT_SERVICE_FEES,revision:0,hash:'b'.repeat(64),recipient}};
 const app={feeRouterState:{v3FeeRouter:{...config,split:config.protocolSplit}},assertWalletSessionCurrent(){},async apiRequest(path,options){calls.push({path,options});return {available:true,data:config};}};
 return {payer,mint,config,app,calls,session:{address:String(payer)}};
}
test('private Standard estimation reads fixed fee facts without issuing an executable launch quote',async()=>{
 const f=fixture(),estimate=await readCustodyStandardEstimate(f.app,f.session);
 assert.equal(estimate.id,null);assert.equal(estimate.estimateOnly,true);assert.deepEqual(f.calls,[{path:'/api/v3-launch-config',options:{cache:'no-store'}}]);
 const instructions=custodyStandardEstimateInstructions({payer:f.payer,mint:f.mint,estimate});
 assert(instructions[0].programId.equals(SystemProgram.programId));
 assert.throws(()=>launchServiceFeeInstructions({payer:f.payer,mint:f.mint,quote:estimate}),/network|quote/i);
});
test('private Standard estimate refuses a changed generation fee policy reserve or wallet before simulated spending',async()=>{
 for(const field of ['generationAdmission','serviceFees','reserve','agency','protocolSplit']){
  const f=fixture();f.config[field]={...f.config[field],changed:true};
  await assert.rejects(readCustodyStandardEstimate(f.app,f.session),/configuration changed/);
 }
 const f=fixture();f.app.assertWalletSessionCurrent=()=>{throw Error('Wallet changed');};await assert.rejects(readCustodyStandardEstimate(f.app,f.session),/Wallet changed/);
});
test('private Standard estimate cannot become a payment through an ID malformed expiry or another payer',async()=>{
 const f=fixture(),estimate=await readCustodyStandardEstimate(f.app,f.session);
 for(const patch of [{id:'launch_service_1_1234567890123456'},{expiresAt:'invalid'},{expiresAt:new Date(0).toISOString()},{payer:String(f.mint)},{estimateOnly:false},{amountLamports:'5000000001'}])
  assert.throws(()=>custodyStandardEstimateInstructions({payer:f.payer,mint:f.mint,estimate:{...estimate,...patch}}),/estimate|limit/i);
});

test('Standard developer estimate and signed purchase each use the escrow marker and the same full service transfer',async()=>{
 const f=fixture(),estimate=await readCustodyStandardEstimate(f.app,f.session);
 const {SOLANA_GENESIS}=await import('../solana-network.js');
 const args={payer:f.payer,mint:f.mint,escrowReceiptMarker:true};
 const simulated=custodyStandardEstimateInstructions({...args,estimate});
 const quote={...estimate,id:'launch_service_1_1234567890123456',genesisHash:SOLANA_GENESIS.devnet};
 delete quote.estimateOnly;
 const signed=launchServiceFeeInstructions({...args,quote});
 assert.deepEqual(simulated,signed);assert.equal(signed.length,1);
 assert.equal(signed[0].data.readBigUInt64LE(4),BigInt(estimate.amountLamports));
 const zero={...estimate,amountLamports:'0'};
 assert.deepEqual(custodyStandardEstimateInstructions({...args,estimate:zero}),[]);
});
