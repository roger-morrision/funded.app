import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,createPublicKey,verify} from 'node:crypto';
import {Keypair,PublicKey,TransactionMessage,TransactionInstruction,VersionedTransaction,AddressLookupTableAccount} from '@solana/web3.js';
import nacl from 'tweetnacl';
import {preparationFixture,loadLaunch} from './mainnet-launch-standard-fixture.mjs';
import {assembleMainnetLaunchSignatures} from '../../server/mainnet-launch-signatures.mjs';

const assemble=assembleMainnetLaunchSignatures;
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const key=n=>Keypair.fromSeed(new Uint8Array(32).fill(n));
const encode=tx=>Buffer.from(tx.serialize()).toString('base64');
const decode=wire=>VersionedTransaction.deserialize(Buffer.from(wire,'base64'));
const pin=tx=>({unsignedTransactionBase64:encode(tx),messageHash:hash(tx.message.serialize()),intentHash:'a'.repeat(64),proposalHash:'b'.repeat(64),requiredSigners:tx.message.staticAccountKeys.slice(0,tx.signatures.length).map(String)});
function fixture(count=3,signers=[key(71),key(72),key(53)].slice(0,count)){
 const table=new AddressLookupTableAccount({key:key(88).publicKey,state:{deactivationSlot:0xffffffffffffffffn,lastExtendedSlot:1,lastExtendedSlotStartIndex:0,addresses:[key(89).publicKey]}});
 const instruction=new TransactionInstruction({programId:key(90).publicKey,keys:[...signers.map(s=>({pubkey:s.publicKey,isSigner:true,isWritable:true})),{pubkey:table.state.addresses[0],isSigner:false,isWritable:false}],data:Buffer.from([1,2,3])});
 const tx=new VersionedTransaction(new TransactionMessage({payerKey:signers[0].publicKey,recentBlockhash:String(key(80).publicKey),instructions:[instruction]}).compileToV0Message([table])),original=pin(tx);
 const fragments=signers.map(s=>{const part=decode(original.unsignedTransactionBase64);part.sign([s]);return encode(part);});
 const complete=decode(original.unsignedTransactionBase64);complete.sign(signers);
 return{original,signers,fragments,complete:encode(complete)};
}
const permutations=rows=>rows.length?rows.flatMap((row,i)=>permutations(rows.filter((_,n)=>n!==i)).map(tail=>[row,...tail])):[[]];
const L=(1n<<252n)+27742317777372353535851937790883648493n;
const integer=bytes=>BigInt('0x'+Buffer.from(bytes).reverse().toString('hex'));
const little=(n,length=32)=>Buffer.from(n.toString(16).padStart(length*2,'0'),'hex').reverse();
const nativeVerify=(message,signature,publicKey)=>verify(null,message,createPublicKey({key:Buffer.concat([Buffer.from('302a300506032b6570032100','hex'),publicKey]),format:'der',type:'spki'}),signature);
// Test-only alternate nonce r=1: a second valid signature catches replacement of
// differing valid contributions, rather than merely catching corrupt signatures.
function alternateSignature(message,signer){
 const expanded=createHash('sha512').update(signer.secretKey.subarray(0,32)).digest();expanded[0]&=248;expanded[31]&=63;expanded[31]|=64;
 const r=Buffer.from('58'+'66'.repeat(31),'hex'),h=integer(createHash('sha512').update(Buffer.concat([r,signer.publicKey.toBuffer(),Buffer.from(message)])).digest());
 return Buffer.concat([r,little((1n+h*integer(expanded.subarray(0,32)))%L)]);
}

