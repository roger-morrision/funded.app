import { createHash } from 'node:crypto';
import bs58 from 'bs58';
import { PublicKey } from '@solana/web3.js';
import { NATIVE_MINT, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from '@solana/spl-token';
import { PUMP_PROGRAM_ID } from '@pump-fun/pump-sdk';
import { PUMP_AMM_PROGRAM_ID, canonicalPumpPoolPda } from '@pump-fun/pump-swap-sdk';
import {readIndexedCommunityBase,CommunityFragmentObserverError} from './community-indexed-base.mjs';
import {communityBankEvidence} from './community-bank-evidence.mjs';

const TOKEN_ACCOUNT_MIN_SIZE = 165;
const MAX_REPLAY_SLOTS = 256;
const REPLAY_BLOCK_READ_CONCURRENCY = 4;
const MIGRATE_V2_DISCRIMINATOR = createHash('sha256').update('global:migrate_v2').digest().subarray(0, 8);
const CREATE_POOL_DISCRIMINATOR=createHash('sha256').update('global:create_pool').digest().subarray(0,8);
const QA_MEMO_PROGRAM = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');

function amount(value) {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) throw new Error('A token balance is missing its exact base-unit amount.');
  return BigInt(value);
}

function tokenAccount(pubkey, data, mint) {
  const bytes = Buffer.from(data || []);
  if (bytes.length < TOKEN_ACCOUNT_MIN_SIZE || bytes[108] === 0 || !new PublicKey(bytes.subarray(0, 32)).equals(mint)) {
    throw new Error('A holder token account has an invalid SPL layout or mint.');
  }
  return { account:new PublicKey(pubkey).toBase58(), wallet:new PublicKey(bytes.subarray(32, 64)).toBase58(), balance:bytes.readBigUInt64LE(64) };
}

function transactionKeys(transaction) {
  const message = transaction.transaction?.message;
  const raw = message?.accountKeys || message?.staticAccountKeys;
  if (!Array.isArray(raw)) throw new Error('Finalized transaction lacks account keys.');
  const keys = raw.map(value => new PublicKey(value.pubkey || value));
  const loaded = transaction.meta?.loadedAddresses;
  // Raw v0 messages have only static keys. Parsed messages already include
  // loaded addresses in accountKeys. Never guess an accountIndex target.
  if (!message.accountKeys && loaded) {
    keys.push(...(loaded.writable || []).map(value => new PublicKey(value)));
    keys.push(...(loaded.readonly || []).map(value => new PublicKey(value)));
  }
  return keys;
}

function instructionBytes(instruction) {
  if(typeof instruction.data==='string')return Buffer.from(bs58.decode(instruction.data));
  if(instruction.data instanceof Uint8Array)return Buffer.from(instruction.data);
  throw new Error('Unsupported compiled instruction data.');
}

export function verifyPumpMigrationTransaction({ transaction, launchMint }) {
  if (!transaction?.meta || transaction.meta.err || !Number.isSafeInteger(transaction.slot)
    || !Number.isSafeInteger(transaction.blockTime)) throw new Error('Finalized, successful migration receipt is required.');
  const launch = new PublicKey(launchMint), pool = canonicalPumpPoolPda(launch, NATIVE_MINT);
  const keys = transactionKeys(transaction);
  const instructions = transaction.transaction.message.instructions || transaction.transaction.message.compiledInstructions || [];
  const migration = instructions.find(instruction => {
    const program = keys[instruction.programIdIndex];
    if (!program?.equals(PUMP_PROGRAM_ID)) return false;
    try { return instructionBytes(instruction).subarray(0, 8).equals(MIGRATE_V2_DISCRIMINATOR); }
    catch { return false; }
  });
  const accounts=migration?.accounts || migration?.accountKeyIndexes;
  if (!migration || !(Array.isArray(accounts) || accounts instanceof Uint8Array)
    || !accounts.some(index => keys[index]?.equals(launch))
    || !accounts.some(index => keys[index]?.equals(pool))) {
    throw new Error('Receipt does not contain Pump migrate_v2 for this launch mint and canonical pool.');
  }
  // Pump accepts a repeated migrate_v2 as a successful no-op. Only the
  // migrate call that initializes the canonical pool establishes the cutoff.
  const group=transaction.meta.innerInstructions?.find(row=>row.index===instructions.indexOf(migration));
  const initialized=group?.instructions?.some(ix=>{
    if(!keys[ix.programIdIndex]?.equals(PUMP_AMM_PROGRAM_ID))return false;
    const a=ix.accounts||ix.accountKeyIndexes;
    try{return keys[a[0]]?.equals(pool)&&keys[a[3]]?.equals(launch)&&keys[a[4]]?.equals(NATIVE_MINT)
      &&instructionBytes(ix).subarray(0,8).equals(CREATE_POOL_DISCRIMINATOR);}catch{return false;}
  });
  if(!initialized)throw new Error('Migration did not initialize the canonical PumpSwap pool.');
  return { pool, slot:transaction.slot, blockTime:transaction.blockTime };
}

