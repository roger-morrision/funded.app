import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {custodyPromotionBuildFixture} from './helpers/custody-promotion-build-fixture.mjs';
import {buildCustodyPromotionLaunchTransaction} from '../server/custody-launch-promotion-build.mjs';
import {canonicalLaunchPolicy,launchPolicyStatement} from '../launch-policy-auth.js';
import {pairedClaimDigest} from '../server/paired-claim-intent.mjs';
const api=await import('../server/custody-launch-promotion-consent-public.mjs').catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return{};throw error;});
const hash=v=>Buffer.isBuffer(v)?createHash('sha256').update(v).digest('hex'):pairedClaimDigest(v);
async function fixture(t){
 const f=custodyPromotionBuildFixture(t),built=await buildCustodyPromotionLaunchTransaction(f.options),wire=built.transaction;wire.sign([f.payer,f.mint]);
 const signature=bs58.encode(wire.signatures[0]),record={...built.registration,signature,pumpFeeRoute:{...built.registration.pumpFeeRoute,transaction:signature}};
 record.policyStatement=launchPolicyStatement(record);record.policySignature=bs58.encode(nacl.sign.detached(new TextEncoder().encode(record.policyStatement),f.payer.secretKey));
 const binding={generationId:f.pins.generationId,generationIdentityDigest:f.pins.generationIdentityDigest,genesisHash:f.pins.genesisHash,programId:f.pins.programId,programDataSha256:f.pins.programDataSha256,authority:f.pins.authority};
 const createdAt='2026-12-15T00:00:00.000Z',walletPreparationId='e'.repeat(64),consent={version:1,kind:'promotion-v3-launch-consent',binding,walletPreparationId,mint:record.mint,creator:record.creatorWallet,
  messageHash:hash(Buffer.from(wire.message.serialize())),wireHash:hash(Buffer.from(wire.serialize())),reviewHash:'f'.repeat(64),launchPolicyHash:hash(canonicalLaunchPolicy(record)),
  policyStatement:record.policyStatement,policySignature:record.policySignature,signature,reviewExpiresAt:Date.parse(createdAt)+1000,reviewFacts:{},
  preparationId:hash({kind:'promotion-v3-launch-consent',walletPreparationId}),createdAt};
 const transaction={slot:1001,blockTime:Math.floor(Date.parse(createdAt)/1000)+1,meta:{err:null},transaction:{message:wire.message,signatures:wire.signatures.map(s=>bs58.encode(s))}};
 // Actual SDK packet and cryptography; this synthetic record/metadata provides
 // neither owned SQL provenance nor finalized native acceptance.
 return{...f,binding,consent,record,transaction};
}
function format(f){assert.equal(typeof api.formatPromotionPolicyConsent,'function');return api.formatPromotionPolicyConsent({consent:f.consent,record:f.record,transaction:f.transaction,binding:f.binding});}
function verify(f,p){assert.equal(typeof api.verifyPromotionPolicyConsent,'function');return api.verifyPromotionPolicyConsent({policyConsent:p,record:f.record,transaction:f.transaction,binding:f.binding});}

test('public promotion consent projects exact original SDK message wire policy and historical consent references as data only',async t=>{
 const f=await fixture(t),p=format(f);assert.equal(p.consentId,f.consent.preparationId);assert.equal(p.messageHash,f.consent.messageHash);assert.equal(p.wireHash,f.consent.wireHash);
 assert.equal(p.launchPolicyHash,hash(canonicalLaunchPolicy(f.record)));assert.deepEqual(verify(f,p),p);assert.notEqual(verify(f,p),p);assert(Object.isFrozen(p)&&Object.isFrozen(p.binding));
 assert.deepEqual(Object.keys(p).sort(),['version','kind','binding','walletPreparationId','consentId','reviewHash','launchPolicyHash','messageHash','wireHash','signature','policyStatement','policySignature','createdAt','reviewExpiresAt'].sort());
 assert.equal(p.kind,'paid-promotion-launch-policy-consent');assert(!Object.hasOwn(p,'financialAdmission'));assert(!Object.hasOwn(p,'reviewFacts'));
});

test('public promotion consent reinspection uses historical commit bounds without current clock or repricing',async t=>{
 const f=await fixture(t),p=format(f);t.mock.method(Date,'now',()=>{throw Error('NO CURRENT CLOCK');});assert.deepEqual(verify(f,p),p);
 for(const changed of [{createdAt:new Date(p.reviewExpiresAt).toISOString()},{createdAt:'2026-12-15T00:00:00+00:00'},{reviewExpiresAt:Infinity}])assert.throws(()=>verify(f,{...p,...changed}));
});

