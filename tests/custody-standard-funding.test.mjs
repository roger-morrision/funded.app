import test from 'node:test';
import assert from 'node:assert/strict';
import {PublicKey,Keypair,SystemProgram,Transaction} from '@solana/web3.js';
import {buildManagedAutomation,fundingRecipients,requireFundingFlags} from '../server/custody-standard-funding.mjs';
import {projectCustodyManagedReward} from '../server/custody-managed-reward-projection.mjs';
import {custodyFundingPublicData} from '../server/custody-preparation-public-data.mjs';
import {decodeCustodyWire} from '../server/custody-native-costs.mjs';
import {devnetGenerationDigest as hash} from '../server/devnet-generation-policy.mjs';

const key=()=>String(Keypair.generate().publicKey);
test('automatic reward funding requires both activation flags and keeps missing referral levels unassigned',()=>{
 const env={FUNDED_V3_OPERATIONS_RECIPIENT:key(),FUNDED_V3_AUTO_DISBURSEMENT_ENABLED:'true',FUNDED_V3_COMMUNITY_FUNDING_ENABLED:'true'};
 requireFundingFlags(env,'community');
 assert.throws(()=>requireFundingFlags(env,'holder-reward'));
 assert.throws(()=>requireFundingFlags({...env,FUNDED_V3_AUTO_DISBURSEMENT_ENABLED:'false'},'community'));
 assert.throws(()=>requireFundingFlags(env,'referral'));
 const referral=key(),row={referralSnapshotHash:'c'.repeat(64),referralUpline:[referral]};
 assert.deepEqual(fundingRecipients(row,env),[env.FUNDED_V3_OPERATIONS_RECIPIENT,referral,String(PublicKey.default),String(PublicKey.default)]);
 assert.throws(()=>fundingRecipients(row,{}));
 assert.throws(()=>fundingRecipients({...row,referralUpline:[referral,referral]},env));
 assert.throws(()=>fundingRecipients({...row,referralUpline:[referral,null]},env));
});
test('mint automation review rejects substituted recipients and a second instruction even with a matching message hash',()=>{
 const terms={creator:key(),recipients:[key(),key(),String(PublicKey.default),String(PublicKey.default)]};
 const descriptor={mint:key(),authority:key(),programId:key(),intentHash:'a'.repeat(64),standard:{recipientsHash:hash(terms.recipients)}};
 const built=buildManagedAutomation(descriptor,terms,key()),kind='v3-mint-automation';
 const review=tx=>{
  const unsignedTransactionBase64=tx.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64');
  return{schemaVersion:1,kind,phase:'automation',preparationId:'b'.repeat(64),intentId:built.intentId,intentHash:built.intentHash,
    messageHash:decodeCustodyWire(unsignedTransactionBase64).messageHash,unsignedTransactionBase64,walletSigners:[],financialAdmission:false};
 };
 const raw=review(built.transaction);assert.deepEqual(custodyFundingPublicData(raw,kind,{descriptor,terms}),raw);
 for(const change of [tx=>{tx.instructions[0].data[8]^=1;},tx=>{tx.instructions[0].data[40]^=1;},
   tx=>tx.add(SystemProgram.transfer({fromPubkey:tx.feePayer,toPubkey:Keypair.generate().publicKey,lamports:1}))]){
  const tx=Transaction.from(Buffer.from(raw.unsignedTransactionBase64,'base64'));change(tx);
  assert.throws(()=>custodyFundingPublicData(review(tx),kind,{descriptor,terms}));
 }
});

test('a funding label or copied event cannot publish a receipt or holder pool',async()=>{
  let touched=0;
  const store={read(){touched++;},update(){touched++;}},generation={assertStoreBindings(){touched++;}};
  for(const evidence of [undefined,{eventId:'custody-v3-funded:'+'a'.repeat(64),kind:'holder-reward',amount:'9',balanceDeltaVerified:true}]){
    await assert.rejects(projectCustodyManagedReward({store,generation,evidence}),/actual private managed funding evidence/i);
  }
  assert.equal(touched,0);
});

test('holder recovery compares every funding identity field and leaves assigned pools assigned',async()=>{
  const {holderProjectionMatches}=await import('../server/custody-keeper-candidates.mjs');
  const row={mint:key(),collectionSignature:'collection',signature:'funding',amount:'120',blockTime:1780027042,
    custodyEventId:'custody-event',custodyReservationId:'reservation'};
  const pool={id:'v3:collection',mint:row.mint,asset:'SOL',kind:'holder',fundedAt:row.blockTime,amount:row.amount,fundingSignature:'funding',
    balanceDeltaVerified:true,eventId:row.custodyEventId,custodyReservationId:row.custodyReservationId};
  for(const field of Object.keys(pool)){
    assert.equal(holderProjectionMatches({...pool,[field]:null},row),false,field);
  }
  assert.equal(holderProjectionMatches(null,row),false);
  assert.equal(holderProjectionMatches({...pool,status:'available'},row),true);
  assert.equal(holderProjectionMatches({...pool,status:'assigned',scheduleId:'prior'},row),true);
});