export function qaCommunityCutoffMemo({ launchMint, eligibilityMint }) {
  return `funded.community.qa-cutoff.v1:${new PublicKey(launchMint).toBase58()}:${new PublicKey(eligibilityMint).toBase58()}`;
}

export function verifyQaCommunityCutoffTransaction({ transaction, signature, launchMint, eligibilityMint, authority }) {
  if (!transaction?.meta || transaction.meta.err !== null
    || !Number.isSafeInteger(transaction.slot) || transaction.slot <= 0
    || !Number.isSafeInteger(transaction.blockTime) || transaction.blockTime <= 0
    || !transaction.transaction?.signatures?.includes(signature))
    throw new Error('A finalized, successful Devnet QA cutoff receipt is required.');
  const keys = transactionKeys(transaction);
  const message = transaction.transaction.message;
  const signer = new PublicKey(authority).toBase58();
  if (!keys.slice(0, message.header?.numRequiredSignatures || 0).some(key => key.toBase58() === signer))
    throw new Error('The configured QA cutoff authority did not sign the receipt.');
  const memo = qaCommunityCutoffMemo({ launchMint, eligibilityMint });
  const matching = (message.instructions || message.compiledInstructions || []).filter(instruction => {
    if (!keys[instruction.programIdIndex]?.equals(QA_MEMO_PROGRAM)) return false;
    try { return instructionBytes(instruction).toString('utf8') === memo; }
    catch { return false; }
  });
  if (matching.length !== 1) throw new Error('QA cutoff receipt lacks the exact launch and eligibility memo.');
  return { slot:transaction.slot, blockTime:transaction.blockTime };
}

function rowsFromTransaction(transaction, mint, side) {
  const balances = transaction.meta?.[side];
  if (!Array.isArray(balances)) throw new Error('Finalized block lacks complete token-balance metadata.');
  const keys = transactionKeys(transaction);
  const rows = new Map();
  for (const row of balances) {
    if (row.mint !== mint) continue;
    const rawKey = keys[row.accountIndex];
    if (!rawKey) throw new Error('Token balance refers to an unavailable or unresolved transaction account.');
    const account = rawKey.toBase58();
    const balance = amount(row.uiTokenAmount?.amount);
    if (!row.owner && balance > 0n) throw new Error('Positive historical token balance has no owner.');
    if (rows.has(account)) throw new Error('Duplicate token-balance entry in finalized transaction.');
    rows.set(account, { account, wallet:row.owner ? new PublicKey(row.owner).toBase58() : null, balance });
  }
  return rows;
}

function positive(rows) {
  return [...rows.values()].filter(row => row.balance > 0n);
}

function sum(rows) {
  return positive(rows).reduce((total, row) => total + row.balance, 0n);
}

// Supply can shrink after the cutoff even with mint authority disabled. Only
// restore decreases proven by successful SPL burn instructions in this receipt.
function verifiedBurnedSupply(transaction, mint) {
  if (transaction.meta?.err) return 0n;
  const keys = transactionKeys(transaction);
  const message = transaction.transaction.message;
  const instructions = [...(message.instructions || message.compiledInstructions || []),
    ...(transaction.meta?.innerInstructions || []).flatMap(group => group.instructions || [])];
  return instructions.reduce((total, instruction) => {
    const program = instruction.programId ? new PublicKey(instruction.programId) : keys[instruction.programIdIndex];
    if (!program || ![TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID].some(key => key.equals(program))) return total;
    if (instruction.parsed) {
      const { type, info } = instruction.parsed;
      if (!['burn', 'burnChecked'].includes(type) || info?.mint !== mint) return total;
      return total + amount(type === 'burn' ? info.amount : info.tokenAmount?.amount);
    }
    const data = instructionBytes(instruction), accounts = instruction.accounts || instruction.accountKeyIndexes;
    if (![8, 15].includes(data[0]) || data.length !== (data[0] === 8 ? 9 : 10)
      || !keys[accounts?.[1]]?.equals(new PublicKey(mint))) return total;
    return total + data.readBigUInt64LE(1);
  }, 0n);
}

