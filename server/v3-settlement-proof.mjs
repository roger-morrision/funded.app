import bs58 from 'bs58';
import {assertRpcNetwork,requireSolanaCluster,SOLANA_GENESIS} from '../solana-network.js';
import {createHash} from 'node:crypto';
import {buildV3PolicySettlement,settlementWithOptionalCredit} from './v3-policy-builders.mjs';
import { ComputeBudgetProgram, PublicKey } from '@solana/web3.js';
import { buildMintRouterV3SettlementInstruction, verifyMintClaimV3Account,
  verifyMintPolicyV3Account } from '../mint-router-v3.js';
import { loadV3SettlementPosition } from './v3-settlement-position.mjs';
import { claimAllocationWithinCarry } from '../allocation-remainder.js';
import {trackProcessOperation} from './process-lifecycle.mjs';
import { buildQaSettlementRecoveryInstruction, QA_RECOVERY_DISCRIMINATOR,
  qaSettlementRecoveryForClaim } from './devnet-qa-settlement-recovery.mjs';

const address = value => typeof value === 'string' ? value : value?.pubkey
  ? address(value.pubkey) : value?.toBase58?.() || '';
const discriminator = name => createHash('sha256').update(`global:${name}`).digest().subarray(0,8);
const autoDiscriminators = [discriminator('settle_mint_v3_auto'),
  discriminator('settle_agency_mint_v3_auto')];

// The caller must separately verify the reviewed program on the selected network, the
// immutable launch policy, and the source Pump collection before using this.
export async function loadFinalizedV3Settlement({ connection, signature, programId, mint, cluster='devnet',
  authority, creator, claimId, expectedLamports, split, includePosition = false,
  verifyClaim = verifyMintClaimV3Account, verifyPolicy = verifyMintPolicyV3Account }) {
  try {
    requireSolanaCluster(cluster);
    if(cluster==='mainnet-beta')await assertRpcNetwork(connection,cluster);
    let expected = buildV3PolicySettlement({ programId, mint,
      authority, creator, claimId, expectedLamports,split });
    const transaction = await connection.getTransaction(signature, {
      commitment:'finalized', maxSupportedTransactionVersion:1 });
    if (!transaction || transaction.meta?.err !== null
      || !Number.isSafeInteger(transaction.slot) || transaction.slot <= 0
      || !transaction.transaction?.signatures?.includes(signature)) return null;
    const message = transaction.transaction.message;
    const staticKeys = (message.accountKeys || message.staticAccountKeys || []).map(address);
    const keys = [...staticKeys, ...(transaction.meta.loadedAddresses?.writable || []).map(address),
      ...(transaction.meta.loadedAddresses?.readonly || []).map(address)];
    const signers = staticKeys.slice(0, message.header?.numRequiredSignatures || 0);
    if (!signers.includes(new PublicKey(authority).toBase58())) return null;
    const instructions = message.instructions || message.compiledInstructions || [];
    let settlements = 0;
    let recovery = false;
    let automatic = false;
    for (const instruction of instructions) {
      const program = keys[instruction.programIdIndex];
      if (program === ComputeBudgetProgram.programId.toBase58()) continue;
      if (program !== expected.instruction.programId.toBase58() || settlements++) return null;
      const data = typeof instruction.data === 'string'
        ? bs58.decode(instruction.data) : Buffer.from(instruction.data || []);
      if (autoDiscriminators.some(code => Buffer.from(data).subarray(0,8).equals(code))) {
        expected = buildV3PolicySettlement({programId,mint,authority,creator,claimId,
          expectedLamports,split,auto:true});
        automatic = true;
      }
      if (Buffer.from(data).subarray(0,8).equals(QA_RECOVERY_DISCRIMINATOR)) {
        if(cluster!=='devnet')return null;
        expected = buildQaSettlementRecoveryInstruction({programId,mint,authority,creator,
          claimId,expectedLamports,split});
        recovery = true;
      }
      const accounts = instruction.accounts || instruction.accountKeyIndexes || [];
      if (!recovery) expected = settlementWithOptionalCredit({programId,mint,authority,creator,claimId,
        expectedLamports,split,auto:automatic},accounts.length);
      if (!Buffer.from(data).equals(expected.instruction.data)
        || accounts.length !== expected.instruction.keys.length
        || expected.instruction.keys.some((entry, index) => keys[accounts[index]] !== entry.pubkey.toBase58())) return null;
    }
    if (settlements !== 1) return null;
    if (recovery || automatic ? signers.length !== 1
      : !signers.includes(new PublicKey(creator).toBase58())) return null;
    const routerIndex = keys.indexOf(expected.router.address.toBase58());
    const before = transaction.meta.preBalances;
    const after = transaction.meta.postBalances;
    if (routerIndex < 0 || !Array.isArray(before) || !Array.isArray(after)
      || before.length !== keys.length || after.length !== keys.length
      || !Number.isSafeInteger(before[routerIndex]) || !Number.isSafeInteger(after[routerIndex])
      || !claimAllocationWithinCarry(BigInt(before[routerIndex]) - BigInt(after[routerIndex]), expectedLamports, 8)) return null;
    const [claim, policy] = await Promise.all([
      trackProcessOperation('finalized-settlement-claim',()=>verifyClaim({ connection, programId, mint, claimId, expectedLamports })),
      trackProcessOperation('finalized-settlement-policy',()=>verifyPolicy({ connection, programId, mint, creator, initialAuthority:authority, split })),
    ]);
    // The router moves exactly what the claim records per category; carried remainders stay behind.
    if (!claim.verified || BigInt(before[routerIndex]) - BigInt(after[routerIndex])
        !== claim.categoryLamports.reduce((sum, value) => sum + BigInt(value), 0n)) return null;
    if (!claim.verified || !policy.verified
      || claim.address.toBase58() !== expected.claim.toBase58()
      || policy.address.toBase58() !== expected.policy.address.toBase58()
      || policy.settledLamports < BigInt(expectedLamports)) return null;
    if (recovery && policy.settledLamports < BigInt(qaSettlementRecoveryForClaim(claimId).priorSettledLamports)
      + BigInt(expectedLamports)) return null;
    const position = includePosition ? await loadV3SettlementPosition({connection,signature,cluster,
      slot:transaction.slot,programId,mint,authority,creator,expectedLamports,split,
      categoryLamports:claim.categoryLamports,verifyPolicy}) : null;
    return { cluster,genesisHash:SOLANA_GENESIS[cluster],signature, slot:transaction.slot, blockTime:transaction.blockTime || null,
      mint:new PublicKey(mint).toBase58(),
      router:expected.router.address.toBase58(), claim:expected.claim.toBase58(),
      policy:expected.policy.address.toBase58(), claimId:Buffer.from(claimId).toString('hex'),
      expectedLamports:String(expectedLamports),
      categoryLamports:claim.categoryLamports.map(value => String(value)),
      ...(policy.allocationModel === 'carry' ? {allocationModel:'carry'} : {}),
      ...(recovery ? {authorization:'restricted-devnet-qa-recovery'}
        : automatic ? {authorization:'authority-fixed-policy'} : {}),
      ...(position ? {position} : {}) };
  } catch { return null; }
}
