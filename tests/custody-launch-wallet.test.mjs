import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,TransactionMessage,VersionedTransaction,TransactionInstruction,SystemProgram} from '@solana/web3.js';
import {decodeCustodyWire} from '../server/custody-native-costs.mjs';
import * as api from '../server/custody-launch-wallet.mjs';

const [creator,mint,authority,other]=[25,26,27,28].map(n=>Keypair.fromSeed(new Uint8Array(32).fill(n)));
function wire(signers=[],accounts=[mint,authority],nonce=0){
 const instruction=new TransactionInstruction({programId:SystemProgram.programId,
  keys:accounts.map(k=>({pubkey:k.publicKey,isSigner:true,isWritable:false})),data:Buffer.from([nonce])});
 const tx=new VersionedTransaction(new TransactionMessage({payerKey:creator.publicKey,recentBlockhash:String(other.publicKey),instructions:[instruction]}).compileToV0Message());
 if(signers.length)tx.sign(signers);
 return Buffer.from(tx.serialize()).toString('base64');
}
const pins={creator:String(creator.publicKey),mint:String(mint.publicKey),authority:String(authority.publicKey),transactionBase64:wire()};
test('launch archive requires exactly the original creator and mint signatures on the saved unsigned message',()=>{
 assert.equal(typeof api.verifyLaunchWalletContributions,'function');
 const signed=wire([creator,mint]),result=api.verifyLaunchWalletContributions(pins,signed);
 assert.equal(result.creatorSignature,decodeCustodyWire(signed).signatures[0].signature);
 assert.equal(result.mintSignature,decodeCustodyWire(signed).signatures.find(s=>s.publicKey===pins.mint).signature);
 assert.equal(result.messageHash,decodeCustodyWire(pins.transactionBase64).messageHash);
 assert.equal(result.wireHash,decodeCustodyWire(signed).wireHash);
 assert.equal(result.financialAdmission,false);
 for(const v of [wire(),wire([creator]),wire([mint]),wire([creator,mint,authority]),wire([creator,mint],undefined,1),wire([creator,other],[other,authority])])
  assert.throws(()=>api.verifyLaunchWalletContributions(pins,v));
 const tampered=Buffer.from(signed,'base64');tampered[1]^=1;
 assert.throws(()=>api.verifyLaunchWalletContributions(pins,tampered.toString('base64')));
 for(const patch of [{creator:pins.mint,mint:pins.creator},{mint:String(other.publicKey)},{authority:pins.mint},{transactionBase64:signed}])
  assert.throws(()=>api.verifyLaunchWalletContributions({...pins,...patch},signed));
});
test('launch capture rejects forged private mutation capabilities and unowned producers',()=>{
 assert.equal(typeof api.requireLaunchWalletMutation,'function');
 assert.throws(()=>api.requireLaunchWalletMutation(()=>({})),/actual/i);
 assert.throws(()=>api.createCustodyLaunchWallet({custodyResident:{}}),/actual|custody/i);
});