async function completeFinalizedBase(connection, mintKey,retainEvidence=false,onProgress) {
  const mintAddress = mintKey.toBase58();
  try {
    const indexed=await readIndexedCommunityBase({connection,mintKey,retainEvidence,onProgress});
    if(indexed)return indexed;
  } catch(error) {
    if(error instanceof CommunityFragmentObserverError)throw error;
    if(/mint authority/.test(String(error?.message||error)))throw error;
    if(onProgress)await onProgress({phase:'indexed-base-fallback',error});
    // Standard RPCs can lack this index. The existing atomic paths below
    // remain available; every successful path still proves full supply.
  }
  // For a small holder set, one atomic account read is enough. Completeness
  // follows from the fixed mint supply, not from a top-20 assumption.
  try {
    const largest = await connection.getTokenLargestAccounts(mintKey, 'finalized');
    const addresses = [...new Map((largest.value || []).map(row => [row.address.toBase58(), row.address])).values()];
    if (addresses.length && addresses.length <= 20) {
      const batch = await connection.getMultipleAccountsInfoAndContext([mintKey, ...addresses], { commitment:'finalized', minContextSlot:largest.context.slot });
      const mintInfo = batch.value[0];
      if (!mintInfo || (!mintInfo.owner.equals(TOKEN_PROGRAM_ID) && !mintInfo.owner.equals(TOKEN_2022_PROGRAM_ID))
        || mintInfo.data.length < 82 || mintInfo.data.readUInt32LE(0) !== 0) throw new Error('Eligibility mint must have disabled mint authority.');
      const supply = mintInfo.data.readBigUInt64LE(36);
      const accounts = batch.value.slice(1).map((row, index) => {
        if (!row?.owner.equals(mintInfo.owner)) throw new Error('Largest token account is missing or has the wrong owner program.');
        return tokenAccount(addresses[index], row.data, mintKey);
      });
      if (accounts.reduce((total, row) => total + row.balance, 0n) === supply) {
        return { slot:batch.context.slot, accounts, supply,...(retainEvidence?{bankEvidence:communityBankEvidence({source:'largest-atomic-bank',
          slot:batch.context.slot,context:batch.context,mintKey,mintInfo,addresses,infos:batch.value.slice(1),sameBank:true})}:{}) };
      }
    }
  } catch (error) {
    // A failed bounded read may still be served by the complete program index.
    if (/mint authority/.test(String(error?.message || error))) throw error;
    if(onProgress)await onProgress({phase:'largest-base-fallback',error});
  }
  if(onProgress)await onProgress({phase:'split-bank-fallback'});
  const mintInfo = await connection.getAccountInfo(mintKey, 'finalized');
  if (!mintInfo || (!mintInfo.owner.equals(TOKEN_PROGRAM_ID) && !mintInfo.owner.equals(TOKEN_2022_PROGRAM_ID))
    || mintInfo.data.length < 82 || mintInfo.data.readUInt32LE(0) !== 0) {
    throw new Error('Eligibility mint must be a supported fixed-supply SPL mint with disabled mint authority.');
  }
  const supply = mintInfo.data.readBigUInt64LE(36);
  const listed = await connection.getProgramAccounts(mintInfo.owner, { commitment:'finalized', withContext:true,
    filters:[{ memcmp:{ offset:0, bytes:mintAddress } }] });
  if (!Number.isSafeInteger(listed?.context?.slot) || !Array.isArray(listed.value)) throw new Error('RPC did not return an atomic finalized token-account context.');
  const accounts = listed.value.map(row => tokenAccount(row.pubkey, row.account.data, mintKey));
  if (accounts.reduce((total, row) => total + row.balance, 0n) !== supply) {
    throw new Error('Atomic token-account base does not cover the full fixed supply.');
  }
  return { slot:listed.context.slot, accounts, supply,...(retainEvidence?{bankEvidence:communityBankEvidence({source:'split-mint-program-list',
    slot:listed.context.slot,context:listed.context,mintKey,mintInfo,addresses:listed.value.map(row=>row.pubkey),infos:listed.value.map(row=>row.account),sameBank:false})}:{}) };
}

