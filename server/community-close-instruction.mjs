import { createHash } from 'node:crypto';
import { PublicKey, Transaction, TransactionInstruction } from '@solana/web3.js';
import { TOKEN_2022_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync } from '@solana/spl-token';
import { communityAddresses } from './community-claim-chain.mjs';

const dropDiscriminator = createHash('sha256').update('account:CommunityDrop').digest().subarray(0, 8);
const closeDiscriminator = createHash('sha256').update('global:close_community_drop').digest().subarray(0, 8);

// CommunityDrop layout (8-byte discriminator first): app_owner 72, mint 104,
// total 312, claimed 320, expires_at 336, leaf_count 344, closed 348.
export function decodeCommunityDrop(data) {
  const bytes = Buffer.from(data || []);
  if (bytes.length < 350 || !bytes.subarray(0, 8).equals(dropDiscriminator)) throw new Error('Account is not a CommunityDrop.');
  return { authority:new PublicKey(bytes.subarray(8, 40)), appOwner:new PublicKey(bytes.subarray(72, 104)),
    mint:new PublicKey(bytes.subarray(104, 136)), totalAmount:bytes.readBigUInt64LE(312),
    claimedAmount:bytes.readBigUInt64LE(320), expiresAt:Number(bytes.readBigInt64LE(336)), closed:bytes[348] === 1 };
}

export function buildCloseCommunityDropTransaction({ programId, caller, drop, decoded, tokenProgram = TOKEN_2022_PROGRAM_ID }) {
  const vault = getAssociatedTokenAddressSync(decoded.mint, drop, true, tokenProgram);
  const remainder = getAssociatedTokenAddressSync(decoded.mint, decoded.appOwner, true, tokenProgram);
  const close = new TransactionInstruction({ programId:new PublicKey(programId), data:Buffer.from(closeDiscriminator), keys:[
    { pubkey:caller, isSigner:true, isWritable:false }, { pubkey:drop, isSigner:false, isWritable:true },
    { pubkey:decoded.mint, isSigner:false, isWritable:false }, { pubkey:vault, isSigner:false, isWritable:true },
    { pubkey:remainder, isSigner:false, isWritable:true }, { pubkey:tokenProgram, isSigner:false, isWritable:false }] });
  return { remainder, transaction:new Transaction().add(
    createAssociatedTokenAccountIdempotentInstruction(caller, remainder, decoded.appOwner, decoded.mint, tokenProgram), close) };
}

