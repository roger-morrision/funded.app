import bs58 from 'bs58';
import { PublicKey } from '@solana/web3.js';
import { buildTokenSettlementInstruction, decodeTokenClaimV3,
  deriveTokenClaimV3, deriveTokenLedgerV3, decodeTokenLedgerV3, deriveTokenAccountsV3 } from '../mint-router-v3-token.js';
import {claimAllocationWithinCarry} from '../allocation-remainder.js';

const address = value => typeof value === 'string' ? value : value?.pubkey?.toBase58?.()
  || value?.pubkey || value?.toBase58?.();
const quantity = value => /^(0|[1-9]\d*)$/.test(String(value)) ? BigInt(value) : null;

// A claim account alone does not prove which finalized transaction funded the
// category vault. Rebuild the exact settlement instruction and match its token
// balance delta before a paired source can contribute to a bonus window.
export async function loadFinalizedPairedBonusSettlement({ connection, signature, programId,
  mint, quoteMint, authority, feePayer, agency = true, transaction:providedTransaction }) {
  const transaction = providedTransaction || await connection.getTransaction(signature,
    { commitment:'finalized', maxSupportedTransactionVersion:0 });
  if (!transaction || transaction.meta?.err !== null || !Number.isSafeInteger(transaction.slot)
    || !Number.isSafeInteger(transaction.blockTime) || !transaction.transaction?.signatures?.includes(signature))
    throw new Error('Finalized paired bonus settlement transaction is unavailable.');
  const message = transaction.transaction.message;
  const staticKeys = (message.accountKeys || message.staticAccountKeys || []).map(address);
  const keys = [...staticKeys, ...(transaction.meta.loadedAddresses?.writable || []).map(address),
    ...(transaction.meta.loadedAddresses?.readonly || []).map(address)];
  const signers=staticKeys.slice(0,message.header?.numRequiredSignatures||0);
  let matching = null;
  for (const ix of message.instructions || message.compiledInstructions || []) {
    if (keys[ix.programIdIndex] !== new PublicKey(programId).toBase58()) continue;
    const data = typeof ix.data === 'string' ? Buffer.from(bs58.decode(ix.data)) : Buffer.from(ix.data || []);
    if (data.subarray(0, 8).toString('hex') !== '7e726b06ea0252de') continue;
    if (data.length !== 48 || matching) throw new Error('Paired bonus settlement instruction is ambiguous.');
    const claimId = data.subarray(8, 40);
    const amount = data.readBigUInt64LE(40);
    if(amount===0n)throw Error('Paired bonus settlement amount must be positive.');
    const accountKeys = (ix.accounts || ix.accountKeyIndexes || []).map(index => keys[index]);
    const signer=accountKeys[0];
    if (!signers.includes(signer) || authority && signer!==new PublicKey(authority).toBase58())
      throw new Error('Paired bonus settlement authority did not sign.');
    if(feePayer&&staticKeys[0]!==new PublicKey(feePayer).toBase58())
      throw Error('Paired bonus settlement fee payer differs from the trusted request.');
    const quoteAccount = await connection.getAccountInfo(new PublicKey(quoteMint), 'finalized');
    if (!quoteAccount) throw new Error('Paired bonus quote mint is unavailable.');
    const expected = buildTokenSettlementInstruction({ programId, mint, quoteMint,
      tokenProgram:quoteAccount.owner, authority:signer, claimId, amount, agency });
    if (accountKeys.length !== expected.keys.length
      || expected.keys.some((row, index) => row.pubkey.toBase58() !== accountKeys[index])) continue;
    const owned=deriveTokenAccountsV3(programId,mint,quoteMint,quoteAccount.owner);
    matching = { claimId, amount, vaultToken:expected.keys[11 + 5].pubkey.toBase58(),
      categoryTokens:expected.keys.slice(11).map(row=>row.pubkey.toBase58()),
      categoryOwners:owned.vaults.slice(0,agency?8:7).map(String),
      routerToken:owned.routerToken.toBase58(),routerOwner:owned.router.toBase58() };
  }
  if (!matching) throw new Error('Paired bonus settlement instruction is unavailable.');
  const claimAddress = deriveTokenClaimV3(programId, mint, quoteMint, matching.claimId);
  const claimAccount = await connection.getAccountInfo(claimAddress, 'finalized');
  if (!claimAccount?.owner.equals(new PublicKey(programId)))
    throw new Error('Paired bonus claim receipt is unavailable.');
  const claim = decodeTokenClaimV3(claimAccount.data);
  const bonusQuoteRaw = claim.categoryQuoteRaw[5];
  // The legacy claim layout records the first seven categories. Agency
  // category 7 is verified through its exact transaction balance delta.
  const tokenDelta = (account,owner) => {
    const accountIndex = keys.indexOf(account);
    const preRows=transaction.meta.preTokenBalances?.filter(row=>row.accountIndex===accountIndex)||[];
    const postRows=transaction.meta.postTokenBalances?.filter(row=>row.accountIndex===accountIndex)||[];
    const before = preRows[0], after=postRows[0];
    if (accountIndex < 0 || before?.mint !== new PublicKey(quoteMint).toBase58()
      || after?.mint !== before.mint || quantity(before.uiTokenAmount?.amount) === null
      || quantity(after.uiTokenAmount?.amount) === null || before.owner!==owner || after.owner!==owner
      ||preRows.length!==1||postRows.length!==1)
      throw new Error('Paired bonus vault token balance proof is unavailable.');
    return quantity(after.uiTokenAmount.amount) - quantity(before.uiTokenAmount.amount);
  };
  const credits=matching.categoryTokens.map((account,i)=>tokenDelta(account,matching.categoryOwners[i]));
  const allocated=credits.reduce((sum,n)=>sum+n,0n);
  const ledgerAccount=await connection.getAccountInfo(deriveTokenLedgerV3(programId,mint,quoteMint),'finalized');
  if(!ledgerAccount?.owner.equals(new PublicKey(programId)))throw Error('Paired token settlement ledger is unavailable.');
  const ledger=decodeTokenLedgerV3(ledgerAccount.data),paid=ledger.paid.reduce((s,n)=>s+n,0n),dust=ledger.settled-paid;
  if(ledger.mint!==new PublicKey(mint).toBase58()||ledger.quoteMint!==new PublicKey(quoteMint).toBase58()
    ||dust<0n||!ledger.carry&&dust!==0n||!agency&&ledger.paid[7]!==0n||ledger.carry&&(ledger.carry.remainder.some(n=>n<0n||n>=10_000_000n)
      ||!agency&&ledger.carry.remainder[7]!==0n
      ||ledger.carry.remainder.reduce((s,n)=>s+n,0n)!==dust*10_000_000n))
    throw Error('Paired token settlement carry ledger is inconsistent.');
  const agencyQuoteRaw = agency ? credits[7] : 0n;
  if (claim.claimId !== matching.claimId.toString('hex') || claim.mint !== new PublicKey(mint).toBase58()
    || claim.totalQuoteRaw !== matching.amount
    ||claim.categoryQuoteRaw.some((n,i)=>credits[i]!==n)||credits.some(n=>n<0n)
    ||(ledger.carry?!claimAllocationWithinCarry(allocated,matching.amount,agency?8:7):allocated!==matching.amount)
    ||tokenDelta(matching.routerToken,matching.routerOwner)!==-allocated)
    throw new Error('Paired bonus claim receipt conflicts with its settlement.');
  if (credits[5] !== bonusQuoteRaw)
    throw new Error('Paired bonus category vault lacks the exact finalized token credit.');
  return { signature, slot:transaction.slot, blockTime:transaction.blockTime,
    mint:new PublicKey(mint).toBase58(), quoteMint:new PublicKey(quoteMint).toBase58(),
    claimId:claim.claimId, grossQuoteRaw:String(matching.amount), bonusQuoteRaw:String(bonusQuoteRaw),
    allocatedQuoteRaw:String(allocated),routerDebitQuoteRaw:String(allocated),
    vaultToken:matching.vaultToken, balanceDeltaVerified:true };
}

export async function verifyStoredPairedBonusSettlement({connection,source,programId,cluster='devnet',
  loadSettlement=loadFinalizedPairedBonusSettlement}) {
  if (source?.programId!==programId || source.cluster!==cluster || source.payoutAsset!=='SOL'
    || source.sourceAsset!==source.quoteMint || source.balanceDeltaVerified!==true)
    throw new Error('Paired bonus source identity is invalid.');
  const proof=await loadSettlement({connection,signature:source.signature,programId,
    mint:source.mint,quoteMint:source.quoteMint,agency:true});
  for(const key of ['signature','slot','blockTime','mint','quoteMint','claimId',
    'grossQuoteRaw','bonusQuoteRaw','vaultToken','balanceDeltaVerified'])
    if(proof[key]!==source[key])throw new Error('Paired bonus source differs from finalized chain evidence.');
  for(const key of ['allocatedQuoteRaw','routerDebitQuoteRaw'])if(source[key]!==undefined&&proof[key]!==source[key])
    throw Error('Paired bonus source differs from finalized custody movement.');
  return proof;
}
