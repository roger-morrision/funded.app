import { createHash } from 'node:crypto';
import {assertRpcNetwork,requireSolanaCluster} from '../solana-network.js';
import bs58 from 'bs58';
import {deriveAgencyPolicyV3} from '../agency-mint-router-v3.js';
import {settlementWithOptionalCredit} from './v3-policy-builders.mjs';
import { PublicKey } from '@solana/web3.js';
import { buildMintRouterV3SettlementInstruction, deriveMintPolicyV3,
  verifyMintPolicyV3Account, protocolGrossUnits } from '../mint-router-v3.js';
import { buildQaSettlementRecoveryInstruction, QA_RECOVERY_DISCRIMINATOR } from './devnet-qa-settlement-recovery.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';

const address = value => typeof value === 'string' ? value : value?.pubkey
  ? address(value.pubkey) : value?.toBase58?.() || '';
const discriminator = name => createHash('sha256').update(`global:${name}`).digest().subarray(0,8).toString('hex');
const settle = discriminator('settle_mint_v3');
const agencySettle=discriminator('settle_agency_mint_v3');
const autoSettle=discriminator('settle_mint_v3_auto');
const agencyAutoSettle=discriminator('settle_agency_mint_v3_auto');
const unchanged = new Set(['disburse_mint_v3','approve_protected_withdrawal_v3',
  'disburse_protected_mint_v3','buyback_mint_v3','disburse_agency_mint_v3',
  'approve_agency_withdrawal_v3','bill_agency_promotion_v3','buyback_agency_mint_v3',
  // Conversion credits paid/base/credit, but never the native settled total.
  'convert_token_budget_v3',
  // Configurable buybacks change withdrawal counters, never settled totals.
  'buyback_configured_mint_v3','buyback_configured_agency_mint_v3'].map(discriminator));
const targets = (total, split) => {
  let prefix = 0n, previous = 0n;
  return [8_000_000, ...protocolGrossUnits(split)].map(units => {
    prefix += BigInt(units); const end = total * prefix / 10_000_000n;
    const amount = end - previous; previous = end; return amount;
  });
};

// The program allocates each settlement with carried remainders, so a category's cumulative
// share is floor(total * units / 10_000_000) however the total was split across settlements.
const carryTargets = (total, split) => [8_000_000, ...protocolGrossUnits(split)]
  .map(units => total * BigInt(units) / 10_000_000n);