// A current RPC account read is never presented as a historical snapshot. Every
// produced block after the migration must be available so its token changes can
// be undone in reverse transaction order.
export function reverseReplayCommunitySnapshot({ mint, migrationSlot, migrationBlockTime, baseSlot, baseAccounts, supplyBaseUnits, blockSlots, blocks }) {
  const mintKey = new PublicKey(mint).toBase58();
  if (!Number.isSafeInteger(migrationSlot) || migrationSlot <= 0 || !Number.isSafeInteger(migrationBlockTime) || migrationBlockTime <= 0
    || !Number.isSafeInteger(baseSlot) || baseSlot < migrationSlot || baseSlot - migrationSlot > MAX_REPLAY_SLOTS) {
    throw new Error('Migration-to-base replay exceeds the verified bounded slot range.');
  }
  let supply = amount(String(supplyBaseUnits));
  if (supply <= 0n) throw new Error('Eligibility mint has no positive supply.');
  const ledger = new Map();
  for (const row of baseAccounts || []) {
    const account = new PublicKey(row.account).toBase58();
    if (ledger.has(account)) throw new Error('Duplicate base token account.');
    ledger.set(account, { account, wallet:new PublicKey(row.wallet).toBase58(), balance:amount(String(row.balance)) });
  }
  if (sum(ledger) !== supply) throw new Error('Base token accounts do not cover the full eligibility supply.');
  const orderedSlots = [...(blockSlots || [])];
  if (orderedSlots.some((slot, index) => !Number.isSafeInteger(slot) || slot <= migrationSlot || slot > baseSlot
    || (index && slot <= orderedSlots[index - 1]))) throw new Error('Finalized block slot list is invalid.');
  if ((orderedSlots.at(-1) ?? migrationSlot) !== baseSlot) {
    throw new Error('Finalized replay history is incomplete: the holder base slot is missing.');
  }
  if (!blocks || orderedSlots.some(slot => !blocks.has(slot))) throw new Error('At least one finalized replay block is missing.');
  for (let blockIndex = orderedSlots.length - 1; blockIndex >= 0; blockIndex -= 1) {
    const slot = orderedSlots[blockIndex], block = blocks.get(slot);
    if (!Array.isArray(block?.transactions)) throw new Error(`Finalized block ${slot} lacks complete transactions.`);
    // Skipped slots are valid, but every produced parent back to the cutoff must be present.
    const previousSlot = blockIndex === 0 ? migrationSlot : orderedSlots[blockIndex - 1];
    if (block.parentSlot !== previousSlot) {
      throw new Error(`Finalized replay history is incomplete: block ${slot} does not link to slot ${previousSlot}.`);
    }
    for (let txIndex = block.transactions.length - 1; txIndex >= 0; txIndex -= 1) {
      const tx = block.transactions[txIndex];
      const post = rowsFromTransaction(tx, mintKey, 'postTokenBalances');
      const pre = rowsFromTransaction(tx, mintKey, 'preTokenBalances');
      const decrease = sum(pre) - sum(post);
      if (decrease < 0n || decrease !== verifiedBurnedSupply(tx, mintKey))
        throw new Error('Historical supply change does not match a verified SPL burn.');
      supply += decrease;
      for (const account of new Set([...post.keys(), ...pre.keys()])) {
        const expectedPost = post.get(account), observed = ledger.get(account);
        if ((expectedPost?.balance || 0n) !== (observed?.balance || 0n)
          || (expectedPost?.balance > 0n && expectedPost.wallet !== observed?.wallet)) {
          throw new Error(`Token replay diverged at slot ${slot}, transaction ${txIndex}, account ${account}.`);
        }
        const before = pre.get(account);
        if (before?.balance > 0n) ledger.set(account, before);
        else ledger.delete(account);
      }
    }
  }
  if (sum(ledger) !== supply) throw new Error('Historical token balances do not cover the fixed eligibility supply.');
  const byWallet = new Map();
  for (const row of positive(ledger)) byWallet.set(row.wallet, (byWallet.get(row.wallet) || 0n) + row.balance);
  const accounts = [...byWallet].sort(([a], [b]) => a.localeCompare(b)).map(([wallet, balance]) => ({ wallet, balance:String(balance) }));
  return { mint:mintKey, slot:migrationSlot, blockTime:migrationBlockTime, finalized:true,
    coverage:'finalized-exact-slot-v1', source:'complete-finalized-base-plus-reverse-block-replay-v1',
    baseSlot, replayedBlocks:orderedSlots.length, supplyBaseUnits:String(supply), accounts };
}

