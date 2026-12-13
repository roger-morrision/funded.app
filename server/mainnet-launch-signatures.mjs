import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PublicKey,VersionedTransaction} from '@solana/web3.js';
import nacl from 'tweetnacl';

/**
 * Pure offline union of INDEPENDENT signature fragments, not cumulative wallet
 * handoffs. No keys, callbacks, store, environment, clock, RPC or transport.
 *
 * assembleMainnetLaunchSignatures({original, baseTransactionBase64?, fragments?})
 * original is exactly {unsignedTransactionBase64,messageHash,intentHash,
 * proposalHash,requiredSigners}, copied from the independently trusted saved
 * proposal. Hashes are lowercase SHA-256 hex. fragments is zero to three base64
 * transaction wires. The optional base defaults to the original unsigned wire.
 *
 * These pins prove consistency with the supplied original: exact message bytes
 * (including payer/blockhash/instructions/privileges/LUT references) and compiled
 * signer order. intentHash/proposalHash are correlation identities only: this
 * compact input cannot authenticate full proposal terms, provenance, admission,
 * or LUT contents. A caller must establish its trusted saved-proposal mapping.
 *
 * Output contains only detached strings/arrays/scalars. Completeness means all
 * required message signatures passed the conservative verification below; it
 * authenticates neither financial semantics nor current chain/lifetime validity.
 * Expired originals can be inspected; no blockhash is refreshed or recompiled.
 */
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const zero=signature=>signature.every(byte=>byte===0);
const integer=bytes=>BigInt('0x'+Buffer.from(bytes).reverse().toString('hex'));
const FIELD=(1n<<255n)-19n;
const ORDER=(1n<<252n)+27742317777372353535851937790883648493n;
// libsodium 1.0.18 ge25519_has_small_order's canonical y encodings. Mask the
// sign bit, as upstream does, so both sign variants are covered. y>=p is refused
// separately, including the noncanonical aliases p and p+1.
// https://github.com/jedisct1/libsodium/blob/1.0.18/src/libsodium/crypto_core/ed25519/ref10/ed25519_ref10.c
const SMALL_ORDER_Y=new Set([0n,1n,FIELD-1n,
 2707385501144840649318225287225658788936804267575313519463743609750303402022n,
 55188659117513257062467267217118295137698188065244968500265048394206261417927n]);

function requirePoint(bytes){
 const yBytes=Buffer.from(bytes);yBytes[31]&=127;const y=integer(yBytes);
 assert(y<FIELD&&!SMALL_ORDER_Y.has(y)&&PublicKey.isOnCurve(bytes),'Noncanonical, small-order or invalid Ed25519 point.');
}
function verifyContribution(message,signature,publicKey){
 // NaCl alone accepts S+L malleability. Reject noncanonical S and invalid,
 // noncanonical or small-order A/R before delegating the equation to NaCl.
 // This is a deliberately conservative subset, not an emulation/certification of
 // every native validator version or feature-selected verification policy.
 assert(integer(signature.subarray(32))<ORDER,'Noncanonical Ed25519 signature scalar.');
 requirePoint(signature.subarray(0,32));
 assert(nacl.sign.detached.verify(message,signature,publicKey),'Invalid original message signature.');
}
function parseWire(encoded){
 assert(typeof encoded==='string'&&encoded.length>0&&encoded.length<=1644,'Bounded canonical base64 transaction required.');
 const wire=Buffer.from(encoded,'base64');
 assert(wire.length<=1232&&wire.toString('base64')===encoded,'Bounded canonical base64 transaction required.');
 // The supported signer count fits a single shortvec byte. Checking it before
 // deserialization also prevents excessive signature-count parsing work.
 assert(wire[0]===2||wire[0]===3,'Canonical two or three signer wire required.');
 assert(wire[1+wire[0]*64]===128,'Only canonical v0 message wires are supported.');
 const transaction=VersionedTransaction.deserialize(wire);
 assert(transaction.version===0&&transaction.signatures.length===transaction.message.header.numRequiredSignatures,'Original signer count differs.');
 assert(Buffer.from(transaction.serialize()).equals(wire),'Noncanonical or trailing transaction bytes.');
 return{transaction,wire,message:Buffer.from(transaction.message.serialize())};
}

export function assembleMainnetLaunchSignatures(options){
 assert(options&&Object.getPrototypeOf(options)===Object.prototype&&Object.keys(options).every(key=>['original','baseTransactionBase64','fragments'].includes(key)),'Unexpected assembly options.');
 const {original,baseTransactionBase64=original?.unsignedTransactionBase64,fragments=[]}=options;
 assert(original&&Object.getPrototypeOf(original)===Object.prototype&&Object.keys(original).sort().join(',')==='intentHash,messageHash,proposalHash,requiredSigners,unsignedTransactionBase64','Exact original pins required.');
 for(const name of['intentHash','proposalHash','messageHash'])assert(typeof original[name]==='string'&&/^[a-f0-9]{64}$/.test(original[name]),'Exact original hash required.');
 assert(Array.isArray(fragments)&&fragments.length<=3,'At most three independent fragments are supported.');
 const unsigned=parseWire(original.unsignedTransactionBase64),count=unsigned.transaction.signatures.length;
 assert(unsigned.transaction.signatures.every(zero),'Pinned original must be unsigned.');
 assert.equal(digest(unsigned.message),original.messageHash,'Original message hash differs.');
 const signerKeys=unsigned.transaction.message.staticAccountKeys.slice(0,count),requiredSigners=signerKeys.map(String);
 assert(Array.isArray(original.requiredSigners)&&original.requiredSigners.length===count&&new Set(requiredSigners).size===count,'Original signer count or uniqueness differs.');
 assert.deepEqual(original.requiredSigners,requiredSigners,'Original compiled signer order differs.');
 for(const publicKey of signerKeys)requirePoint(publicKey.toBytes());
 const base=parseWire(baseTransactionBase64),signatures=Array.from({length:count},()=>new Uint8Array(64));
 for(const input of[base,...fragments.map(parseWire)]){
  assert(input.transaction.signatures.length===count&&input.message.equals(unsigned.message),'Original message or signer count differs.');
  for(let slot=0;slot<count;slot++){
   const contribution=input.transaction.signatures[slot];
   if(zero(contribution))continue;
   // Verify even duplicate, already-filled slots. No input's bad contribution
   // can be hidden by a good contribution elsewhere in the union.
   verifyContribution(unsigned.message,contribution,signerKeys[slot].toBytes());
   assert(zero(signatures[slot])||Buffer.from(signatures[slot]).equals(Buffer.from(contribution)),'Conflicting nonzero original signature.');
   signatures[slot]=Uint8Array.from(contribution);
  }
 }
 const transaction=new VersionedTransaction(unsigned.transaction.message,signatures),wire=Buffer.from(transaction.serialize());
 const missingSigners=requiredSigners.filter((_,slot)=>zero(signatures[slot]));
 return{transactionBase64:wire.toString('base64'),transactionHash:digest(wire),
  unsignedTransactionHash:digest(unsigned.wire),baseTransactionHash:digest(base.wire),
  messageHash:original.messageHash,intentHash:original.intentHash,proposalHash:original.proposalHash,
  requiredSigners:[...requiredSigners],missingSigners,cryptographicallyComplete:missingSigners.length===0,
  lifetimeValidityChecked:false,signingEnabled:false,financialAdmission:false,transportAllowed:false,activationAuthorized:false};
}
