import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,PublicKey,Transaction} from '@solana/web3.js';
import {directAllocation,requireDirectFlags,buildDirectMessage,directLedger,validateDirectWallet} from '../server/custody-standard-disbursement.mjs';
import {v3DisbursementId} from '../server/v3-disbursement-id.mjs';
import {decodeCustodyWire} from '../server/custody-native-costs.mjs';
const key=()=>String(Keypair.generate().publicKey);
const creator=Keypair.generate(),ref=Keypair.generate(),operations=key(),authority=key();
const launch={creatorWallet:String(creator.publicKey)},settlement={settlementSignature:'original',referralUpline:[String(ref.publicKey)]};
const plan={creatorDirected:{walletLamports:'100'},protocol:{operationsLamports:'125',referralLamports:['12','11','10']}};
const recipients=[operations,String(ref.publicKey),String(PublicKey.default),String(PublicKey.default)];
const allocation=kind=>directAllocation({launch,settlement,plan,recipients,kind,authority});
test('fixed direct SOL allocations cannot substitute a beneficiary or convert missing referral levels',()=>{
 for(const [kind,category,beneficiary,recipient,amount] of [['operations',1,3,operations,'125'],['creator-wallet',0,0,launch.creatorWallet,'100'],['referral-1',2,4,String(ref.publicKey),'12']]){
  const a=allocation(kind);assert.deepEqual([a.category,a.beneficiary,a.recipient,a.amount],[category,beneficiary,recipient,amount]);
  assert.equal(a.withdrawalId,v3DisbursementId(kind,settlement.settlementSignature).toString('hex'));
 }
 assert.equal(directLedger('referral-1','original').id,'original:1');
 for(const unknown of ['referral-2','referral-3','referral-0','referral','agency','creator-reward','holder-reward'])assert.throws(()=>allocation(unknown));
 assert.throws(()=>directAllocation({launch,settlement,plan,recipients:[operations,key()],kind:'referral-1',authority}));
 assert.throws(()=>directAllocation({launch,settlement,plan,recipients:[launch.creatorWallet],kind:'operations',authority}));
});
test('direct operations and owner claims keep separate activation gates and payer signatures',()=>{
 const env={FUNDED_V3_AUTO_DISBURSEMENT_ENABLED:'true',FUNDED_V3_OPERATIONS_PAYOUT_ENABLED:'true'};
 requireDirectFlags(env,'operations');
 assert.throws(()=>requireDirectFlags({...env,FUNDED_V3_AUTO_DISBURSEMENT_ENABLED:'false'},'operations'));
 for(const name of ['creator-wallet','referral-1'])assert.throws(()=>requireDirectFlags(env,name));
 const terms={creator:launch.creatorWallet,split:{agencyPercent:5}},blockhash=key();
 for(const [kind,wallet] of [['operations',null],['creator-wallet',creator],['referral-1',ref]]){
  const d={allocation:allocation(kind),mint:key(),authority,programId:key()};
  const {transaction}=buildDirectMessage(d,terms,blockhash);
  assert.equal(transaction.instructions.length,kind==='creator-wallet'?1:2);
  const wire=()=>decodeCustodyWire(transaction.serialize({requireAllSignatures:false}).toString('base64'));
  assert.deepEqual(wire().requiredSigners,wallet?[String(wallet.publicKey),authority]:[authority]);
  if(!wallet)continue;
  const unsigned=wire();
  assert.throws(()=>validateDirectWallet(unsigned,unsigned,String(wallet.publicKey)));
  transaction.partialSign(wallet);
  validateDirectWallet(unsigned,wire(),String(wallet.publicKey));
  assert.throws(()=>validateDirectWallet(unsigned,wire(),key()));
  transaction.recentBlockhash=key();transaction.partialSign(wallet);
  assert.throws(()=>validateDirectWallet(unsigned,wire(),String(wallet.publicKey)));
 }
});

test('the browser keeps the exact custody claim and refuses changed, expired or late mutated wallet messages',async()=>{
 const {walletClaimSigner}=await import('../src/features/shared/wallet-claim.js');
 const d={allocation:allocation('creator-wallet'),mint:key(),authority,programId:key()};
 const {transaction}=buildDirectMessage(d,{creator:launch.creatorWallet,split:{agencyPercent:5}},key());
 const base64=transaction.serialize({requireAllSignatures:false}).toString('base64');
 const wire=decodeCustodyWire(base64),wallet=launch.creatorWallet;
 const data={cluster:'devnet',wallet,recipient:wallet,mint:d.mint,transaction:base64,custodyPreparationId:'a'.repeat(64),
  custodyMessageHash:wire.messageHash,lastValidBlockHeight:500,amountLamports:d.allocation.amount};
 let refresh=0,prompts=0,height=500,mutate=false;
 const app={EXPLORE_CLUSTER:'devnet',assertWalletSessionCurrent:()=>{},getSolana:async()=>({Transaction}),
  base64ToBytes:value=>Buffer.from(value,'base64'),bytesToBase64:value=>Buffer.from(value).toString('base64'),
  getTradePreviewConnection:async()=>({getLatestBlockhash:async()=>{refresh++;return{blockhash:key()};},
   isBlockhashValid:async blockhash=>({value:blockhash===transaction.recentBlockhash}),getBlockHeight:async()=>height})};
 const session={address:wallet,provider:{signTransaction:async tx=>{prompts++;if(mutate)tx.recentBlockhash=key();tx.partialSign(creator);return tx;}}};
 const sign=walletClaimSigner(app,session);
 const [result]=await sign([data]);
 validateDirectWallet(wire,decodeCustodyWire(result.walletSignedTransaction),wallet);
 assert.equal(refresh,0);assert.equal(prompts,1);
 for(const change of [{recipient:key()},{cluster:'mainnet-beta'},{custodyMessageHash:'c'.repeat(64)}])await assert.rejects(sign([{...data,...change}]));
 height=501;await assert.rejects(sign([data]));assert.equal(prompts,1);
 height=500;mutate=true;await assert.rejects(sign([data]));assert.equal(prompts,2);
});