export async function captureExactCommunitySnapshot({ connection, mint, launchMint, migrationSignature, maxReplaySlots = MAX_REPLAY_SLOTS, onEvidence, onBase, onBlock, onProgress }) {
  const mintKey = new PublicKey(mint), mintAddress = mintKey.toBase58(), launchKey = new PublicKey(launchMint);
  if(typeof migrationSignature!=='string'||!migrationSignature.trim()
    ||!Number.isSafeInteger(maxReplaySlots)||maxReplaySlots<=0)throw new Error('A migration signature and positive bounded replay range are required.');
  for(const callback of [onBase,onBlock,onProgress])if(callback!==undefined&&typeof callback!=='function')throw new Error('Original capture hooks must be functions.');
  // Freeze the earliest complete bank while independent migration checks run.
  // Settle failures immediately, and drain the prefetch on every failure so
  // the prepare job's in-flight guard cannot release with bank reads running.
  const earlyBase=completeFinalizedBase(connection,mintKey,Boolean(onEvidence||onBase),onProgress)
    .then(async base=>{
      if(onBase)await onBase({mint:mintAddress,migrationSignature,baseSlot:base.slot,baseAccounts:base.accounts,
        supplyBaseUnits:String(base.supply),bankEvidence:base.bankEvidence});
      if(onProgress)await onProgress({phase:'base-frozen',baseSlot:base.slot});
      return{ok:true,base};
    }).catch(error=>({ok:false,error}));
  try {
    if(onProgress)await onProgress({phase:'migration-read-start'});
    const transaction = await connection.getTransaction(migrationSignature, { commitment:'finalized', maxSupportedTransactionVersion:1 });
    const { pool } = verifyPumpMigrationTransaction({ transaction, launchMint:launchKey });
    if(onProgress)await onProgress({phase:'migration-verified',migrationSlot:transaction.slot,migrationBlockTime:transaction.blockTime,
      migrationTransaction:transaction,migrationMessageBase64:typeof transaction.transaction?.message?.serialize==='function'?Buffer.from(transaction.transaction.message.serialize()).toString('base64'):null});
    const poolInfo = await connection.getAccountInfo(pool, 'finalized');
    if (!poolInfo?.owner.equals(PUMP_AMM_PROGRAM_ID)) throw new Error('Canonical migrated pool is unavailable or has the wrong owner.');
    const migrationStatus=onEvidence?await connection.getSignatureStatuses([migrationSignature],{searchTransactionHistory:true}):null;
    if(onProgress)await onProgress({phase:'migration-status-read',migrationStatus});
    return await captureAtFinalizedSlot({ connection, mintKey, mintAddress, transaction, maxReplaySlots, onEvidence,migrationStatus,earlyBase,onBlock,onProgress });
  } catch(error) {
    await earlyBase;
    throw error;
  }
}

export async function captureQaCommunitySnapshot({ connection, mint, launchMint, migrationSignature,
  qaAuthority, maxReplaySlots = MAX_REPLAY_SLOTS }) {
  const mintKey = new PublicKey(mint), mintAddress = mintKey.toBase58();
  const transaction = await connection.getTransaction(migrationSignature, { commitment:'finalized', maxSupportedTransactionVersion:1 });
  verifyQaCommunityCutoffTransaction({ transaction, signature:migrationSignature,
    launchMint, eligibilityMint:mintKey, authority:qaAuthority });
  return captureAtFinalizedSlot({ connection, mintKey, mintAddress, transaction, maxReplaySlots });
}

