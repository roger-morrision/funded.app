import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Keypair,SystemProgram,Transaction} from '@solana/web3.js';
import {submitPairedClaim} from '../server/paired-token-wallet-claims.mjs';
import {claimPairedXReward} from '../server/paired-token-x-claim.mjs';
import {createPairedTokenClaimRoutes} from '../server/routes/paired-token-claims.mjs';

const wallet=Keypair.fromSeed(new Uint8Array(32).fill(61)),keeper=Keypair.fromSeed(new Uint8Array(32).fill(62));
const mint=Keypair.fromSeed(new Uint8Array(32).fill(63)).publicKey,quote=Keypair.fromSeed(new Uint8Array(32).fill(64)).publicKey;
const program=SystemProgram.programId,hash=Keypair.fromSeed(new Uint8Array(32).fill(65)).publicKey.toBase58();
const unavailable=error=>error.status===503&&error.code==='PAIRED_CLAIM_ARCHIVE_UNAVAILABLE';
const memory=state=>({state,read:async()=>structuredClone(state),update:async fn=>fn(state)});
function approved(){
 const instructions=[SystemProgram.transfer({fromPubkey:keeper.publicKey,toPubkey:wallet.publicKey,lamports:1})];
 const transaction=new Transaction({feePayer:wallet.publicKey,recentBlockhash:hash}).add(...instructions);transaction.partialSign(wallet);
 return {transaction,built:{instructions,amount:1n,category:0,owner:wallet.publicKey,destination:quote,ledgerAddress:mint}};
}

test('paired wallet approval cannot sign or send without a durable original archive',async()=>{
 const {transaction,built}=approved();let signs=0,sends=0;
 const ledger=Buffer.alloc(233);createHash('sha256').update('account:MintTokenLedgerV3').digest().copy(ledger,0,0,8);
 const connection={isBlockhashValid:async()=>({value:true}),getBlockHeight:async()=>1,
  getTokenAccountBalance:async()=>({value:{amount:'0'}}),getAccountInfo:async()=>({data:ledger}),
  sendRawTransaction:async()=>{sends++;return 'synthetic';},getSignatureStatuses:async()=>({value:[{confirmationStatus:'finalized'}]})};
 await assert.rejects(submitPairedClaim({connection,keeper,built,wallet:wallet.publicKey,
  signedTransaction:transaction.serialize({requireAllSignatures:false}).toString('base64'),
  sign:async tx=>{signs++;tx.partialSign(keeper);}}),unavailable);
 assert.equal(signs,0);assert.equal(sends,0);
});

for(const status of ['new','signed','funded'])test('paired X '+status+' execution refuses without fabricating original or funding proof',async()=>{
 const {transaction,built}=approved(),state={v3PairedXClaims:status==='new'?{}:{original:{signature:'original',mint:String(mint),wallet:String(wallet.publicKey),amount:'1',status,lastValidBlockHeight:2}}};
 const store=memory(state),before=structuredClone(state);let signs=0,sends=0,payments=0;
 await assert.rejects(claimPairedXReward({connection:{sendRawTransaction:async()=>{sends++;},getSignatureStatuses:async()=>({value:[{confirmationStatus:'finalized'}]})},
  keeper,mint:String(mint),quoteMint:String(quote),wallet:String(wallet.publicKey),xUserId:'42',transaction,built,lastValidBlockHeight:2,store,
  scheduler:{recordDirectFunded:async()=>{payments++;return {id:'synthetic'};},execute:async()=>{payments++;}},
  rewardStore:{read:async()=>({schedules:{}})},sign:async tx=>{signs++;tx.partialSign(keeper);},maxPolls:1}),unavailable);
 assert.deepEqual(state,before);assert.equal(signs,0);assert.equal(sends,0);assert.equal(payments,0);
});

for(const kind of ['creator','referral','x'])test('actual paired '+kind+' route reports unavailable before loading signer or preparing automation',async()=>{
 let signerLoads=0,automations=0,rpcCalls=0,response;
 const handler=createPairedTokenClaimRoutes({store:memory({launches:{[mint]:{mint:String(mint),creatorWallet:String(wallet.publicKey),xUserId:'42',cluster:'devnet',onchainVerified:true,pumpFeeRoute:{scope:'per-mint-v3',programId:String(program)}}}}),
  rewardStore:{},referralSession:async()=>({wallet:String(wallet.publicKey),expiresAt:Date.now()+60000}),xSession:async()=>({user:{id:'42'}}),
  solanaCluster:'devnet',solanaRpcUrl:'http://offline.invalid',env:{FUNDED_V3_PAIRED_TOKEN_WORKER_ENABLED:'true',FUNDED_V3_CREATOR_WALLET_PAYOUT_ENABLED:'true',
   FUNDED_V3_PAIRED_PROTOCOL_PAYOUT_ENABLED:'true',FUNDED_V3_CREATOR_REWARD_FUNDING_ENABLED:'true',FUNDED_V3_FEE_ROUTER_PROGRAM_ID:String(program)},
  v3AuthorityKeypair:()=>{signerLoads++;return keeper;},connectionFactory:()=>{rpcCalls++;return {};},originAllowed:()=>true,
  quoteOf:async()=>String(quote),readCoin:async()=>({recipients:null}),ensureAutomation:async()=>{automations++;throw Error('Unarchived automation boundary');},
  respond:(_res,status,body)=>{response={status,body};}});
 await handler({method:'POST',headers:{}},{},new URL('http://app/api/tokens/'+mint+'/paired-claim/'+kind));
 assert.equal(response.status,503);assert.equal(response.body.code,'PAIRED_CLAIM_ARCHIVE_UNAVAILABLE');
 assert.equal(signerLoads,0);assert.equal(automations,0);assert.equal(rpcCalls,0);
});

