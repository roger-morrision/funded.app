import { APP_NET } from './src/features/shared/app-network.js';
import bs58 from 'bs58';
import nacl from 'tweetnacl';
import { Transaction, VersionedTransaction } from '@solana/web3.js';
import {inspectLaunchWalletMessage,inspectClaimWalletMessage} from './launch-wallet-message.js';

const COMPUTE_BUDGET_PROGRAM = 'ComputeBudget111111111111111111111111111111';
const MAX_COMPUTE_UNITS = 1_400_000n;
const MAX_PHANTOM_PRIORITY_FEE_LAMPORTS = 5_000_000n;

function sameBytes(expected, actual){
  return expected.length === actual.length && expected.every((byte, index) => byte === actual[index]);
}

function sameInstruction(expected, actual){
  return Boolean(actual) && expected.programId.equals(actual.programId)
    && sameBytes(expected.data, actual.data)
    && expected.keys.length === actual.keys.length
    && expected.keys.every((key, index) => key.pubkey.equals(actual.keys[index].pubkey)
      && key.isSigner === actual.keys[index].isSigner && key.isWritable === actual.keys[index].isWritable);
}

export function inspectPhantomTradeTransaction(expected, signed){
  if (expected instanceof VersionedTransaction || signed instanceof VersionedTransaction) {
    if (!(expected instanceof VersionedTransaction) || !(signed instanceof VersionedTransaction)) return { ok:false, code:'instructions-changed' };
    return sameBytes(expected.message.serialize(), signed.message.serialize())
      ? { ok:true, priorityFeeLamports:0 } : { ok:false, code:'instructions-changed' };
  }
  if (!expected.feePayer?.equals(signed.feePayer)) return { ok:false, code:'fee-payer-changed' };
  if (expected.recentBlockhash !== signed.recentBlockhash) return { ok:false, code:'blockhash-changed' };
  const added = signed.instructions.length - expected.instructions.length;
  if (added < 0 || added > 2 || (added > 0 && expected.instructions.some(instruction => instruction.programId.toBase58() === COMPUTE_BUDGET_PROGRAM))) return { ok:false, code:'instructions-changed' };
  if (!expected.instructions.every((instruction, index) => sameInstruction(instruction, signed.instructions[index + added]))) return { ok:false, code:'instructions-changed' };
  if (!added) return sameBytes(expected.serializeMessage(), signed.serializeMessage())
    ? { ok:true, priorityFeeLamports:0 } : { ok:false, code:'instructions-changed' };

  let computeUnits = MAX_COMPUTE_UNITS;
  let microLamports = 0n;
  const seen = new Set();
  for (const instruction of signed.instructions.slice(0, added)) {
    const data = instruction.data;
    const type = data[0];
    if (instruction.programId.toBase58() !== COMPUTE_BUDGET_PROGRAM || instruction.keys.length || seen.has(type)) return { ok:false, code:'unsafe-compute-budget' };
    seen.add(type);
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    if (type === 2 && data.length === 5) {
      computeUnits = BigInt(view.getUint32(1, true));
      if (computeUnits < 1n || computeUnits > MAX_COMPUTE_UNITS) return { ok:false, code:'unsafe-compute-budget' };
    } else if (type === 3 && data.length === 9) {
      microLamports = view.getBigUint64(1, true);
    } else return { ok:false, code:'unsafe-compute-budget' };
  }
  const priorityFee = (computeUnits * microLamports + 999_999n) / 1_000_000n;
  if (priorityFee > MAX_PHANTOM_PRIORITY_FEE_LAMPORTS) return {
    ok:false, code:'priority-fee-too-high',
    priorityFeeLamports:priorityFee.toString(),
    maxPriorityFeeLamports:MAX_PHANTOM_PRIORITY_FEE_LAMPORTS.toString(),
  };
  return { ok:true, priorityFeeLamports:Number(priorityFee) };
}

export function verifyPhantomMobileSession(session, appOrigin){
  const publicKey = bs58.decode(session.publicKey || '');
  const proof = publicKey.length === 32 ? nacl.sign.open(bs58.decode(session.session || ''), publicKey) : null;
  if (!proof) throw new Error('Phantom wallet ownership was not verified.');
  const fields = JSON.parse(new TextDecoder().decode(proof));
  // Phantom must have approved this site on the network the app serves.
  if (new URL(fields.app_url).origin !== appOrigin || fields.chain !== 'solana' || fields.cluster !== APP_NET) throw new Error('Phantom did not approve this Solana app.');
  if (bs58.decode(session.secretKey || '').length !== 32 || bs58.decode(session.phantomPublicKey || '').length !== 32) throw new Error('Phantom encryption keys are invalid.');
  return session;
}

