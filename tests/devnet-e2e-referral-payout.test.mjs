import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, SystemProgram, Transaction } from '@solana/web3.js';
import bs58 from 'bs58';
import { recipientClaim, verifyRecipientTransfer } from '../scripts/devnet-e2e/recipient-claim.mjs';
import { assertReferralAccounting, referralCollectionSignature, collectAndSettleReferral } from '../scripts/devnet-e2e/flows/referral-lifecycle.mjs';
import { getRetry } from '../scripts/devnet-e2e/flows/feature-support.mjs';

function fixture(changed = false) {
  const wallet = Keypair.generate(), authority = Keypair.generate();
  const identity = { mint: 'mint', collectionSignature: 'collection', recipient: wallet.publicKey.toBase58(), level: 1 };
  const transaction = new Transaction({feePayer:wallet.publicKey,recentBlockhash:Keypair.generate().publicKey.toBase58()})
    .add(SystemProgram.transfer({fromPubkey:authority.publicKey,toPubkey:wallet.publicKey,lamports:50}));
  const prepared = {...identity,status:'awaiting-wallet-signature',amountLamports:'50',transaction:transaction.serialize({requireAllSignatures:false}).toString('base64')};
  transaction.partialSign(wallet);
  const signature=bs58.encode(transaction.signature);
  let calls = 0, signed = 0;
  const ctx = {env:{FUNDED_E2E_POLL_TIMEOUT_MS:'10',FUNDED_E2E_POLL_INTERVAL_MS:'1'},now:()=>0,sleep:async()=>{},
    api:{post:async(_path,body)=>{calls++;if(body.walletSignedTransaction)signed++;
      return {status:calls===1||calls===2?202:200,data:calls===1?prepared:{...identity,status:calls===2?'verification-pending':'finalized',signature:changed&&calls===3?'other':signature,amount:'50',balanceDeltaVerified:true}};}}};
  return {wallet,identity,ctx,signature,counts:()=>({calls,signed})};
}
test('wallet claim signs once, recovers pending signature and verifies exact replay',async()=>{
  const f=fixture();const result=await recipientClaim(f.ctx,{path:'/claim',wallet:f.wallet,cookie:'session',identity:f.identity,amount:'50'});
  assert.equal(result.signature,f.signature);assert.deepEqual(f.counts(),{calls:4,signed:1});
});
test('claim refuses a changed recovery signature',async()=>{
  const f=fixture(true);await assert.rejects(recipientClaim(f.ctx,{path:'/claim',wallet:f.wallet,cookie:'session',identity:f.identity,amount:'50'}),/signature/i);
});
test('claim rejects a first payment receipt that differs from the wallet-approved transaction',async()=>{
  const f=fixture(),original=f.ctx.api.post;
  f.ctx.api.post=async(...args)=>{const response=await original(...args);if(response.data.status!=='awaiting-wallet-signature')response.data.signature='unapproved-payment';return response;};
  await assert.rejects(recipientClaim(f.ctx,{path:'/claim',wallet:f.wallet,cookie:'session',identity:f.identity,amount:'50'}),/signature/i);
});
test('creator claim pins the first prepared amount when the public collection omits allocation details',async()=>{
  const f=fixture();const proof=await recipientClaim(f.ctx,{path:'/claim',wallet:f.wallet,cookie:'session',identity:f.identity});
  assert.equal(proof.amount,'50');
});
test('claim refuses a prepared amount or identity mismatch before signing',async()=>{
  const f=fixture();await assert.rejects(recipientClaim(f.ctx,{path:'/claim',wallet:f.wallet,cookie:'session',identity:{...f.identity,recipient:'wrong'},amount:'50'}),/identity/i);
  assert.equal(f.counts().signed,0);
});
test('claim refuses a changed prepared amount before signing',async()=>{
  const f=fixture();await assert.rejects(recipientClaim(f.ctx,{path:'/claim',wallet:f.wallet,cookie:'session',identity:f.identity,amount:'51'}),/amount/i);
  assert.equal(f.counts().signed,0);
});
test('claim stops on authorization failure without wallet approval',async()=>{
  for(const status of [401,403]){
    const f=fixture();f.ctx.api.post=async()=>({status,data:{error:'Denied'}});
    await assert.rejects(recipientClaim(f.ctx,{path:'/claim',wallet:f.wallet,cookie:'session',identity:f.identity}),new RegExp(`HTTP ${status}`));
    assert.equal(f.counts().signed,0);
  }
});
test('claim survives exhausted gateway bursts without signing a replacement or changing its submitted body',async()=>{
  const f=fixture(),original=f.ctx.api.post,bodies=[];
  let elapsed=0,submitted=0,recovered=0;
  f.ctx.env.FUNDED_E2E_POLL_TIMEOUT_MS='100000';f.ctx.now=()=>elapsed;f.ctx.sleep=async ms=>{elapsed+=ms;};
  f.ctx.api.post=async(path,body)=>{
    if(body.walletSignedTransaction){bodies.push(body.walletSignedTransaction);submitted++;
      if(submitted<=5)return{status:503,data:'<html>Restarting</html>'};
      return{status:202,data:{...f.identity,amount:'50',status:'verification-pending',signature:f.signature}};
    }
    if(submitted){recovered++;if(recovered<=2)return{status:502,data:'<html>Bad gateway</html>'};}
    return original(path,body);
  };
  const proof=await recipientClaim(f.ctx,{path:'/claim',wallet:f.wallet,cookie:'session',identity:f.identity,amount:'50'});
  assert.equal(proof.signature,f.signature);assert.equal(new Set(bodies).size,1);assert.equal(submitted,6);
});
test('exhausted transient claim requests schedule exact pending identity at the overall deadline',async()=>{
  const f=fixture(),original=f.ctx.api.post;let elapsed=0,submitted=false;
  f.ctx.now=()=>elapsed;f.ctx.sleep=async ms=>{elapsed+=ms;};
  f.ctx.api.post=async(path,body)=>{
    if(body.walletSignedTransaction){submitted=true;return{status:202,data:{...f.identity,amount:'50',status:'verification-pending',signature:f.signature}};}
    return submitted?{status:503,data:{error:'Unavailable'}}:original(path,body);
  };
  await assert.rejects(recipientClaim(f.ctx,{path:'/claim',wallet:f.wallet,cookie:'session',identity:f.identity,amount:'50'}),
    error=>error.constructor.name==='FlowScheduledError'&&error.info?.signature===f.signature&&error.info?.status===503);
});
test('a lost signed submission retains the already approved transaction signature on deadline',async()=>{
  const f=fixture(),original=f.ctx.api.post;let elapsed=0;
  f.ctx.now=()=>elapsed;f.ctx.sleep=async ms=>{elapsed+=ms;};
  f.ctx.api.post=async(path,body)=>body.walletSignedTransaction?{status:503,data:{error:'Unavailable'}}:original(path,body);
  await assert.rejects(recipientClaim(f.ctx,{path:'/claim',wallet:f.wallet,cookie:'session',identity:f.identity,amount:'50'}),
    error=>error.constructor.name==='FlowScheduledError'&&typeof error.info?.signature==='string'&&error.info.signature.length>60&&error.info.status===503);
});
test('pending verification is bounded and retains the saved payment signature',async()=>{
  const f=fixture();let now=0;f.ctx.now=()=>now;f.ctx.sleep=async()=>{now+=10;};
  const original=f.ctx.api.post;let calls=0;
  f.ctx.api.post=async(path,body)=>{calls++;return original(path,calls>2?{walletSignedTransaction:'already-approved'}:body);};
  // Hold every recovery response at the same durable pending payment.
  const first=f.ctx.api.post;
  f.ctx.api.post=async(path,body)=>calls<2?first(path,body):({status:202,data:{...f.identity,status:'verification-pending',amount:'50',signature:f.signature}});
  await assert.rejects(recipientClaim(f.ctx,{path:'/claim',wallet:f.wallet,cookie:'session',identity:f.identity,amount:'50'}),error=>error.info?.signature===f.signature);
  assert.equal(f.counts().signed,1);
});
test('recipient proof counts network fee once and requires exact vault debit',async()=>{
  const proof={signature:'sig',recipient:'recipient',vault:'vault',amount:'50',feePayer:'recipient',feeLamports:10,balanceDeltaVerified:true};
  const ctx={chain:{connection:{getTransaction:async()=>({meta:{err:null,fee:10}}),getSignatureStatus:async()=>({value:{confirmationStatus:'finalized',err:null}})},accountDelta:async(_sig,address)=>address==='vault'?-50n:40n}};
  await verifyRecipientTransfer(ctx,proof);
  ctx.chain.accountDelta=async()=>0n;await assert.rejects(verifyRecipientTransfer(ctx,proof),/delta|debit/i);
});
test('referral accounting requires the exact paid collection and qualified creator at each level',()=>{
  const expected={mint:'mint',collectionSignature:'collection',level:3,amount:'50',signature:'signature',creator:'creator'};
  const claims={claims:[{mint:'mint',collectionSignature:'collection',level:3,amountLamports:'50',status:'paid',payoutSignature:'signature'}]};
  const dashboard={referrals:[{wallet:'creator',level:3,qualified:true,bonusPaidLamports:'50',bonusClaimableLamports:'0'}]};
  assertReferralAccounting({claims,dashboard,...expected});
  assert.throws(()=>assertReferralAccounting({claims,dashboard:{referrals:[]},...expected}),/dashboard/i);
  assert.throws(()=>assertReferralAccounting({claims:{claims:[{...claims.claims[0],amountLamports:'51'}]},dashboard,...expected}),/claim/i);
});
test('collection binds an existing or pending signature without collecting twice',()=>{
  assert.equal(referralCollectionSignature({status:200,data:{status:'verification-pending',signature:'signed'}}),'signed');
  assert.equal(referralCollectionSignature({status:409,data:{status:'awaiting-automatic-settlement',collectionSignature:'existing'}}),'existing');
  assert.equal(referralCollectionSignature({status:200,data:{status:'collected',signature:'finalized',onchainVerified:true,collectedLamports:50}}),'finalized');
  assert.throws(()=>referralCollectionSignature({status:200,data:{status:'nothing-to-collect'}}),/collection/i);
  assert.throws(()=>referralCollectionSignature({status:409,data:{error:'Unknown lock'}}),/collection/i);
});
test('read retry tolerates gateway HTML and preserves private request options',async()=>{
  let reads=0;const sleeps=[],options={cookie:'private-session'};
  const ctx={sleep:async ms=>sleeps.push(ms),api:{get:async(path,actual)=>{
    assert.equal(path,'/private');assert.equal(actual,options);reads++;
    return reads<3?{status:502,data:'<html>Bad gateway</html>'}:{status:200,data:{wallet:'wallet'}};
  }}};
  assert.equal((await getRetry(ctx,'/private',options)).status,200);
  assert.equal(reads,3);assert.deepEqual(sleeps,[1500,3000]);
});
test('read retry preserves expected authorization refusals without retrying',async()=>{
  let reads=0;const response={status:401,data:{error:'Sign in'}};
  assert.equal(await getRetry({api:{get:async()=>{reads++;return response;}}},'/private'),response);
  assert.equal(reads,1);
});
const collectionChain={connection:{getSignatureStatus:async()=>({value:{confirmationStatus:'finalized',err:null}}),getTransaction:async()=>({meta:{err:null},slot:10})}};
test('collection and settlement bind the same mint/source and reconcile only the existing pending receipt',async()=>{
  const posts=[];
  const ctx={env:{FUNDED_E2E_POLL_TIMEOUT_MS:'100',FUNDED_E2E_POLL_INTERVAL_MS:'1'},now:()=>0,sleep:async()=>{},chain:collectionChain,api:{
    get:async()=>({status:200,data:{collections:[]}}),
    post:async(path,body,options)=>{
      posts.push({path,body,auth:options.auth});
      return path.endsWith('/collect')?{status:200,data:{status:'verification-pending',signature:'collection'}}
        :path.endsWith('/reconcile-v3-collection')?{status:200,data:{mint:'fixture-mint',signature:'collection',status:'collected',onchainVerified:true,collectedLamports:100}}
        :{status:409,data:{error:'A prior payout transaction is on chain; wait for finalized claim evidence.'}};
    },
  }};
  const result=await collectAndSettleReferral(ctx,'fixture-mint');
  assert.equal(result.collectionSignature,'collection');assert.equal(result.pending,true);
  assert.deepEqual(posts,[{path:'/api/keeper/collect',body:{mint:'fixture-mint'},auth:true},
    {path:'/api/keeper/reconcile-v3-collection',body:{mint:'fixture-mint',signature:'collection'},auth:true},
    {path:'/api/keeper/settle-v3',body:{mint:'fixture-mint',collectionSignature:'collection'},auth:true}]);
});
test('settlement rejects refusal, changed identity and unexplained conflict instead of accepting a payout plan',async()=>{
  for(const response of [{status:401,data:{}},{status:403,data:{}},{status:400,data:{}},{status:404,data:{}},
    {status:409,data:{error:'Stored settlement belongs to another network, program or source.'}},
    {status:200,data:{status:'finalized',mint:'wrong',collectionSignature:'collection',settlementSignature:'settlement'}}]){
    const ctx={env:{},chain:collectionChain,api:{get:async()=>({status:200,data:{collections:[{signature:'collection'}]}}),
      post:async path=>path.endsWith('/collect')?{status:200,data:{status:'collected',signature:'collection',onchainVerified:true,collectedLamports:100}}:response}};
    await assert.rejects(collectAndSettleReferral(ctx,'fixture-mint'),/settlement/i);
  }
});
test('verified collection settles even when public fee activity lists no unsettled collections',async()=>{
  const posts=[];let gets=0;
  const ctx={env:{FUNDED_E2E_POLL_TIMEOUT_MS:'0'},chain:collectionChain,api:{
    get:async()=>{gets++;return{status:200,data:{collections:[]}};},
    post:async(path,body)=>{posts.push(path);return path.endsWith('/collect')
      ?{status:200,data:{status:'collected',signature:'collection',onchainVerified:true,collectedLamports:100}}
      :{status:200,data:{status:'finalized',mint:body.mint,collectionSignature:body.collectionSignature,settlementSignature:'settlement'}};},
  }};
  const result=await collectAndSettleReferral(ctx,'fixture-mint');
  assert.equal(result.pending,false);assert.equal(gets,0);
  assert.deepEqual(posts,['/api/keeper/collect','/api/keeper/settle-v3']);
});
