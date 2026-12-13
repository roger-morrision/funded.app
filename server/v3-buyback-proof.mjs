import {buybackVaultSpend} from './buyback-balance-proof.mjs';
import {readRichAssets} from '../rich-assets.js';
import {decodeBuybackRequest} from './price-signer-review.mjs';
import { createHash } from 'node:crypto';
import bs58 from 'bs58';
import { ComputeBudgetProgram, PublicKey } from '@solana/web3.js';
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from '@solana/spl-token';
import { PUMP_AMM_PROGRAM_ID } from '@pump-fun/pump-swap-sdk';
import { verifyMintPolicyV3Account } from '../mint-router-v3.js';
import {agencyDiscriminator} from '../agency-mint-router-v3.js';
import {v3BuybackFeeSetup} from './v3-buyback-setup.mjs';
import { buildV3BuybackInstruction } from './v3-buyback-instruction.mjs';
import {assertRpcNetwork,SOLANA_GENESIS} from '../solana-network.js';
import {isCurveBuy,PUMP_PROGRAM_ID,CURVE_BUY} from './v3-buyback-curve.mjs';
import {verifyConfiguredDevnet} from './configured-devnet-interface.mjs';
import {configuredDevnetProgram} from '../configured-devnet-program.js';
import {trackProcessOperation} from './process-lifecycle.mjs';

const discriminator = name => createHash('sha256').update(name).digest().subarray(0, 8);
const address = value => typeof value === 'string' ? value : value?.toBase58?.() || '';
const bytes = value => typeof value === 'string' ? Buffer.from(bs58.decode(value)) : Buffer.from(value || []);