export function decryptPhantomMobileResult(result, sharedSecret){
  if (result?.errorCode) throw new Error(`${result.errorMessage || 'Phantom request was cancelled.'} (code ${result.errorCode})`);
  const nonce = bs58.decode(result?.nonce || '');
  if (nonce.length !== nacl.box.nonceLength) throw new Error('Phantom returned an invalid nonce.');
  const decrypted = nacl.box.open.after(bs58.decode(result?.data || ''), nonce, sharedSecret);
  if (!decrypted) throw new Error('Could not decrypt the Phantom approval.');
  return JSON.parse(new TextDecoder().decode(decrypted));
}

export function createPhantomSignMessageRequest(session, message, callbackUrl){
  const keyPair = nacl.box.keyPair.fromSecretKey(bs58.decode(session.secretKey));
  const sharedSecret = nacl.box.before(bs58.decode(session.phantomPublicKey), keyPair.secretKey);
  const nonce = nacl.randomBytes(nacl.box.nonceLength);
  const payload = { message:bs58.encode(message), session:session.session };
  const encrypted = nacl.box.after(new TextEncoder().encode(JSON.stringify(payload)), nonce, sharedSecret);
  const link = new URL('https://phantom.app/ul/v1/signMessage');
  link.search = new URLSearchParams({ dapp_encryption_public_key:bs58.encode(keyPair.publicKey), nonce:bs58.encode(nonce), redirect_link:callbackUrl, payload:bs58.encode(encrypted) }).toString();
  return { link:link.toString(), sharedSecret };
}

export function createPhantomSignTransactionRequest(session, transaction, callbackUrl){
  const keyPair = nacl.box.keyPair.fromSecretKey(bs58.decode(session.secretKey));
  const sharedSecret = nacl.box.before(bs58.decode(session.phantomPublicKey), keyPair.secretKey);
  const nonce = nacl.randomBytes(nacl.box.nonceLength);
  const payload = {
    transaction:bs58.encode(transaction instanceof VersionedTransaction ? transaction.serialize() : transaction.serialize({ requireAllSignatures:false, verifySignatures:false })),
    session:session.session,
  };
  const encrypted = nacl.box.after(new TextEncoder().encode(JSON.stringify(payload)), nonce, sharedSecret);
  const link = new URL('https://phantom.app/ul/v1/signTransaction');
  link.search = new URLSearchParams({ dapp_encryption_public_key:bs58.encode(keyPair.publicKey), nonce:bs58.encode(nonce), redirect_link:callbackUrl, payload:bs58.encode(encrypted) }).toString();
  return { link:link.toString(), sharedSecret };
}

function launchWire(transaction){
  return VersionedTransaction.deserialize(transaction.serialize({requireAllSignatures:false,verifySignatures:false}));
}

// Launch-only wallet-first context: missing signatures are permitted exclusively
// for declared local signers. The executor still adds and verifies them before send.
export function validatePhantomLaunchSigning(original, publicKey, context){
  const declared=context?.localSignerPublicKeys;
  if(!context||Object.keys(context).some(key=>key!=='localSignerPublicKeys')||!Array.isArray(declared)
    ||declared.length>8||new Set(declared).size!==declared.length||declared.some(key=>typeof key!=='string'))
    throw new Error('Invalid launch signing context. Nothing was submitted.');
  const wire=launchWire(original),message=wire.message.serialize();
  const required=wire.message.staticAccountKeys.slice(0,wire.message.header.numRequiredSignatures).map(key=>key.toBase58());
  if(required[0]!==publicKey||declared.some(key=>key===publicKey||!required.includes(key)))
    throw new Error('Invalid local launch signer. Nothing was submitted.');
  for(let index=0;index<required.length;index++){
    const signature=wire.signatures[index],present=signature?.some(byte=>byte!==0);
    if(present&&!nacl.sign.detached.verify(message,signature,wire.message.staticAccountKeys[index].toBytes()))
      throw new Error('Invalid original launch signature. Nothing was submitted.');
    if(index>0&&!present&&!declared.includes(required[index]))
      throw new Error('An undeclared launch signature is missing. Nothing was submitted.');
  }
  return wire;
}

export function verifyPhantomLaunchSignatures(original,signed,publicKey,context){
  const before=validatePhantomLaunchSigning(original,publicKey,context),after=launchWire(signed);
  const message=after.message.serialize();
  const inspection=inspectLaunchWalletMessage(before.message.serialize(),message);
  if(!inspection.ok)throw Object.assign(new Error(`Phantom changed the reviewed launch message (${inspection.code}). Nothing was submitted.`),
    {code:inspection.code,launchMessageInspection:inspection});
  for(let index=0;index<before.message.header.numRequiredSignatures;index++){
    const signature=after.signatures[index],prior=before.signatures[index];
    const key=before.message.staticAccountKeys[index];
    if(prior.some(byte=>byte!==0)&&!sameBytes(prior,signature))
      throw new Error('Phantom dropped or changed an existing launch signature. Nothing was submitted.');
    if(index>0&&!signature.some(byte=>byte!==0)&&context.localSignerPublicKeys.includes(key.toBase58()))continue;
    if(!nacl.sign.detached.verify(message,signature,key.toBytes()))
      throw new Error('Phantom returned an invalid wallet or local launch signature. Nothing was submitted.');
  }
  return signed;
}