async function finalizedReplayBlocks({connection,slots,migrationSlot,baseSlot,onBlock,onProgress}){
  if(slots.some((slot,index)=>!Number.isSafeInteger(slot)||slot<=migrationSlot||slot>baseSlot
    ||index>0&&slot<=slots[index-1]))throw new Error('Finalized block slot list is invalid.');
  if((slots.at(-1)??migrationSlot)!==baseSlot)throw new Error('Finalized replay history is incomplete: the holder base slot is missing.');
  const values=new Array(slots.length);let next=0,failed=false,firstError;
  async function worker(){
    while(!failed&&next<slots.length){
      const index=next++,slot=slots[index];
      try{
        const block=await connection.getParsedBlock(slot,{commitment:'finalized',transactionDetails:'full',rewards:false,maxSupportedTransactionVersion:1});
        if(!block)throw new Error(`Finalized block ${slot} is unavailable.`);
        if(onBlock)await onBlock({slot,block,migrationSlot,baseSlot});
        values[index]=block;
        if(onProgress)await onProgress({phase:'block-retained',slot,migrationSlot,baseSlot});
      }catch(error){if(!failed){failed=true;firstError=error;}}
    }
  }
  // Keep the preparation owned until every already-started read drains. A
  // missing block stops queued reads and can never publish partial evidence.
  await Promise.allSettled(Array.from({length:Math.min(REPLAY_BLOCK_READ_CONCURRENCY,slots.length)},worker));
  if(failed)throw firstError;
  // Completion order must not alter reverse replay or retained archive bytes.
  return new Map(slots.map((slot,index)=>[slot,values[index]]));
}

async function captureAtFinalizedSlot({ connection, mintKey, mintAddress, transaction, maxReplaySlots, onEvidence,migrationStatus,earlyBase,onBlock,onProgress }) {
  const migrationSlot = transaction.slot;
  const finalizedTip = await connection.getSlot('finalized');
  if (finalizedTip < migrationSlot || finalizedTip - migrationSlot > Math.min(maxReplaySlots, MAX_REPLAY_SLOTS)) {
    throw new Error('Migration is outside the bounded historical replay window; an archival exact-slot snapshot is required.');
  }
  const prefetched=earlyBase?await earlyBase:null;
  if(prefetched&&!prefetched.ok)throw prefetched.error;
  const base = prefetched?prefetched.base:await completeFinalizedBase(connection, mintKey,Boolean(onEvidence));
  const baseSlot = base.slot;
  if (baseSlot < migrationSlot || baseSlot - migrationSlot > Math.min(maxReplaySlots, MAX_REPLAY_SLOTS)) {
    throw new Error('Migration is outside the bounded historical replay window; an archival exact-slot snapshot is required.');
  }
  const listedSlots = baseSlot === migrationSlot ? [] : await connection.getBlocks(migrationSlot + 1, baseSlot, 'finalized');
  if (!Array.isArray(listedSlots)) throw new Error('Finalized block list is unavailable.');
  const slots=[...listedSlots];if(onProgress)await onProgress({phase:'replay-start',migrationSlot,baseSlot,slots});
  const blocks=await finalizedReplayBlocks({connection,slots,migrationSlot,baseSlot,onBlock,onProgress});
  const input = { mint:mintAddress, migrationSlot, migrationBlockTime:transaction.blockTime,
    baseSlot, baseAccounts:base.accounts, supplyBaseUnits:String(base.supply), blockSlots:slots, blocks };
  const snapshot = reverseReplayCommunitySnapshot(input);
  if(onProgress)await onProgress({phase:'replay-verified',migrationSlot,baseSlot});
  // An auditor can retain the complete replay inputs without expanding the live ledger.
  if (onEvidence) await onEvidence({ version:1, ...input, blocks:[...blocks],bankEvidence:base.bankEvidence,migrationTransaction:transaction,migrationStatus,
    migrationMessageBase64:typeof transaction.transaction?.message?.serialize==='function'?Buffer.from(transaction.transaction.message.serialize()).toString('base64'):null },snapshot);
  return snapshot;
}
