import test from 'node:test';
import assert from 'node:assert/strict';
import bs58 from 'bs58';
import {Keypair,Transaction} from '@solana/web3.js';
import {buildCustodyV3Settlement,prepareCustodyV3SettlementRequest,verifyCustodyV3SettlementQuote,
  verifyCustodyV3SettlementTerminal,settlementCustodyCosts} from '../server/custody-native-v3-settlement-adapter.mjs';
import {custodyPreparationPublicData} from '../server/custody-preparation-public-data.mjs';
import {decodeCustodyWire} from '../server/custody-native-costs.mjs';

const key=()=>String(Keypair.generate().publicKey);
const pins={generationId:'unit-devnet',programId:key(),programDataSha256:'b'.repeat(64),authority:key(),mint:key(),
  creator:key(),collectionSignature:bs58.encode(Buffer.alloc(64,1)),collectedLamports:'100000007'};

test('SOL settlement public review derives the exact fixed authority message and collection claim',()=>{
  const hash=key(),built=buildCustodyV3Settlement(pins,hash);
  const unsignedTransactionBase64=built.transaction.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64');
  const wire=decodeCustodyWire(unsignedTransactionBase64);
  assert.deepEqual(wire.requiredSigners,[pins.authority]);
  const result={schemaVersion:1,kind:'v3-settlement-sol',phase:'settlement',preparationId:'a'.repeat(64),
    intentId:built.intentId,intentHash:built.intentHash,messageHash:wire.messageHash,unsignedTransactionBase64,walletSigners:[],financialAdmission:false};
  assert.deepEqual(custodyPreparationPublicData(result,pins),result);
  for(const change of [{collectedLamports:'100000008'},{collectionSignature:bs58.encode(Buffer.alloc(64,2))},{mint:key()},{creator:key()},{authority:key()},{programId:key()}])
    assert.throws(()=>custodyPreparationPublicData(result,{...pins,...change}));
  const tx=Transaction.from(wire.raw);tx.instructions[0].keys.at(-1).pubkey=Keypair.generate().publicKey;
  const altered=tx.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64');
  assert.throws(()=>custodyPreparationPublicData({...result,unsignedTransactionBase64:altered,messageHash:decodeCustodyWire(altered).messageHash},pins));
});

test('SOL settlement reserves claim rent and each nonzero category system rent deficit without charging principal',()=>{
  const built=buildCustodyV3Settlement(pins,key());
  const costs=settlementCustodyCosts({built,fee:5000,claimRent:2000000,vaultRent:890880,
    categoryLamports:['9','0','2','0','8','1','0'],vaultBalances:[0,0,890879,0,890880,999999,0]});
  assert.equal(costs.authorityRentLamports,'2890881');
  assert.equal(costs.maximumAuthorityDebitLamports,'2895881');
  assert.equal(costs.maximumWalletDebitLamports,'0');
  assert.deepEqual(costs.rentItems.map(r=>r.address),[String(built.claim),String(built.vaults[0]),String(built.vaults[2])]);
});

test('Standard agency SOL claim binds eight fixed vaults, the revision and its larger receipt rent',()=>{
  const agencyPins={...pins,agencyRevision:'42'},blockhash=key();
  const built=buildCustodyV3Settlement(agencyPins,blockhash);
  assert.equal(built.vaults.length,8);
  assert.notEqual(built.intentHash,buildCustodyV3Settlement(pins,blockhash).intentHash);
  const costs=settlementCustodyCosts({built,fee:5000,claimRent:1948800,vaultRent:890880,
    categoryLamports:['0','0','0','0','0','0','0','7'],vaultBalances:Array(8).fill(0)});
  assert.equal(costs.rentItems[0].space,152);
  assert.equal(costs.rentItems[1].address,String(built.vaults[7]));
  const encoded=built.transaction.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64');
  const result={schemaVersion:1,kind:'v3-settlement-sol',phase:'settlement',preparationId:'b'.repeat(64),intentId:built.intentId,
    intentHash:built.intentHash,messageHash:decodeCustodyWire(encoded).messageHash,unsignedTransactionBase64:encoded,walletSigners:[],financialAdmission:false};
  assert.deepEqual(custodyPreparationPublicData(result,agencyPins),result);
  assert.throws(()=>custodyPreparationPublicData(result,{...agencyPins,agencyRevision:'43'}));
  assert.throws(()=>custodyPreparationPublicData(result,pins));
});

test('SOL settlement refuses copied owners and supplied allocation or signer data without reading caller state',async()=>{
  let reads=0;const store={read(){reads++;}},generation={},options={store,generation,collectionSignature:pins.collectionSignature,blockhash:key(),lastValidBlockHeight:100};
  await assert.rejects(prepareCustodyV3SettlementRequest(options));
  await assert.rejects(prepareCustodyV3SettlementRequest({...options,allocationPlan:{}}));
  assert.equal(await verifyCustodyV3SettlementQuote({context:{store,generation},request:{},wire:{}}),null);
  assert.equal(await verifyCustodyV3SettlementTerminal({context:{},descriptor:{financialAdmission:true}}),null);
  assert.equal(reads,0);
});