// Claims return only the fee payer's signature. The payout API checks the payout
// and bounded network fee again before authority signing and broadcasting.
export function verifyPhantomClaimSignatures(original,signed,publicKey){
  const fail=(code,message)=>{throw Object.assign(new Error(message+' Nothing was submitted.'),{code});};
  if(!(original instanceof Transaction)||!(signed instanceof Transaction))
    fail('instructions-changed','Phantom changed the reviewed claim format.');
  if(original.feePayer?.toBase58()!==publicKey||signed.feePayer?.toBase58()!==publicKey)
    fail('fee-payer-changed','Phantom changed the reviewed claim fee payer.');
  if(original.recentBlockhash!==signed.recentBlockhash)
    fail('blockhash-changed','Phantom changed the reviewed claim blockhash.');
  const inspection=inspectClaimWalletMessage(original.serializeMessage(),signed.serializeMessage());
  if(!inspection.ok)throw Object.assign(new Error('Phantom changed the reviewed claim instructions. Nothing was submitted.'),
    {code:inspection.code,claimMessageInspection:inspection});
  const signature=signed.signatures.find(entry=>entry.publicKey.toBase58()===publicKey)?.signature;
  if(!signature)fail('wallet-signature-missing','Phantom did not sign the claim with the connected wallet.');
  if(!nacl.sign.detached.verify(signed.serializeMessage(),signature,bs58.decode(publicKey)))
    fail('wallet-signature-invalid','The connected wallet claim signature did not verify.');
  if(signed.signatures.some(entry=>entry.publicKey.toBase58()!==publicKey&&entry.signature))
    fail('other-signature-invalid','Phantom returned an unexpected additional claim signature.');
  return signed;
}

export function verifyPhantomMobileTransaction(original, encodedSigned, publicKey, refreshedBlockhash = null, launchSigning = null){
  const versioned = original instanceof VersionedTransaction;
  const signed = versioned ? VersionedTransaction.deserialize(bs58.decode(encodedSigned || '')) : Transaction.from(bs58.decode(encodedSigned || ''));
  if(launchSigning!==null){
    const originalHash=versioned?original.message.recentBlockhash:original.recentBlockhash;
    if(refreshedBlockhash&&refreshedBlockhash!==originalHash)throw new Error('Phantom changed the launch blockhash. Nothing was submitted.');
    return verifyPhantomLaunchSignatures(original,signed,publicKey,launchSigning);
  }
  const expected = versioned ? VersionedTransaction.deserialize(original.serialize()) : Transaction.from(original.serialize({ requireAllSignatures:false, verifySignatures:false }));
  if (refreshedBlockhash) {
    if (bs58.decode(refreshedBlockhash).length !== 32) throw new Error('Phantom returned an invalid Solana blockhash. Nothing was submitted.');
    if (versioned) expected.message.recentBlockhash = refreshedBlockhash;
    else expected.recentBlockhash = refreshedBlockhash;
  }
  if(original.fundedClaimSummary?.kind==='claim')return verifyPhantomClaimSignatures(expected,signed,publicKey);
  const inspection = inspectPhantomTradeTransaction(expected, signed);
  if (!inspection.ok) throw new Error(`Phantom returned a different transaction (${inspection.code}). Nothing was submitted.`);
  const signedMessage = versioned ? signed.message.serialize() : signed.serializeMessage();
  if (versioned) {
    const signerIndex = signed.message.staticAccountKeys.findIndex(key => key.toBase58() === publicKey);
    if (signerIndex < 0 || signerIndex >= signed.message.header.numRequiredSignatures) throw new Error('Connected wallet is not a signer of this launch. Nothing was submitted.');
    for (let index = 0; index < signed.message.header.numRequiredSignatures; index++)
      if (!nacl.sign.detached.verify(signedMessage, signed.signatures[index], signed.message.staticAccountKeys[index].toBytes()))
        throw new Error('Phantom returned an invalid wallet or mint signature. Nothing was submitted.');
  } else {
    const signature = signed.signatures.find(entry => entry.publicKey.toBase58() === publicKey)?.signature;
    if (!signature || !nacl.sign.detached.verify(signedMessage, signature, bs58.decode(publicKey)) || !signed.verifySignatures()) throw new Error('Phantom did not sign with the connected wallet. Nothing was submitted.');
  }
  return signed;
}

export function verifyPhantomMobileSignature(message, encodedSignature, publicKey){
  const signature = bs58.decode(encodedSignature || '');
  if (signature.length !== nacl.sign.signatureLength || !nacl.sign.detached.verify(message, signature, bs58.decode(publicKey))) throw new Error('Phantom signature does not match the connected wallet.');
  return signature;
}