// Recover an immutable settlement's cumulative position from a context-bound
// finalized policy snapshot. Same-slot order comes from the finalized block,
// never from the RPC's ordering of address-history results.
export async function loadV3SettlementPosition({ connection, signature, slot, programId, cluster='devnet',
  mint, authority, creator, expectedLamports, categoryLamports, split,
  verifyPolicy = verifyMintPolicyV3Account }) {
  requireSolanaCluster(cluster);
  if(cluster==='mainnet-beta')await assertRpcNetwork(connection,cluster);
  const policyAddress = (split?.agencyPercent!==undefined?deriveAgencyPolicyV3:deriveMintPolicyV3)(programId,mint).address;
  const snapshot = await connection.getAccountInfoAndContext(policyAddress,{commitment:'finalized'});
  if (!snapshot?.value || !Number.isSafeInteger(snapshot.context?.slot) || snapshot.context.slot < slot)
    throw new Error('Finalized V3 policy snapshot is unavailable.');
  // Serve the policy from its context-bound snapshot; any other account the
  // verifier reads (such as the paired-token SOL credit) comes from the chain.
  const policy = await verifyPolicy({ connection:{getAccountInfo:async(address,...args)=>
      new PublicKey(address).equals(policyAddress) ? snapshot.value : connection.getAccountInfo(address,'finalized')},
    programId,mint,creator,initialAuthority:authority,split });
  if (!policy.verified) throw new Error('Finalized V3 policy snapshot is invalid.');
  const positionAt = (prior,after) => {
    if (prior < 0n) throw new Error('Finalized V3 settlement totals do not reconcile.');
    // The claim's category amounts are the on-chain truth; accept whichever allocation model reproduces them.
    for (const model of [carryTargets,targets]) {
      const low = model(prior,split), high = model(after,split);
      if (high.every((value,index)=>String(value-low[index]) === String(categoryLamports[index])))
        return { settledBeforeLamports:String(prior), settledAfterLamports:String(after),
          creatorPoolBeforeLamports:String(low[0]), creatorPoolAfterLamports:String(high[0]),
          policySettledLamports:String(policy.settledLamports) };
    }
    throw new Error('Finalized V3 category deltas disagree with cumulative totals.');
  };
  // A positive monotonic policy total equal to this verified claim proves it
  // is the only settlement. Later withdrawals do not require history scans.
  if (policy.settledLamports === BigInt(expectedLamports)) return positionAt(0n,policy.settledLamports);
  const block = await connection.getBlockSignatures(slot,'finalized');
  const order = block?.signatures;
  if (!Array.isArray(order) || order.filter(value=>value===signature).length !== 1)
    throw new Error('Finalized settlement block order is unavailable.');
  const targetIndex = order.indexOf(signature);
  let before, previousSlot = Number.MAX_SAFE_INTEGER, later = 0n, found = false, done = false;
  const seen = new Set();
  while (!done) {
    const refs = await connection.getSignaturesForAddress(policyAddress,{limit:1000,...(before?{before}:{})},'finalized');
    if (!Array.isArray(refs) || refs.length > 1000) throw new Error('Invalid finalized policy history.');
    const candidates = [], transactions = new Map();
    let nextRead = 0;
    if (cluster === 'devnet') {
      // Admit the page before dispatching any read-ahead. The ordinary ordered
      // verifier below still checks every ref and every transaction's contents.
      const pageSeen = new Set(seen);
      let previousPageSlot = previousSlot;
      for (const ref of refs) {
        if (!/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(ref.signature || '') || pageSeen.has(ref.signature)
          || ref.confirmationStatus !== 'finalized' || !Number.isSafeInteger(ref.slot) || ref.slot < 1 || ref.slot > previousPageSlot)
          throw new Error('Finalized policy history has an ordering or finality gap.');
        pageSeen.add(ref.signature); previousPageSlot = ref.slot;
        if (ref.slot < slot) break;
        if (ref.signature === signature) { if (ref.err) throw new Error('Settlement failed.'); continue; }
        if (ref.slot > snapshot.context.slot || ref.err) continue;
        if (ref.slot === slot) {
          const index = order.indexOf(ref.signature);
          if (index < 0) throw new Error('Policy history disagrees with its finalized block.');
          if (index < targetIndex) continue;
        }
        candidates.push(ref);
      }
    }
    const readTransaction = async ref => {
      if (cluster !== 'devnet') return connection.getTransaction(ref.signature,{commitment:'finalized',maxSupportedTransactionVersion:1});
      if (!transactions.has(ref.signature)) {
        // A fixed window bounds RPC pressure and pending work. A rejected or
        // deadline-aborted read prevents dispatch of any following window.
        const window = candidates.slice(nextRead,nextRead + 4);
        const values = await Promise.all(window.map(item => trackProcessOperation('finalized-settlement-history-transaction',() =>
          connection.getTransaction(item.signature,{commitment:'finalized',maxSupportedTransactionVersion:1}))));
        nextRead += window.length;
        window.forEach((item,index) => transactions.set(item.signature,values[index]));
      }
      const value = transactions.get(ref.signature);
      transactions.delete(ref.signature);
      return value;
    };
    for (const ref of refs) {
      if (!/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(ref.signature || '') || seen.has(ref.signature)
        || ref.confirmationStatus !== 'finalized' || !Number.isSafeInteger(ref.slot) || ref.slot < 1 || ref.slot > previousSlot)
        throw new Error('Finalized policy history has an ordering or finality gap.');
      seen.add(ref.signature); previousSlot = ref.slot;
      if (ref.slot < slot) { done = true; break; }
      if (ref.signature === signature) { if(ref.err)throw new Error('Settlement failed.'); found = true; continue; }
      if (ref.slot > snapshot.context.slot || ref.err) continue;
      if (ref.slot === slot) {
        const index = order.indexOf(ref.signature);
        if (index < 0) throw new Error('Policy history disagrees with its finalized block.');
        if (index < targetIndex) continue;
      }
      const tx = await readTransaction(ref);
      if (!tx || tx.slot !== ref.slot || tx.meta?.err !== null || tx.transaction?.signatures?.[0] !== ref.signature)
        throw new Error('Finalized later settlement history is unavailable.');
      const message = tx.transaction.message;
      const keys = [...(message.accountKeys || message.staticAccountKeys || []).map(address),
        ...(tx.meta.loadedAddresses?.writable || []).map(address),...(tx.meta.loadedAddresses?.readonly || []).map(address)];
      const instructions = [...(message.instructions || message.compiledInstructions || []),
        ...(tx.meta.innerInstructions || []).flatMap(row=>row.instructions)];
      for (const instruction of instructions) {
        if (keys[instruction.programIdIndex] !== new PublicKey(programId).toBase58()) continue;
        const indices=Array.from(instruction.accounts || instruction.accountKeyIndexes || []);
        const accounts = indices.map(index=>keys[index]);
        if (!accounts.includes(policyAddress.toBase58())) continue;
        // History also includes instructions which only read the mint policy,
        // such as initializing immutable automation and opening a community
        // drop. A successful transaction cannot change a readonly account.
        // Unknown writable mutations still require explicit reconciliation.
        const policyIndex=indices.find(index=>keys[index]===policyAddress.toBase58());
        if(typeof message.isAccountWritable==='function'&&!message.isAccountWritable(policyIndex))continue;
        const data = Buffer.from(typeof instruction.data === 'string' ? bs58.decode(instruction.data) : instruction.data || []);
        const code = data.subarray(0,8).toString('hex');
        if (unchanged.has(code)) continue;
        const recovery = code === QA_RECOVERY_DISCRIMINATOR.toString('hex');
        if(recovery&&cluster!=='devnet')throw new Error('Historical QA recovery is not valid on Mainnet.');
        const automatic = code === (split?.agencyPercent!==undefined?agencyAutoSettle:autoSettle);
        if ((code !== (split?.agencyPercent!==undefined?agencySettle:settle) && !automatic && !recovery) || data.length !== 48) throw new Error('Unknown V3 policy mutation requires reconciliation.');
        const amount = data.readBigUInt64LE(40);
        const build = recovery ? buildQaSettlementRecoveryInstruction : input => settlementWithOptionalCredit(input,accounts.length);
        const expected = build({programId,mint,authority,creator,split,auto:automatic,
          claimId:data.subarray(8,40),expectedLamports:amount}).instruction;
        if (accounts.length !== expected.keys.length || expected.keys.some((key,index)=>key.pubkey.toBase58() !== accounts[index]))
          throw new Error('Later V3 settlement does not match the immutable policy.');
        later += amount;
      }
    }
    if (done || refs.length < 1000) break;
    before = refs.at(-1).signature;
  }
  if (!found) throw new Error('The settlement is missing from finalized policy history.');
  const after = policy.settledLamports - later, prior = after - BigInt(expectedLamports);
  return positionAt(prior,after);
}
