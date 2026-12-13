import { createHash } from 'node:crypto';
import bs58 from 'bs58';
import { PublicKey } from '@solana/web3.js';
import { PUMP_AMM_PROGRAM_ID } from '@pump-fun/pump-swap-sdk';
import { deriveMintPolicyV3 } from '../mint-router-v3.js';
import { loadFinalizedV3Buyback } from './v3-buyback-proof.mjs';
import {isDeletedDevnetMint} from './deleted-devnet-mints.mjs';
import {PUMP_PROGRAM_ID,CURVE_BUY} from './v3-buyback-curve.mjs';
import {priceConfigAddress} from './buyback-price-signer.mjs';
import {configuredDevnetProgram} from '../configured-devnet-program.js';
import {trackProcessOperation} from './process-lifecycle.mjs';

const receiptDiscriminator = createHash('sha256').update('account:MintBuybackV3').digest().subarray(0, 8);
const policyDiscriminator = Buffer.from('25d0c7eca736c38f', 'hex');
const instructionDiscriminator = createHash('sha256').update('global:buyback_mint_v3').digest().subarray(0, 8);
const pumpBuyDiscriminator = Buffer.from([102, 6, 61, 18, 1, 218, 235, 234]);

// This is display-only discovery. A cleared application ledger cannot use an
// old receipt to authorize an automatic buyback or reduce a new fee budget.
export async function latestUnindexedV3Burn({ connection, programId,
  indexedSignatures = new Set(), indexedReceipts = new Set(), verifyBurn = loadFinalizedV3Buyback, signal }) {
  signal?.throwIfAborted();
  if (typeof connection.getProgramAccounts !== 'function'
    || typeof connection.getSignaturesForAddress !== 'function') return null;
  const program = new PublicKey(programId);
  const configured=Boolean(configuredDevnetProgram('devnet',program));
  const expectedDiscriminator=configured?createHash('sha256').update('global:buyback_configured_mint_v3').digest().subarray(0,8):instructionDiscriminator;
  const accounts = await connection.getProgramAccounts(program, {
    commitment:'finalized', filters:[{ dataSize:160 }],
  });
  signal?.throwIfAborted();
  const candidates = accounts.flatMap(({ pubkey, account }) => {
    const data = Buffer.from(account.data || []);
    if (!account.owner?.equals(program) || data.length !== 160
      || !data.subarray(0, 8).equals(receiptDiscriminator)) return [];
    const mint = new PublicKey(data.subarray(40, 72));
    if (isDeletedDevnetMint(mint.toBase58())) return [];
    const id = data.subarray(8, 40);
    const expected = PublicKey.findProgramAddressSync([
      Buffer.from('mint-buyback-v3'), mint.toBuffer(), id,
    ], program)[0];
    if (!pubkey.equals(expected)) return [];
    return [{ pubkey, mint, id, createdAt:data.readBigInt64LE(152) }];
  }).sort((a, b) => a.createdAt === b.createdAt ? 0 : a.createdAt > b.createdAt ? -1 : 1);
  // Refuse an unbounded chain scan on a public page. Existing app receipts
  // remain available even when the display-only history is too large.
  if (candidates.length > 100) throw new Error('Burn history exceeds the bounded discovery limit.');
  for (const candidate of candidates) {
    const { pubkey, mint, id } = candidate;
    // The dashboard supplies only receipts with an existing finalized burn
    // proof. Rediscovering those signatures adds RPC work to every custody scan.
    if (indexedReceipts.has(pubkey.toBase58())) continue;
    const policyAddress = deriveMintPolicyV3(program, mint).address;
    const [policyAccount, signatures] = await Promise.all([
      trackProcessOperation('buyback-history-policy',()=>connection.getAccountInfo(policyAddress, 'finalized')),
      trackProcessOperation('buyback-history-signatures',()=>connection.getSignaturesForAddress(pubkey, { limit:3 }, 'finalized')),
    ]);
    signal?.throwIfAborted();
    const policy = Buffer.from(policyAccount?.data || []);
    if (!policyAccount?.owner?.equals(program) || policy.length !== 249
      || !policy.subarray(0, 8).equals(policyDiscriminator)
      || !policy.subarray(8, 40).equals(mint.toBuffer())) continue;
    const creator = new PublicKey(policy.subarray(40, 72));
    const initialAuthority = new PublicKey(policy.subarray(72, 104));
    for (const row of signatures || []) {
      if (row.err || row.confirmationStatus !== 'finalized'
        || indexedSignatures.has(row.signature)) continue;
      const tx = await connection.getTransaction(row.signature, {
        commitment:'finalized', maxSupportedTransactionVersion:1,
      });
      signal?.throwIfAborted();
      if (!tx || tx.meta?.err !== null) continue;
      const message = tx.transaction?.message;
      const keys = [...(message?.accountKeys || message?.staticAccountKeys || []),
        ...(tx.meta.loadedAddresses?.writable || []),
        ...(tx.meta.loadedAddresses?.readonly || [])].map(key => new PublicKey(key));
      for (const ix of message?.instructions || message?.compiledInstructions || []) {
        if (!keys[ix.programIdIndex]?.equals(program)) continue;
        const data = typeof ix.data === 'string'
          ? Buffer.from(bs58.decode(ix.data)) : Buffer.from(ix.data || []);
        const indices = ix.accounts || ix.accountKeyIndexes || [];
        const accounts = indices.map(index => keys[index]);
        if (data.length !== (configured?72:64) || !data.subarray(0, 8).equals(expectedDiscriminator)
          || !data.subarray(8, 40).equals(id) || accounts.length < 34
          || !accounts[1]?.equals(creator) || !accounts[2]?.equals(mint)
          || !accounts[10]?.equals(pubkey)) continue;
        const curve=accounts[14]?.equals(PUMP_PROGRAM_ID);
        if(!curve&&!accounts[14]?.equals(PUMP_AMM_PROGRAM_ID))continue;
        const priceSigner=accounts[16]?.equals(priceConfigAddress(program))?accounts[17]:null;
        const curveData=Buffer.alloc(25);CURVE_BUY.copy(curveData);
        data.copy(curveData,8,48,56);data.copy(curveData,16,40,48);
        const pumpBuyInstruction = { programId:curve?PUMP_PROGRAM_ID:PUMP_AMM_PROGRAM_ID,
          data:curve?curveData:pumpBuyDiscriminator,
          keys:accounts.slice(priceSigner?18:16,configured?-1:undefined).map(key => ({ pubkey:key, isSigner:false, isWritable:false })) };
        const proof = await verifyBurn({ connection, signature:row.signature,
          programId:program, sourceMint:mint, creator, initialAuthority,
          authority:accounts[0], baseTokenProgram:accounts[11], buybackId:id,priceSigner,
          spendableQuoteIn:data.readBigUInt64LE(40),
          minBaseAmountOut:data.readBigUInt64LE(48),
          maxTotalDebit:data.readBigUInt64LE(56), pumpBuyInstruction, split:null });
        signal?.throwIfAborted();
        if (proof?.finalized && proof.receipt === pubkey.toBase58())
          return { ...proof, source:'onchain-unindexed' };
      }
    }
  }
  return null;
}
