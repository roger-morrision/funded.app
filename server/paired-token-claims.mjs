import { PublicKey, SystemProgram } from '@solana/web3.js';
import { NATIVE_MINT } from '@solana/spl-token';
import { PUMP_SDK, bondingCurvePda } from '@pump-fun/pump-sdk';
import { readDirectedTokenBudget } from './v3-token-keeper.mjs';
import { deriveMintAutomationV3 } from '../mint-automation-v3.js';
import { v3ReferralUpline } from './v3-referral-entitlement.mjs';

// Pair-token coins (paired with USDC or another token instead of SOL) keep the creator,
// X and referral shares in the coin's on-chain vaults until each owner claims. Nothing is
// pushed automatically, so unclaimed amounts keep adding up with every fee collection.
// Every amount here is read from the router's on-chain ledger, which also caps each payout.
export const PAIRED_X_CLAIMS = 'v3PairedXClaims';
const KNOWN_QUOTES = Object.freeze({
  '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU':'USDC', EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v:'USDC' });

const quoteCache = new Map();
// The paired token of a coin is fixed by its bonding curve; SOL-paired coins return null.
export async function pairedQuoteMint(connection, mint) {
  if (quoteCache.has(mint)) return quoteCache.get(mint);
  const account = await connection.getAccountInfo(bondingCurvePda(new PublicKey(mint)), 'confirmed');
  const curve = account ? PUMP_SDK.decodeBondingCurveNullable(account) : null;
  const quote = curve?.quoteMint && !curve.quoteMint.equals(NATIVE_MINT) && !curve.quoteMint.equals(SystemProgram.programId)
    ? curve.quoteMint.toBase58() : null;
  if (account) quoteCache.set(mint, quote);
  return quote;
}

// The automation record stores [mint, creator, policy, operations, L1, L2, L3] after its discriminator.
export function automationRecipients(info, programId) {
  const data = Buffer.from(info?.data || []);
  if (!info?.owner?.equals?.(new PublicKey(programId)) || data.length !== 233) return null;
  return [0, 1, 2, 3].map(index => new PublicKey(data.subarray(104 + index * 32, 136 + index * 32)).toBase58());
}

// Recipients for a coin's automation record: the operations wallet and its referral upline
// (frozen at its first settlement, else the creator's current first-touch chain).
export function pairedAutomationRecipients(launch, state, env = process.env) {
  if (!env.FUNDED_V3_OPERATIONS_RECIPIENT) throw new Error('The operations recipient is required for automatic payouts.');
  const first = Object.values(state.v3Settlements || {}).filter(row => row.mint === launch.mint && row.status === 'finalized'
    && Array.isArray(row.referralUpline)).sort((a, b) => a.slot - b.slot)[0];
  let upline = first?.referralUpline;
  if (!upline) try { upline = v3ReferralUpline({ creatorWallet: launch.creatorWallet, attributions: state.referrals?.attributions,
    qualifiedAt: Number(launch.createdTimestamp || launch.blockTime) }); } catch { upline = []; }
  return [env.FUNDED_V3_OPERATIONS_RECIPIENT, ...[0, 1, 2].map(index => upline?.[index] || PublicKey.default.toBase58())];
}

export const pairedLaunches = (state, programId) => Object.values(state.launches || {}).filter(launch => !launch.archivedAt
  && launch.onchainVerified && launch.cluster === 'devnet' && launch.pumpFeeRoute?.scope === 'per-mint-v3'
  && launch.pumpFeeRoute?.programId === programId);

const min = (a, b) => a < b ? a : b;

// One coin's claimable shares for a wallet (and optionally an X account), in raw token units.
export async function readPairedCoin({ connection, programId, launch, quoteMint }) {
  const budget = await readDirectedTokenBudget({ connection, programId, mint: launch.mint, quoteMint });
  if (!budget) return null;
  const [automation, quoteInfo] = await connection.getMultipleAccountsInfo(
    [deriveMintAutomationV3(programId, launch.mint), new PublicKey(quoteMint)], 'confirmed');
  const decimals = quoteInfo?.data?.length >= 45 ? quoteInfo.data[44] : null;
  return { budget, recipients: automationRecipients(automation, programId), decimals,
    symbol: KNOWN_QUOTES[quoteMint] || `${quoteMint.slice(0, 4)}…` };
}

