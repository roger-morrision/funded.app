import test from 'node:test';
import assert from 'node:assert/strict';
import {CONFIGURED_DEVNET_PROGRAM} from '../configured-devnet-program.js';
import {custodyQuotePayers,requireCustodyPayerBudgets} from '../server/custody-budget-policy.mjs';
import {Keypair,Transaction,SystemProgram,ComputeBudgetProgram} from '@solana/web3.js';
import {custodyPreparationPublicData} from '../server/custody-preparation-public-data.mjs';
import {decodeCustodyWire} from '../server/custody-native-costs.mjs';
import {pumpKeeperPolicy,keeperCollectionCosts,buildCustodyPumpCollection} from '../server/custody-native-pump-collection-adapter.mjs';

const deployment={authority:'a',keeper:'k',programId:'p',programDataSha256:'3'.repeat(64)};
const generation={deployment,generationId:'generation',genesisHash:'genesis',appTradeFees:{referralVault:'f',treasury:'t'}};
const binding={generationIdentityDigest:'1'.repeat(64)};
const native=()=>keeperCollectionCosts({keeper:'k',fee:5000,rent:890880,policySha256:'b'.repeat(64)});
test('keeper collection pins one dedicated payer and rejects role aliases and a fee one lamport over budget',()=>{
  assert.equal(pumpKeeperPolicy(generation,binding).maximumFeeLamports,'5000');
  assert.throws(()=>pumpKeeperPolicy({...generation,deployment:{...deployment,programId:CONFIGURED_DEVNET_PROGRAM.programId,keeper:CONFIGURED_DEVNET_PROGRAM.upgradeAuthority}},binding));
  for(const keeper of ['a','t','f'])assert.throws(()=>pumpKeeperPolicy({...generation,deployment:{...deployment,keeper}},binding));
  for(const fee of [5001,0,-1,1.1])assert.throws(()=>keeperCollectionCosts({keeper:'k',fee,rent:890880,policySha256:'b'.repeat(64)}));
  const original=native();
  for(const change of [{priorityFeeLamports:'1'},{authorityRentLamports:'1'},{networkFeeLamports:'5001'},{feePayer:'a'},{maximumWalletDebitLamports:'1'}])
    assert.throws(()=>custodyQuotePayers({authority:'a',native:{...original,quote:{...original.quote,...change}}}));
});
test('keeper floor covers every unresolved original, including unknown holds, independently of authority',()=>{
  const liabilities=custodyQuotePayers({authority:'a',native:native()});
  assert.deepEqual(liabilities,[{payer:'k',maximumDebitLamports:'5000',floorLamports:'890880',floorComparison:'gte'}]);
  const held={authority:'a',family:'reward',phase:'collection',terminalSlot:null,payerLiabilities:liabilities};
  const admit=(lamports,metadata=[held])=>requireCustodyPayerBudgets({liabilities,balances:[{authority:'k',slot:55,lamports}],metadata,includeNew:true});
  admit('900880');
  assert.throws(()=>admit('900879'));
  for(const change of [{terminalSlot:56},{terminalSlot:undefined},{payerLiabilities:[]},{payerLiabilities:undefined}])
    assert.throws(()=>admit('900880',[{...held,...change}]));
  admit('895880',[{...held,terminalSlot:55}]);
});

test('public keeper review pins the protected position and rejects even rehashed extra transfers, priority, payer and account changes',async()=>{
  const key=()=>String(Keypair.generate().publicKey);
  const pins={generationId:'g',authority:key(),keeper:key(),programId:key(),programDataSha256:'3'.repeat(64),mint:key(),settledLamports:'0'};
  const built=await buildCustodyPumpCollection(pins,key());
  const review=tx=>{
    const unsignedTransactionBase64=tx.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64');
    return{schemaVersion:1,kind:'pump-curve-sol-collection',phase:'collection',preparationId:'a'.repeat(64),intentId:built.intentId,
      intentHash:built.intentHash,messageHash:decodeCustodyWire(unsignedTransactionBase64).messageHash,unsignedTransactionBase64,walletSigners:[],financialAdmission:false};
  };
  const result=review(built.transaction);
  assert.deepEqual(await custodyPreparationPublicData(result,pins),result);
  for(const change of [{settledLamports:'1'},{keeper:key()},{programId:key()},{authority:key()},{mint:key()}])
    await assert.rejects(async()=>custodyPreparationPublicData(result,{...pins,...change}));
  for(const alter of [
    tx=>tx.add(SystemProgram.transfer({fromPubkey:tx.feePayer,toPubkey:Keypair.generate().publicKey,lamports:1})),
    tx=>tx.add(ComputeBudgetProgram.setComputeUnitPrice({microLamports:1})),
    tx=>{tx.feePayer=Keypair.generate().publicKey;},
    tx=>{tx.instructions[0].keys[0].pubkey=Keypair.generate().publicKey;},
    tx=>{tx.instructions[0].keys[0].isSigner=true;},
  ]){
    const tx=Transaction.from(Buffer.from(result.unsignedTransactionBase64,'base64'));alter(tx);
    await assert.rejects(async()=>custodyPreparationPublicData(review(tx),pins));
  }
});