test('a delayed Standard owner signature survives a wallet switch and is never prompted twice',async()=>{
 const {walletClaimSigner}=await import('../src/features/shared/wallet-claim.js');
 const d={allocation:allocation('creator-wallet'),mint:key(),authority,programId:key()};
 const {transaction}=buildDirectMessage(d,{creator:launch.creatorWallet,split:{agencyPercent:5}},key());
 const base64=transaction.serialize({requireAllSignatures:false}).toString('base64');
 const wire=decodeCustodyWire(base64),wallet=launch.creatorWallet;
 const data={source:'standard-v3-claim',cluster:'devnet',wallet,recipient:wallet,mint:d.mint,transaction:base64,custodyPreparationId:'f'.repeat(64),
  custodyMessageHash:wire.messageHash,lastValidBlockHeight:500,amountLamports:d.allocation.amount};
 let current=true,prompts=0;
 const saved=new Map();
 const app={EXPLORE_CLUSTER:'devnet',assertWalletSessionCurrent:()=>{if(!current)throw Error('wallet changed');},getSolana:async()=>({Transaction}),
  base64ToBytes:value=>Buffer.from(value,'base64'),bytesToBase64:value=>Buffer.from(value).toString('base64'),
  standardClaimApprovalStorage:{getItem:k=>saved.get(k)??null,setItem:(k,v)=>saved.set(k,v),removeItem:k=>saved.delete(k)},
  getTradePreviewConnection:async()=>({isBlockhashValid:async()=>({value:true}),getBlockHeight:async()=>499})};
 const session={address:wallet,provider:{signTransaction:async tx=>{prompts++;tx.partialSign(creator);current=false;return tx;}}};
 await assert.rejects(walletClaimSigner(app,session)([data]),/wallet changed/);
 assert.equal(saved.size,1);current=true;
 const [result]=await walletClaimSigner(app,session)([data]);assert.equal(prompts,1);
 validateDirectWallet(wire,decodeCustodyWire(result.walletSignedTransaction),wallet);
 const {walletPayingRequest}=await import('../src/features/shared/wallet-claim.js');
 const receipt={...data,status:'finalized',balanceDeltaVerified:true,signature:'wrong'};
 const verify=walletPayingRequest(app,session,async()=>({data:receipt}));
 await verify('/api/tokens/'+d.mint+'/v3-creator-wallet-claim-batch',{method:'POST',body:{}});
 assert.equal(saved.size,1);
 receipt.signature=decodeCustodyWire(result.walletSignedTransaction).signatures[0].signature;
 const [savedKey]=saved.keys();
 await verify('/api/tokens/'+d.mint+'/v3-creator-wallet-claim-batch',{method:'POST',body:{}});
 assert.equal(saved.size,0);
 saved.set(savedKey,base64);
 await assert.rejects(walletClaimSigner(app,session)([data]));assert.equal(prompts,1);
});

test('app review rejects substituted direct terms, hidden instructions and missing owner signer',async()=>{
 const {custodyFundingPublicData}=await import('../server/custody-preparation-public-data.mjs');
 const {directAdapter}=await import('../server/custody-standard-disbursement.mjs');
 const terms={creator:launch.creatorWallet,split:{agencyPercent:5}};
 for(const category of ['creator-wallet','operations','referral-1']){
  const descriptor={intentId:'fixed',intentHash:'a'.repeat(64),standard:{},allocation:allocation(category),authority,mint:key(),programId:key()};
  const {transaction,wallet}=buildDirectMessage(descriptor,terms,key()),review=data=>custodyFundingPublicData(data,directAdapter,{descriptor,terms});
  const input=tx=>{
   const unsignedTransactionBase64=tx.serialize({requireAllSignatures:false}).toString('base64');
   return{schemaVersion:1,kind:directAdapter,preparationId:'e'.repeat(64),intentId:descriptor.intentId,intentHash:descriptor.intentHash,
     phase:'disbursement',financialAdmission:false,walletSigners:wallet?[wallet]:[],messageHash:decodeCustodyWire(unsignedTransactionBase64).messageHash,
     unsignedTransactionBase64,...(wallet?{lastValidBlockHeight:123}:{})};
  };
  const valid=input(transaction);
  assert.deepEqual(review(valid),valid);
  assert.throws(()=>review({...valid,walletSigners:[key()]}));
  if(wallet)assert.throws(()=>review({...valid,walletSigners:[]}));
  const changed=Transaction.from(Buffer.from(valid.unsignedTransactionBase64,'base64'));
  changed.instructions.at(-1).data[41]^=1;
  assert.throws(()=>review(input(changed)));
  const extra=Transaction.from(Buffer.from(valid.unsignedTransactionBase64,'base64'));
  extra.add(extra.instructions.at(-1));
  assert.throws(()=>review(input(extra)));
 }
});