test('public promotion consent refuses altered native wire signatures policy and original hashes',async t=>{
 const f=await fixture(t),p=format(f);
 for(const name of ['messageHash','wireHash','launchPolicyHash','consentId'])assert.throws(()=>verify(f,{...p,[name]:'1'.repeat(64)}));
 assert.throws(()=>verify(f,{...p,policySignature:p.signature}));assert.throws(()=>verify(f,{...p,policyStatement:p.policyStatement+' '}));
 const prior=f.transaction.transaction.signatures[1];f.transaction.transaction.signatures[1]=p.signature;assert.throws(()=>verify(f,p));f.transaction.transaction.signatures[1]=prior;
 f.record.creatorLaunchBurn.amountTokens++;assert.throws(()=>verify(f,p));
});

test('public promotion consent checks captured binding separately from the existing creator statement',async t=>{
 const f=await fixture(t),p=format(f),statement=p.policyStatement;
 for(const [name,value]of [['generationId','another-generation'],['generationIdentityDigest','1'.repeat(64)],['genesisHash','another-chain'],['programDataSha256','2'.repeat(64)],['authority',String(f.payer.publicKey)]]){
  const binding={...f.binding,[name]:value};assert.throws(()=>api.verifyPromotionPolicyConsent({policyConsent:p,record:f.record,transaction:f.transaction,binding}));
 }
 assert.equal(p.policyStatement,statement);assert(!statement.includes(f.binding.generationIdentityDigest));assert(!statement.includes(f.binding.programDataSha256));
 // Supplying a matching binding remains ordinary data. Only the caller's actual
 // owned native context and sealed source may establish its provenance.
});

test('public promotion consent refuses substituted wallet slot and mutated formatter identity fields',async t=>{
 const f=await fixture(t),p=format(f);assert.throws(()=>verify(f,{...p,walletPreparationId:'1'.repeat(64)}));
 for(const [name,value]of [['kind','caller-consent'],['mint',String(f.payer.publicKey)],['creator',String(f.mint.publicKey)],['preparationId','1'.repeat(64)]]){
  const prior=f.consent[name];f.consent[name]=value;assert.throws(()=>format(f));f.consent[name]=prior;
 }
});

test('public promotion consent rejects getters symbols hidden fields unknown dependencies and oversized data before callbacks',async t=>{
 const f=await fixture(t),p=format(f);let reads=0;
 const accessor={...p};Object.defineProperty(accessor,'binding',{enumerable:true,get(){reads++;throw Error('BINDING GETTER');}});assert.throws(()=>verify(f,accessor));assert.equal(reads,0);
 for(const bad of [Object.defineProperty({...p},'hidden',{value:true}),{...p,[Symbol('grant')]:true},{...p,policyStatement:'x'.repeat(20000)}])assert.throws(()=>verify(f,bad));
 const options={policyConsent:p,record:f.record,transaction:f.transaction,binding:f.binding};Object.defineProperty(options,'verify',{enumerable:true,get(){reads++;throw Error('CALLER VERIFIER');}});
 assert.throws(()=>api.verifyPromotionPolicyConsent(options));assert.equal(reads,0);
});

test('public promotion consent preserves the signed terms when completed atomic receipt data is added',async t=>{
 const f=await fixture(t),p=format(f),statement=f.record.policyStatement;
 f.record.creatorLaunchBurn={...f.record.creatorLaunchBurn,status:'verified',receipt:{signature:p.signature,atomicWithPumpLaunch:true,policyConsent:p}};f.record.website=undefined;
 assert.deepEqual(verify(f,p),p);assert.equal(launchPolicyStatement(f.record),statement);
 f.record.creatorLaunchBurn.receipt.atomicWithPumpLaunch=false;assert.throws(()=>verify(f,p));
});

test('public promotion consent refuses decoded message accessors before invoking native serialization',async t=>{
 const f=await fixture(t),p=format(f),message=f.transaction.transaction.message;let reads=0;
 Object.defineProperty(message,'header',{enumerable:true,get(){reads++;throw Error('NATIVE HEADER GETTER');}});
 assert.throws(()=>verify(f,p),/accessor|native|decoded|data/i);assert.equal(reads,0);
});

test('public promotion consent refuses nested decoded SDK array and key shadows without invoking getters or methods',async t=>{
 for(const fault of ['signer-element','instruction-element','instruction-field','lookup-element','lookup-index','key-method','key-field']){
  const f=await fixture(t),p=format(f),message=f.transaction.transaction.message;let reads=0;
  const getter=(object,name)=>Object.defineProperty(object,name,{configurable:true,enumerable:true,get(){reads++;throw Error('NESTED SDK GETTER');}});
  if(fault==='signer-element')getter(message.staticAccountKeys,'0');
  if(fault==='instruction-element')getter(message.compiledInstructions,'0');
  if(fault==='instruction-field')getter(message.compiledInstructions[0],'programIdIndex');
  if(fault==='lookup-element')getter(message.addressTableLookups,'0');
  if(fault==='lookup-index')getter(message.addressTableLookups[0].writableIndexes,'0');
  if(fault==='key-method')message.staticAccountKeys[0].toBase58=()=>{reads++;throw Error('OWN KEY METHOD');};
  if(fault==='key-field')getter(message.staticAccountKeys[0],'_bn');
  assert.throws(()=>verify(f,p));assert.equal(reads,0,fault);
 }
});
