// One bounded native buy through the normal wallet-session/referral quote
// client, then one collection and explicit settlement request. Dry-run default.
import assert from 'node:assert/strict';
import {open} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {PublicKey,Transaction,VersionedTransaction} from '@solana/web3.js';
import {createContext} from './harness.mjs';
import {createChain} from './chain.mjs';
import {referralSession,expectStatus} from './flows/feature-support.mjs';
import {collectAndSettleReferral} from './flows/referral-lifecycle.mjs';
import {buildTradeTransaction} from '../../pump-trading.js';

export const FRESH_TRADE_CAP_LAMPORTS=120000000;
const QA_MINTS=new Set(['Cpo1Zn6t6nWJY6ruGhVwUqAS3Q4yXybBftv2VgBvnzv6','6zNzvSRKjhD29GnHgWUfY3pBSBztTgpfHSDCpUzi16yi']);
export function assertFreshTradeDebit(before,after){
  assert(Number.isSafeInteger(before)&&Number.isSafeInteger(after)&&after>=0&&before>after
    &&before-after<=FRESH_TRADE_CAP_LAMPORTS,'Fresh native trade exceeds its 120m lamport envelope or balances are unavailable.');
}
const readyCollectionStatuses=new Set([null,'complete','nothing-to-collect','no-fees','retryable-before-submission']);
const canonicalMint=value=>{try{return typeof value==='string'&&new PublicKey(value).toBase58()===value;}catch{return false;}};
const pendingCollectionIdentity=(row,field)=>{
  const signature=row?.[field],alias=field==='signature'?'collectionSignature':'signature';
  return row&&canonicalMint(row.mint)&&typeof signature==='string'&&/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(signature)
    &&(!Object.hasOwn(row,alias)||row[alias]===signature);
};
export async function requireFreshCollectionReadiness(ctx,mint){
  assert(canonicalMint(mint),'Collection target mint must be canonical.');
  const candidates=expectStatus(await ctx.api.get('/api/keeper/collection-candidates',{auth:true}),200,'keeper collection candidates');
  assert(candidates?.cluster==='devnet'&&Array.isArray(candidates.mints)&&Array.isArray(candidates.pendingV3Collections)
    &&Array.isArray(candidates.pendingV3Settlements),'Collection readiness snapshot is incomplete.');
  const matches=candidates.mints.filter(row=>row?.mint===mint);
  assert(matches.length===1&&matches[0].scope==='per-mint-v3'&&Object.hasOwn(matches[0],'collectionStatus')
    &&readyCollectionStatuses.has(matches[0].collectionStatus),'Collection is not ready; reconcile the original lock before creating a fresh source.');
  const pending=[...candidates.pendingV3Collections,...candidates.pendingV3Settlements];
  assert(candidates.pendingV3Collections.every(row=>pendingCollectionIdentity(row,'signature'))
    &&candidates.pendingV3Settlements.every(row=>pendingCollectionIdentity(row,'collectionSignature')),
    'Collection readiness contains an ambiguous pending identity.');
  assert(!pending.some(row=>row.mint===mint),
    'Reconcile existing pending collections before creating a fresh source.');
  return matches[0];
}
export function createFreshNativeTradeSigningGuard({ctx,mint,payer,before,connection,quote,beforeBuySigning=async()=>{}}){
  return async details=>{
    assert.equal(await connection.getBalance(payer,'confirmed'),before,'QA payer changed before final financial signing.');
    // Re-read after unsigned preparation/watchdog admission, before the final
    // caller lease check. This read never reconciles, replaces or signs a source.
    await requireFreshCollectionReadiness(ctx,mint);
    await beforeBuySigning({...details,mint,payer:payer.toBase58(),quoteId:quote.id,quoteExpiresAt:quote.expiresAt});
    assert(Date.parse(quote.expiresAt)>Date.now()+15000,'The reviewed trade quote expired before financial transaction signing.');
  };
}
export async function executeFreshNativeTrade({ctx,mint,journal,beforeBuySubmission=async()=>{},beforeBuySigning=async()=>{}}){
  assert(!ctx.dryRun&&QA_MINTS.has(mint)&&ctx.api.hasToken());
  const connection=ctx.chain.connection,payer=ctx.funder;
  assert.equal(await ctx.chain.programDataSha256(ctx.config.programId),ctx.config.programDataSha256);
  const baselineSlot=await connection.getSlot('finalized');
  await requireFreshCollectionReadiness(ctx,mint);
  const fees=expectStatus(await ctx.api.get('/api/service-fees'),200,'service fees');
  assert.equal(fees.cluster,'devnet');assert.equal(fees.tradeReferrals?.enabled,true);
  assert(Number.isSafeInteger(fees.policy?.tradeBps)&&fees.policy.tradeBps>0&&fees.policy.tradeBps<=500);
  const session=await referralSession(ctx,payer);
  const trade=await buildTradeTransaction({connection,side:'buy',mint:new PublicKey(mint),user:payer.publicKey,
    amount:0.1,slippagePercent:3,feeOwner:fees.tradeRecipient,feeBps:fees.policy.tradeBps,
    tradeReferralQuoteProvider:async input=>expectStatus(await ctx.api.post('/api/trade-referrals/quote',input,
      {cookie:session.cookie}),200,'trading fee referral quote')});
  assert.equal(trade.quoteMint,'So11111111111111111111111111111111111111112');
  const quote=trade.feePolicy.tradeReferralQuote;assert(quote?.id&&Date.parse(quote.expiresAt)>Date.now()+15000);
  const block=await connection.getLatestBlockhash('confirmed');
  const unsigned=new Transaction({recentBlockhash:block.blockhash,feePayer:payer.publicKey}).add(...trade.instructions);
  const before=await connection.getBalance(payer.publicKey,'confirmed');
  assert(before>=FRESH_TRADE_CAP_LAMPORTS,'QA payer cannot fund the approved envelope.');
  const simulation=await connection.simulateTransaction(new VersionedTransaction(unsigned.compileMessage()),{
    sigVerify:false,replaceRecentBlockhash:true,commitment:'confirmed',
    accounts:{encoding:'base64',addresses:[payer.publicKey.toBase58()]}});
  assert.equal(simulation.value.err,null,'Normal app trade simulation failed.');
  const simulatedAfter=simulation.value.accounts?.[0]?.lamports;
  assertFreshTradeDebit(before,simulatedAfter);
  await journal({event:'reviewed-trade',mint,payer:payer.publicKey.toBase58(),baselineSlot,
    quoteId:quote.id,buyLamports:'100000000',maximumDebitLamports:String(FRESH_TRADE_CAP_LAMPORTS),
    simulatedDebitLamports:String(before-simulatedAfter)});
  assert.equal(await connection.getBalance(payer.publicKey,'confirmed'),before,'QA payer changed after simulation; review concurrent spending first.');
  const chain=createChain(connection,{persistSigned:row=>journal({event:'signed-buy',...row}),
    beforeSign:createFreshNativeTradeSigningGuard({ctx,mint,payer:payer.publicKey,before,connection,quote,beforeBuySigning})});
  // A root controller can prepare the unsigned trade before starting its
  // bounded buyback-worker watchdog. No source-creating buy precedes admission.
  await beforeBuySubmission({mint,baselineSlot,payer:payer.publicKey.toBase58(),quoteId:quote.id,quoteExpiresAt:quote.expiresAt,
    maximumDebitLamports:String(FRESH_TRADE_CAP_LAMPORTS)});
  assert(Date.parse(quote.expiresAt)>Date.now()+15000,'The reviewed trade quote expired during watchdog admission; no buy was signed.');
  assert.equal(await connection.getBalance(payer.publicKey,'confirmed'),before,'QA payer changed during watchdog admission; no buy was signed.');
  // Deliberately no retry around signing/submission. Any uncertain outcome is
  // reconciled from the exact signature saved above before another spend.
  const buySignature=await chain.sendFinalized(trade.instructions,[payer]);
  const after=await connection.getBalance(payer.publicKey,'finalized');assertFreshTradeDebit(before,after);
  const recorded=expectStatus(await ctx.api.post('/api/trade-referrals/record',{
    quoteId:quote.id,signature:buySignature},{cookie:session.cookie}),200,'trading fee receipt');
  assert(recorded.status==='finalized'&&recorded.finalized===true&&recorded.signature===buySignature);
  await journal({event:'finalized-buy',mint,buySignature,actualDebitLamports:String(before-after)});
  const settlement=await collectAndSettleReferral({...ctx,env:{...ctx.env,FUNDED_E2E_POLL_TIMEOUT_MS:'120000'}},mint);
  const source=await connection.getTransaction(settlement.collectionSignature,{commitment:'finalized',maxSupportedTransactionVersion:1});
  assert(source?.meta?.err===null&&source.slot>baselineSlot,'The collection must independently finalize after the pre-buy baseline.');
  await journal({event:'collection-and-settlement',mint,...settlement});
  return{mint,payer:payer.publicKey.toBase58(),baselineSlot,buySignature,...settlement,
    actualDebitLamports:String(before-after),note:'Keep purchased tokens through the holder cutoff. Worker payout/burn receipts require the separate fresh lifecycle audit.'};
}
async function main(args){
  const execute=args.includes('--execute'),rest=args.filter(arg=>arg!=='--execute');
  assert(rest.length===2&&QA_MINTS.has(rest[0]),'Usage: fresh-native-trade.mjs QA_MINT NEW_JOURNAL.jsonl [--execute]');
  if(!execute){console.log(JSON.stringify({mode:'read-only-plan',mint:rest[0],buyLamports:'100000000',maximumDebitLamports:String(FRESH_TRADE_CAP_LAMPORTS),
    stages:['wallet session','normal app referral quote','unsigned simulation and cap check','one signed buy with durable journal','app trade receipt','one collect and explicit settle']}));return;}
  const file=await open(rest[1],'wx',0o600);
  try{
    const journal=async row=>{await file.write(JSON.stringify({...row,at:new Date().toISOString()})+'\n');await file.sync();};
    const ctx=await createContext({live:true});
    const result=await executeFreshNativeTrade({ctx,mint:rest[0],journal});
    console.log(JSON.stringify({status:'fresh-native-source-finalized',...result}));
  }finally{await file.close();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)
  main(process.argv.slice(2)).catch(error=>{console.error(JSON.stringify({status:'refused-or-reconcile',
    reason:String(error.message).replace(/https?:\/\/[^\s"']+/g,'[redacted-url]').slice(0,300)}));process.exitCode=1;});