export function pairedShares({ coin, launch, wallet, xUserId }) {
  const { budget, recipients } = coin, ledger = budget.ledger, rows = [];
  const directed = index => ({ claimed: budget.released[index], claimable: min(budget.owed[index], budget.available),
    earned: budget.released[index] + budget.owed[index] });
  if (wallet && launch.creatorWallet === wallet && budget.units[0] > 0n) rows.push({ kind: 'creator', ...directed(0) });
  if (xUserId && String(launch.xUserId || '') === String(xUserId) && budget.units[2] > 0n) rows.push({ kind: 'x', ...directed(2) });
  for (const level of [1, 2, 3]) {
    const category = level + 1;
    if (!wallet || recipients?.[level] !== wallet) continue;
    rows.push({ kind: 'referral', level, claimed: ledger.withdrawn[category],
      claimable: ledger.paid[category] - ledger.withdrawn[category], earned: ledger.paid[category] });
  }
  return rows;
}

// Every pair-token share this wallet (and X account) can claim, one row per coin and kind.
export async function pairedClaimRows({ connection, programId, state, wallet, xUserId = null, env = process.env }) {
  const out = [];
  for (const launch of pairedLaunches(state, programId)) {
    let referral = false;
    try { referral = pairedAutomationRecipients(launch, state, env).includes(wallet); } catch {}
    if (launch.creatorWallet !== wallet && !referral && !(xUserId && String(launch.xUserId || '') === String(xUserId))) continue;
    const quoteMint = await pairedQuoteMint(connection, launch.mint);
    if (!quoteMint) continue;
    const coin = await readPairedCoin({ connection, programId, launch, quoteMint });
    if (!coin) continue;
    const open = Object.values(state[PAIRED_X_CLAIMS] || {}).filter(row => row?.mint === launch.mint && ['signed', 'funded'].includes(row.status));
    for (const share of pairedShares({ coin, launch, wallet, xUserId })) {
      const pending = share.kind === 'x' ? open.reduce((sum, row) => sum + BigInt(row.amount), 0n) : 0n;
      out.push({ mint: launch.mint, quoteMint, symbol: coin.symbol, decimals: coin.decimals, kind: share.kind,
        ...(share.level ? { level: share.level } : {}), ...(share.kind==='x'?{releasedUnits:String(share.claimed)}:{}), earnedUnits: String(share.earned),
        claimedUnits: String(share.claimed > pending ? share.claimed - pending : 0n), pendingUnits: String(pending), claimableUnits: String(share.claimable) });
    }
  }
  return out;
}

// Selected X ledger releases transfer to a vault, not necessarily the wallet.
// When the archive is unavailable, leave every released unit unverified.
export function projectPairedReceipts(row,receipts){
 const matches=receipts.filter(r=>r.mint===row.mint&&r.kind===row.kind&&r.level===(row.level??null)
  &&r.quoteMint===row.quoteMint&&r.decimals===row.decimals);
 let result=row;
 if(row.kind==='x'){
  const released=BigInt(row.releasedUnits??(BigInt(row.claimedUnits)+BigInt(row.pendingUnits||0)));
  const verified=new Map(matches.filter(r=>r.state==='paid').map(r=>[r.intentId,BigInt(r.intendedAmountUnits)]));
  const total=[...verified.values()].reduce((amount,value)=>amount+value,0n);
  const paid=total<=released?total:0n;
  result={...row,claimedUnits:String(paid),pendingUnits:String(released-paid)};
  if(matches.some(r=>r.state==='funded'))result.receiptPending=true;
 }
 const active=matches.filter(r=>r.state==='recoverable');
 if(active.length!==1)return result;
 const {generationId,intentId,quoteMint,decimals,intendedAmountUnits}=active[0];
 return{...result,recovery:{generationId,intentId,quoteMint,decimals,amountUnits:intendedAmountUnits}};
}
