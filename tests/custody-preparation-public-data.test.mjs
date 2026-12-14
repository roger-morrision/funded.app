import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,SystemProgram} from '@solana/web3.js';
import {buildCustodyRewardTransaction,deriveCustodyRewardIntent} from '../server/custody-native-reward-builders.mjs';
import {decodeCustodyWire} from '../server/custody-native-costs.mjs';
import {custodyPreparationPublicData} from '../server/custody-preparation-public-data.mjs';
const pair=n=>Keypair.fromSeed(new Uint8Array(32).fill(n));
function fixture(){
 const authority=pair(71),pins={generationId:'public-data-tests',authority:String(authority.publicKey),programId:String(pair(72).publicKey),programDataSha256:'a'.repeat(64),mint:String(pair(73).publicKey)};
 const input={cluster:'devnet',programId:pins.programId,programDataSha256:pins.programDataSha256,mint:pins.mint,blockhash:String(pair(74).publicKey),lastValidBlockHeight:200},tx=buildCustodyRewardTransaction({kind:'reward-vault-v1',input,authority:pins.authority});
 const intent=deriveCustodyRewardIntent({request:{generationId:pins.generationId,authority:pins.authority,adapter:{kind:'reward-vault-v1',input}}}),wire=tx.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64');
 const data={schemaVersion:1,preparationId:'b'.repeat(64),kind:'reward-vault',intentId:intent.intentId,intentHash:intent.intentHash,phase:intent.phase,messageHash:decodeCustodyWire(wire).messageHash,unsignedTransactionBase64:wire,walletSigners:[],financialAdmission:false};return{authority,pins,tx,data};
}
test('public preparation accepts only the exact unsigned canonical message and returns no admission',()=>{
 const {data,pins}=fixture(),result=custodyPreparationPublicData(data,pins);assert.deepEqual(result,data);assert.equal(result.financialAdmission,false);assert.notEqual(result,data);
});
test('public preparation rejects signed wires extra transfers and changed payer or program even with a new message hash',()=>{
 for(const change of ['signed','transfer','payer','program']){
  const {authority,pins,tx,data}=fixture();
  if(change==='signed')tx.partialSign(authority);
  if(change==='transfer')tx.add(SystemProgram.transfer({fromPubkey:authority.publicKey,toPubkey:pair(75).publicKey,lamports:1}));
  if(change==='payer')tx.feePayer=pair(75).publicKey;
  if(change==='program')tx.instructions[0].programId=pair(75).publicKey;
  const wire=tx.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64');
  assert.throws(()=>custodyPreparationPublicData({...data,unsignedTransactionBase64:wire,messageHash:decodeCustodyWire(wire).messageHash},pins));
 }
});
test('public preparation recovery data cannot carry an unsigned wire grant or invoke input getters',()=>{
 const {data,pins}=fixture(),{unsignedTransactionBase64,...facts}=data,recovery={...facts,status:'recovery-only',originalOnly:true};
 assert.deepEqual(custodyPreparationPublicData(recovery,pins),recovery);assert.throws(()=>custodyPreparationPublicData({...recovery,unsignedTransactionBase64},pins));assert.throws(()=>custodyPreparationPublicData({...data,financialAdmission:true},pins));
 assert.throws(()=>custodyPreparationPublicData(recovery,{...pins,mint:String(pair(75).publicKey)}));assert.throws(()=>custodyPreparationPublicData({...recovery,intentHash:'c'.repeat(64),intentId:'reward:vault:'+'c'.repeat(64)},pins));
 let reads=0;const getter={...data};Object.defineProperty(getter,'unsignedTransactionBase64',{enumerable:true,get(){reads++;throw Error('read');}});assert.throws(()=>custodyPreparationPublicData(getter,pins));assert.equal(reads,0);
});
