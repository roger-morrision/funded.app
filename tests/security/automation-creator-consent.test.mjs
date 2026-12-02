import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair, Transaction} from '@solana/web3.js';
import {buildInitializeMintAutomationV3} from '../../mint-automation-v3.js';
import {DENIED_ROUTER_INSTRUCTIONS} from '../../server/signer-policy.mjs';

test('snapshot revocation is forbidden to hot signing keys', () => {
  assert.ok(DENIED_ROUTER_INSTRUCTIONS.includes('revoke_community_snapshot'));
});

test('Mainnet automation setup includes creator consent in the signed message', () => {
  const authority=Keypair.generate(), creator=Keypair.generate();
  const input={programId:Keypair.generate().publicKey,mint:Keypair.generate().publicKey,
    authority:authority.publicKey,creator:creator.publicKey,policy:Keypair.generate().publicKey,
    recipients:Array.from({length:4},()=>Keypair.generate().publicKey)};
  const built=buildInitializeMintAutomationV3({...input,cluster:'mainnet-beta'});
  assert.equal(built.instruction.keys[1].isSigner,true);
  const transaction=new Transaction({feePayer:authority.publicKey,recentBlockhash:String(Keypair.generate().publicKey)})
    .add(built.instruction);
  transaction.partialSign(authority);
  assert.throws(()=>transaction.serialize(),/signature/i);
  transaction.partialSign(creator);
  assert.ok(transaction.serialize().length>0);
  assert.equal(buildInitializeMintAutomationV3({...input,cluster:'devnet'}).instruction.keys[1].isSigner,false);
});