test('independent two and three signer fragments assemble in every order to the exact SDK signed wire',()=>{
 for(const count of[2,3]){const f=fixture(count);for(const fragments of permutations(f.fragments)){
  const result=assemble({original:f.original,fragments});assert.equal(result.transactionBase64,f.complete);assert.equal(result.transactionHash,hash(Buffer.from(f.complete,'base64')));assert.equal(result.messageHash,f.original.messageHash);assert.equal(result.unsignedTransactionHash,hash(Buffer.from(f.original.unsignedTransactionBase64,'base64')));assert.equal(result.intentHash,f.original.intentHash);assert.equal(result.proposalHash,f.original.proposalHash);assert.equal(result.cryptographicallyComplete,true);assert.deepEqual(result.missingSigners,[]);
 }}
});
test('partial assembly preserves base signatures through zero fragments and duplicate contributions without mutating inputs',()=>{
 const f=fixture(),input={original:f.original,baseTransactionBase64:f.fragments[0],fragments:[f.fragments[1],f.fragments[1],f.original.unsignedTransactionBase64]},before=structuredClone(input),result=assemble(input);
 assert.deepEqual(input,before);assert.deepEqual(result.missingSigners,[f.original.requiredSigners[2]]);assert.equal(result.cryptographicallyComplete,false);assert.deepEqual(decode(result.transactionBase64).signatures.slice(0,2),decode(f.complete).signatures.slice(0,2));
 assert.equal(assemble({original:f.original,baseTransactionBase64:result.transactionBase64}).transactionBase64,result.transactionBase64);
 result.requiredSigners[0]='mutated';result.missingSigners.push('mutated');assert.deepEqual(input,before);assert.deepEqual(assemble({original:f.original}).missingSigners,f.original.requiredSigners);
});
test('every nonzero base and fragment contribution is verified even when another input already fills its slot',()=>{
 const f=fixture(),bad=decode(f.fragments[0]);bad.signatures[0][0]^=1;const corrupt=encode(bad);
 for(const options of[{baseTransactionBase64:corrupt,fragments:f.fragments},{fragments:[f.fragments[0],corrupt]},{fragments:[corrupt,f.fragments[0]]},{baseTransactionBase64:f.complete,fragments:[corrupt]}])assert.throws(()=>assemble({original:f.original,...options}),/signature/i);
 const wrong=decode(f.fragments[0]);wrong.signatures[1]=wrong.signatures[0];assert.throws(()=>assemble({original:f.original,fragments:[encode(wrong)]}),/signature/i);
});
test('different valid signatures for one signer refuse instead of replacing base or earlier fragment bytes',()=>{
 const f=fixture(),tx=decode(f.fragments[0]),signature=alternateSignature(tx.message.serialize(),f.signers[0]);assert(nacl.sign.detached.verify(tx.message.serialize(),signature,f.signers[0].publicKey.toBytes()));assert(nativeVerify(Buffer.from(tx.message.serialize()),signature,f.signers[0].publicKey.toBuffer()));assert.notDeepEqual(signature,tx.signatures[0]);tx.signatures[0]=signature;const alternate=encode(tx);
 assert.equal(assemble({original:f.original,fragments:[alternate]}).cryptographicallyComplete,false);
 for(const options of[{fragments:[f.fragments[0],alternate]},{fragments:[alternate,f.fragments[0]]},{baseTransactionBase64:f.fragments[0],fragments:[alternate]}])assert.throws(()=>assemble({original:f.original,...options}),/conflict/i);
});
test('changed blockhash fee payer instructions privileges lookup indexes and signer count cannot replace the pinned message',()=>{
 const f=fixture();for(const mutate of[tx=>{tx.message.recentBlockhash=String(key(91).publicKey);},tx=>{tx.message.staticAccountKeys[0]=key(92).publicKey;},tx=>{tx.message.compiledInstructions[0].data[0]^=1;},tx=>{tx.message.header.numReadonlyUnsignedAccounts++;},tx=>{tx.message.addressTableLookups[0].readonlyIndexes[0]++;},tx=>{tx.message.addressTableLookups[0].accountKey=key(93).publicKey;},tx=>{tx.message.header.numRequiredSignatures--;tx.signatures.pop();}]){
  const tx=decode(f.original.unsignedTransactionBase64);mutate(tx);for(const options of[{fragments:[encode(tx)]},{baseTransactionBase64:encode(tx)}])assert.throws(()=>assemble({original:f.original,...options}),/message|signer/i);
 }
});
test('original pins require an unsigned canonical wire its exact message hash and distinct compiled two or three signer order',()=>{
 const f=fixture();for(const change of[original=>{original.messageHash='c'.repeat(64);},original=>{original.requiredSigners.reverse();},original=>{original.requiredSigners[1]=original.requiredSigners[0];},original=>{original.requiredSigners.pop();},original=>{original.intentHash='';},original=>{original.proposalHash='B'.repeat(64);},original=>{original.unsignedTransactionBase64=f.fragments[0];}]){const original=structuredClone(f.original);change(original);assert.throws(()=>assemble({original}));}
 for(const count of[1,4]){const signers=[key(1),key(2),key(3),key(4)].slice(0,count),tx=new VersionedTransaction(new TransactionMessage({payerKey:signers[0].publicKey,recentBlockhash:String(key(80).publicKey),instructions:[new TransactionInstruction({programId:key(90).publicKey,keys:signers.map(s=>({pubkey:s.publicKey,isSigner:true,isWritable:true})),data:Buffer.alloc(0)})]}).compileToV0Message());assert.throws(()=>assemble({original:pin(tx)}),/signer/i);}
});
test('legacy noncanonical base64 noncanonical shortvec trailing truncated and oversized wires refuse at every input boundary',()=>{
 const f=fixture(),raw=Buffer.from(f.original.unsignedTransactionBase64,'base64'),legacy=new VersionedTransaction(new TransactionMessage({payerKey:f.signers[0].publicKey,recentBlockhash:String(key(80).publicKey),instructions:[]}).compileToLegacyMessage());
 const invalid=[encode(legacy),f.original.unsignedTransactionBase64+'\n',f.original.unsignedTransactionBase64.replace(/=+$/,''),Buffer.concat([Buffer.from([raw[0]|128,0]),raw.subarray(1)]).toString('base64'),Buffer.concat([raw,Buffer.from([0])]).toString('base64'),raw.subarray(0,-1).toString('base64'),Buffer.alloc(1233).toString('base64'),'!'.repeat(12),'',null];
 for(const wire of invalid){if(wire===f.original.unsignedTransactionBase64)continue;for(const options of[{original:{...f.original,unsignedTransactionBase64:wire}},{original:f.original,baseTransactionBase64:wire},{original:f.original,fragments:[wire]}])assert.throws(()=>assemble(options));}
 for(const fragments of[null,{},new Array(4).fill(f.fragments[0])])assert.throws(()=>assemble({original:f.original,fragments}));
});
test('noncanonical Ed25519 scalars accepted by NaCl but rejected by native verification cannot enter assembly',()=>{
 const f=fixture(),tx=decode(f.fragments[0]),message=Buffer.from(tx.message.serialize()),signature=Buffer.from(tx.signatures[0]);little(integer(signature.subarray(32))+L).copy(signature,32);
 assert.equal(nacl.sign.detached.verify(message,signature,f.signers[0].publicKey.toBytes()),true);assert.equal(nativeVerify(message,signature,f.signers[0].publicKey.toBuffer()),false);tx.signatures[0]=signature;
 assert.throws(()=>assemble({original:f.original,fragments:[encode(tx)]}),/canonical|signature/i);
 assert.throws(()=>assemble({original:f.original,baseTransactionBase64:encode(tx)}),/canonical|signature/i);
});
test('noncanonical points and small order signer or signature encodings cannot claim cryptographic completeness',()=>{
 const f=fixture(),p=(1n<<255n)-19n;
 const identity=little(1n),identitySignature=Buffer.concat([identity,Buffer.alloc(32)]),identityMessage=Buffer.from(decode(f.original.unsignedTransactionBase64).message.serialize());
 assert.equal(nacl.sign.detached.verify(identityMessage,identitySignature,identity),true);assert.equal(nativeVerify(identityMessage,identitySignature,identity),false);
 // Published libsodium canonical y blacklist; exercise BOTH x sign bits for all
 // five y values (including the four canonical order-eight points).
 const ys=[0n,1n,p-1n,2707385501144840649318225287225658788936804267575313519463743609750303402022n,55188659117513257062467267217118295137698188065244968500265048394206261417927n,p,p+1n];
 for(const y of ys)for(const sign of[0,128]){const point=little(y);point[31]|=sign;
  const tx=decode(f.fragments[0]);tx.signatures[0].set(point);assert.throws(()=>assemble({original:f.original,fragments:[encode(tx)]}),/point|signature/i);
  const unsigned=decode(f.original.unsignedTransactionBase64);unsigned.message.staticAccountKeys[0]=new PublicKey(point);assert.throws(()=>assemble({original:pin(unsigned)}),/point|signer/i);
 }
});
test('canonical signer keys from RFC8032 remain usable with SDK and native verified message signatures',()=>{
 // RFC8032 section 7.1 test keys. The message here is the v0 transaction, not
 // the RFC empty/one-byte message: no unrelated RFC signature is substituted.
 const signers=['9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60','4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb'].map(seed=>Keypair.fromSeed(Buffer.from(seed,'hex')));
 assert.equal(signers[0].publicKey.toBuffer().toString('hex'),'d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a');assert.equal(signers[1].publicKey.toBuffer().toString('hex'),'3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c');
 const f=fixture(2,signers),tx=decode(f.complete);for(let slot=0;slot<2;slot++)assert(nativeVerify(Buffer.from(tx.message.serialize()),Buffer.from(tx.signatures[slot]),signers[slot].publicKey.toBuffer()));assert.equal(assemble({original:f.original,fragments:f.fragments}).transactionBase64,f.complete);
});
test('real SDK prepared Standard fragments equal independently all-required SDK signed bytes without renewal or admission',async t=>{
 const f=await preparationFixture(t),preparation=await loadLaunch('server/mainnet-launch-preparation.mjs',f.release),proposal=await preparation.prepareMainnetLaunch(f.options),signers=[key(71),key(72),key(53)],original=Object.fromEntries(['unsignedTransactionBase64','messageHash','intentHash','proposalHash','requiredSigners'].map(k=>[k,structuredClone(proposal[k])]));
 const expected=decode(original.unsignedTransactionBase64);expected.sign(signers);const fragments=signers.map(s=>{const tx=decode(original.unsignedTransactionBase64);tx.sign([s]);return encode(tx);});f.now+=86400000;
 const result=assemble({original,fragments});assert.equal(result.transactionBase64,encode(expected));assert.deepEqual(result.requiredSigners,proposal.requiredSigners);assert.equal(result.cryptographicallyComplete,true);assert.equal(f.updates,0);assert.equal(f.simulations,1);
 for(const flag of['signingEnabled','financialAdmission','transportAllowed','activationAuthorized','lifetimeValidityChecked'])assert.equal(result[flag],false);
 assert.deepEqual(Buffer.from(decode(result.transactionBase64).message.serialize()),Buffer.from(expected.message.serialize()));
});