// A successful transaction signature alone cannot establish a token burn.
// The finality proof binds the donation-adjusted vault debit, exact-quote CPI,
// token burn CPI, immutable router receipt, and current policy budget.
export async function loadFinalizedV3Buyback({ connection, signature, programId, cluster='devnet',
  sourceMint, creator, initialAuthority, authority, baseTokenProgram, priceSigner,
  buybackId, spendableQuoteIn, minBaseAmountOut, maxTotalDebit,
  pumpBuyInstruction, split,agencyPolicy=split?.agencyPercent!==undefined,agencyExecution=null,curveCreatorVaultRentLamports=null,
  verifyPolicy = verifyMintPolicyV3Account,configuredDevnet=null }) {
  try {
    if(configuredDevnet){
      if(cluster!=='devnet')return null;
      await verifyConfiguredDevnet(connection,configuredDevnet,programId);
    }
    const tx = await connection.getTransaction(signature, {
      commitment:'finalized', maxSupportedTransactionVersion:1 });
    if (!tx || tx.meta?.err !== null || !Number.isSafeInteger(tx.slot)
      || tx.slot <= 0 || !tx.transaction?.signatures?.includes(signature)) return null;
    const message = tx.transaction.message;
    const staticKeys = (message.accountKeys || message.staticAccountKeys || []).map(address);
    const keys = [...staticKeys, ...(tx.meta.loadedAddresses?.writable || []).map(address),
      ...(tx.meta.loadedAddresses?.readonly || []).map(address)];
    const signers = staticKeys.slice(0, message.header?.numRequiredSignatures || 0);
    if (!signers.includes(new PublicKey(authority).toBase58())) return null;
    if(priceSigner && (String(priceSigner)===String(authority)||!signers.includes(String(priceSigner))))return null;
    const instructions = message.instructions || message.compiledInstructions || [];
    let richAssets=null;
    if(cluster==='mainnet-beta'||configuredDevnet||configuredDevnetProgram(cluster,programId)){
      await assertRpcNetwork(connection,cluster);
      const router=instructions.filter(ix=>keys[ix.programIdIndex]===String(new PublicKey(programId)));
      if(router.length!==1)return null;
      const args=decodeBuybackRequest(bytes(router[0].data));
      if(!args.configured)return null;
      richAssets=await readRichAssets(connection,programId,{revision:args.assetsRevision});
    }
    const expected = buildV3BuybackInstruction({ cluster, programId, sourceMint,
      creator, authority, baseTokenProgram, priceSigner, buybackId, spendableQuoteIn,
      minBaseAmountOut, maxTotalDebit, pumpBuyInstruction,agencyPolicy,agencyExecution,richAssets,configuredDevnet });
    if(cluster==='mainnet-beta')await assertRpcNetwork(connection,cluster);
    const {boughtMint,pool}=expected;
    const curve=isCurveBuy(pumpBuyInstruction);
    const category=expected.category??6;

    let routerIndex = -1,setupIndex=0;
    // Older/discovered receipts have no local setup field. Infer only an exact
    // bounded authority -> canonical Pump creator-vault transfer from the tx.
    let curveRent=curveCreatorVaultRentLamports;
    if(curve&&curveRent==null){
      curveRent='0';
      for(const instruction of instructions){
        const raw=bytes(instruction.data),indices=instruction.accounts||instruction.accountKeyIndexes||[];
        if(keys[instruction.programIdIndex]==='11111111111111111111111111111111'
          &&raw.length===12&&raw.readUInt32LE(0)===2&&indices.length===2
          &&keys[indices[0]]===String(authority)&&keys[indices[1]]===String(pumpBuyInstruction.keys[9].pubkey)){
          if(curveRent!=='0')return null;
          curveRent=String(raw.readBigUInt64LE(4));
        }
      }
    }
    // Finalized receipts may predate the canonical base-ATA setup. Match one
    // complete known sequence; never mix or accept a partial setup prefix.
    let setupCandidates=[v3BuybackFeeSetup({pumpBuyInstruction,authority,curveCreatorVaultRentLamports:curveRent||'0'}),
      ...(!curve?[v3BuybackFeeSetup({pumpBuyInstruction,authority,includeBaseAccount:false})]:[])];
    for (let index = 0; index < instructions.length; index++) {
      const ix = instructions[index];
      if (keys[ix.programIdIndex] === ComputeBudgetProgram.programId.toBase58()) continue;
      if(keys[ix.programIdIndex]!==new PublicKey(programId).toBase58()){
        if(routerIndex!==-1)return null;
        const ixKeys=ix.accounts||ix.accountKeyIndexes||[];
        setupCandidates=setupCandidates.filter(sequence=>{
          const allowed=sequence[setupIndex];
          return allowed&&keys[ix.programIdIndex]===allowed.programId.toBase58()
            &&bytes(ix.data).equals(Buffer.from(allowed.data))&&ixKeys.length===allowed.keys.length
            &&allowed.keys.every((entry,offset)=>keys[ixKeys[offset]]===entry.pubkey.toBase58());
        });
        if(!setupCandidates.length)return null;
        setupIndex++;
        continue;
      }
      if (routerIndex !== -1 || keys[ix.programIdIndex] !== new PublicKey(programId).toBase58())
        return null;
      const ixKeys = ix.accounts || ix.accountKeyIndexes || [];
      if (!bytes(ix.data).equals(expected.instruction.data)
        || ixKeys.length !== expected.instruction.keys.length
        || expected.instruction.keys.some((entry, offset) =>
          keys[ixKeys[offset]] !== entry.pubkey.toBase58())) return null;
      routerIndex = index;
    }
    if (routerIndex < 0||((setupIndex>0||curve)&&!setupCandidates.some(sequence=>sequence.length===setupIndex))) return null;
    const inner = tx.meta.innerInstructions?.find(group => group.index === routerIndex)?.instructions || [];
    let pumpSeen = false, burnSeen = false, quoteClosed = false;
    for (const ix of inner) {
      const program = keys[ix.programIdIndex];
      const data = bytes(ix.data);
      const accounts = (ix.accounts || ix.accountKeyIndexes || []).map(index => keys[index]);
      if(program===TOKEN_PROGRAM_ID.toBase58()&&data.length===1&&data[0]===9
        &&accounts[0]===expected.quoteAta.toBase58()&&accounts[1]===expected.vault.toBase58()
        &&accounts[2]===expected.vault.toBase58())quoteClosed=true;
      if (curve&&program===PUMP_PROGRAM_ID.toBase58()
        &&data.length===25&&data[24]===0&&data.subarray(0,8).equals(CURVE_BUY)
        &&data.readBigUInt64LE(8)===BigInt(minBaseAmountOut)
        &&data.readBigUInt64LE(16)===BigInt(spendableQuoteIn)
        &&accounts[2]===boughtMint.toBase58()&&accounts[3]===pool.toBase58()
        &&accounts[5]===expected.fundedAta.toBase58()&&accounts[6]===expected.vault.toBase58())pumpSeen=true;
      if (!curve&&program === PUMP_AMM_PROGRAM_ID.toBase58()
        && data.length === 25 && data[24] === 0
        && data.subarray(0, 8).equals(Buffer.from([198, 46, 21, 82, 180, 217, 232, 112]))
        && data.readBigUInt64LE(8) === BigInt(spendableQuoteIn)
        && data.readBigUInt64LE(16) === BigInt(minBaseAmountOut)
        && accounts[0] === pool.toBase58()
        && accounts[1] === expected.vault.toBase58()) pumpSeen = true;
      if (program === new PublicKey(baseTokenProgram).toBase58()
        && (program === TOKEN_PROGRAM_ID.toBase58()
          || program === TOKEN_2022_PROGRAM_ID.toBase58())
        && data[0] === 15 && data.length === 10
        && accounts[0] === expected.fundedAta.toBase58()
        && accounts[1] === boughtMint.toBase58()
        && accounts[2] === expected.vault.toBase58()) burnSeen = data.readBigUInt64LE(1);
    }
    if (!pumpSeen || typeof burnSeen !== 'bigint' || burnSeen < BigInt(minBaseAmountOut)) return null;
    const vaultIndex = keys.indexOf(expected.vault.toBase58());
    const before = tx.meta.preBalances?.[vaultIndex], after = tx.meta.postBalances?.[vaultIndex];
    const quoteIndex=keys.indexOf(expected.quoteAta.toBase58());
    const spent=buybackVaultSpend({before,after,curve,quoteClosed,
      quoteBefore:tx.meta.preBalances?.[quoteIndex],quoteAfter:tx.meta.postBalances?.[quoteIndex]});
    if(vaultIndex<0||spent===null||spent>BigInt(maxTotalDebit))return null;
    const [receiptInfo, policy] = await Promise.all([
      trackProcessOperation('buyback-proof-receipt',()=>connection.getAccountInfo(expected.receipt, 'finalized')),
      trackProcessOperation('buyback-proof-policy',()=>verifyPolicy({ connection, programId, mint:sourceMint, creator,
        initialAuthority, split })),
    ]);
    const row = Buffer.from(receiptInfo?.data || []);
    if (!receiptInfo?.owner?.equals(new PublicKey(programId)) || row.length !== (agencyPolicy?209:160)
      || !row.subarray(0, 8).equals(agencyPolicy?agencyDiscriminator('AgencyBuybackV3'):discriminator('account:MintBuybackV3'))
      || !row.subarray(8, 40).equals(expected.buybackId)
      || !row.subarray(40, 72).equals(new PublicKey(sourceMint).toBuffer())
      || !row.subarray(72, 104).equals(boughtMint.toBuffer())
      || !row.subarray(104, 136).equals(pool.toBuffer())
      || row.readBigUInt64LE(136) !== spent
      || row.readBigUInt64LE(144) !== burnSeen
      || !policy?.verified || policy.withdrawnLamports[category] < spent
      || agencyPolicy&&(!policy.agencyPolicy||row[160]!==expected.agent)) return null;
    if(agencyExecution&&(row.readBigUInt64LE(161)!==BigInt(agencyExecution.observationSlot)
      ||row.readBigUInt64LE(169)!==BigInt(agencyExecution.marketCapUsdMicros)
      ||!row.subarray(177,209).equals(Buffer.from(agencyExecution.observationHash))
      ||!(policy.completedMask&(1<<expected.agent))||policy.agentSpent[expected.agent]<spent))return null;
    const burnedAtSeconds = row.readBigInt64LE(152);
    const burnedAt = burnedAtSeconds > 0n && burnedAtSeconds < 8_640_000_000_000n
      ? new Date(Number(burnedAtSeconds) * 1000).toISOString() : null;
    return { cluster,genesisHash:SOLANA_GENESIS[cluster],signature, slot:tx.slot, sourceMint:new PublicKey(sourceMint).toBase58(),
      receipt:expected.receipt.toBase58(), vault:expected.vault.toBase58(),
      spentLamports:String(spent), burnedBaseUnits:String(burnSeen),
      fundedMint:boughtMint.toBase58(),
      pool:pool.toBase58(), burnedAt, finalized:true,
      ...(agencyPolicy?{agencyPolicy:true,agent:expected.agent,category}:{}),
      vaultDebitVerified:true, burnInstructionVerified:true, balanceDeltaVerified:true,
      ...(configuredDevnet?{contextHash:configuredDevnet.contextHash,assetsRevision:String(expected.richAssets.revision)}:{}) };
  } catch { return null; }
}
