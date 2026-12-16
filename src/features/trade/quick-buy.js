import { refreshServiceFees, appTradeBps, appTradeRecipient } from '../fees/service-fees-client.js';
import { assertTradeLimits } from '../experience/trade-preferences.js';
import { recordTradeRecovery, recordPreparedTradeRecovery, uncertainTrade } from '../experience/trade-recovery-store.js';
import { buyRequiredQuoteUnits, hasBuyQuoteBalance } from '../../../trade-spend-guard.js';
import { ownerMintParsedAccounts } from '../shared/owner-mint-accounts.js';
import {createTradeReferralQuoteProvider,recordTradeReferral} from '../fees/trade-referrals-client.js';
import {estimateTradeAccountCosts} from '../experience/trade-costs.js';
const WSOL = 'So11111111111111111111111111111111111111112';

// Quick buy from a token card: builds the same route as the trade panel (direct
// Pump curve or Jupiter, with the app fee and transaction checks) and opens the
// wallet to approve, without leaving the current page.
let busy = false;
export async function quickBuy(app, { mint, amountSol, symbol = '', dexId = '', quoteMint = '', button = null }) {
  if (busy) return;
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint || '') || !(Number(amountSol) > 0)) return;
  busy = true;
  const label = button?.textContent;
  const accessibleLabel = button?.getAttribute('aria-label');
  const ticker = symbol ? `$${String(symbol).replace(/^\$/, '')}` : 'this token';
  const setLabel = text => { if (button) { button.textContent = text; button.setAttribute('aria-label', `${text} ${ticker}`); } };
  let trade=null;
  try {
    setLabel('Preparing buy…');
    if (!app.wallet) await app.connectWallet();
    const session = app.captureWalletSession?.();
    if (!session?.provider || !app.canSignTransactions?.(session.provider)) throw new Error('Connect a wallet that can sign transactions to buy.');
    if (uncertainTrade(session.address, mint, app.pendingTradeVerifications))
      throw new Error('Your previous trade is awaiting verification. Check its saved signature before buying again.');
    await refreshServiceFees(app);
    const lazy = await import('./lazy-trading.js');
    if (dexId) lazy.setTradeVenueHint?.(mint, dexId);
    if (quoteMint) lazy.setTradeQuoteHint?.(mint, quoteMint);
    const connection = app.connection || (await app.getSolana(), app.connection);
    // Same default slippage as the trade panel, checked against the saved slippage cap.
    const slippagePercent = 1;
    assertTradeLimits({ slippagePercent });
    const common = { connection, provider: session.provider, side: 'buy', mint, user: session.provider.publicKey, amount: String(amountSol), slippagePercent,
      feeOwner: appTradeRecipient(app), feeBps: appTradeBps(app),tradeReferralQuoteProvider:createTradeReferralQuoteProvider(app) };
    // Match the token page: activated RICH may use its configured pool rather
    // than a Pump bonding curve or the canonical migrated pool.
    const rich=mint===app.PROTOCOL_FUNDED_MINT&&app.APP_CLUSTER===app.EXPLORE_CLUSTER
      &&!(app.EXPLORE_CLUSTER==='mainnet-beta'&&!app.PROTOCOL_FUNDED_SWAP_POOL);
    const build=rich?lazy.buildRichTradeTransaction:lazy.buildTradeTransaction;
    trade = await build({...common,...(rich?{cluster:app.APP_CLUSTER,poolAddress:app.PROTOCOL_FUNDED_SWAP_POOL}:{})});
    const balance = await connection.getBalance(session.provider.publicKey, 'confirmed');
    if (trade.quoteMint && trade.quoteMint !== WSOL) {
      const { PublicKey } = await app.getSolana();
      const accounts = await ownerMintParsedAccounts(connection, session.provider.publicKey, new PublicKey(trade.quoteMint), 'confirmed');
      const quoteRaw = accounts.value.reduce((total, row) => total + BigInt(row.account.data.parsed.info.tokenAmount.amount), 0n);
      if(trade.feePolicy?.tradeReferralQuote)trade.networkCostsLamports=await estimateTradeAccountCosts(connection,trade);
      const spendInputs = { amount: Number(amountSol), quoteDecimals: trade.quoteDecimals, slippagePercent, feeBps: appTradeBps(app), trade };
      if (!hasBuyQuoteBalance({ quoteRaw, solLamports: balance }, spendInputs)) {
        const needed = buyRequiredQuoteUnits(spendInputs);
        throw new Error(`Insufficient ${trade.quoteSymbol}: this buy needs up to ${needed == null ? '—' : (Number(needed) / 10 ** trade.quoteDecimals).toFixed(trade.quoteDecimals)} ${trade.quoteSymbol} plus SOL for network/account costs.`);
      }
    } else {
      const needed = Math.ceil(Number(amountSol) * (1 + slippagePercent / 100 + appTradeBps(app) / 10_000) * 1e9) + 5_000_000;
      if (balance < needed) throw new Error(`Insufficient SOL: this buy needs up to ${(needed / 1e9).toFixed(4)} SOL; the wallet has ${(balance / 1e9).toFixed(4)} SOL.`);
    }
    setLabel('Approve in wallet…');
    let pending = null;
    const result = await lazy.submitTrade({ ...common, preparedTrade: trade, tokenSymbol: symbol, tokenName: '',
      assertWalletCurrent: () => app.assertWalletSessionCurrent?.(session),
      onPrepared: ({ signature, lastValidBlockHeight }) => {
        pending = { signature, lastValidBlockHeight, mint, side: 'buy', walletAddress: session.address, feeLamports: trade.feeLamports,
          tradeReferralQuoteId:trade.feePolicy?.tradeReferralQuote?.id||null,broadcastUncertain: true, progress: 'signed' };
        recordPreparedTradeRecovery(pending,session.provider);
      },
      onStatus: message => {
        if (message === 'Waiting for wallet approval…') setLabel('Approve in wallet…');
        if (message === 'Wallet signed. Submitting trade to Solana…' || message === 'Confirming trade on Solana…') setLabel('Confirming buy…');
        app.setTradeStatus?.(message);
        if(message.startsWith('Approve token account setup:'))app.showToast?.(message);
      } });
    if(pending?.tradeReferralQuoteId){
      recordTradeRecovery({...pending,broadcastUncertain:false,progress:'confirmed'});
      app.pendingTradeVerifications?.set(pending.signature,{...pending,broadcastUncertain:false,progress:'confirmed'});
      void (async()=>{try{
        const finalized=await app.waitForSignatureConfirmation(connection,{signature:pending.signature,commitment:'finalized'});
        if(finalized.value?.err)return;
        await recordTradeReferral(app,pending);
        recordTradeRecovery({...pending,state:'verified',broadcastUncertain:false});
        app.pendingTradeVerifications?.delete(pending.signature);
      }catch{/* The saved quote identity is retried by trade recovery. */}})();
    }else if (pending) recordTradeRecovery({ ...pending, state: 'verified', broadcastUncertain: false });
    app.showToast?.(`Bought ${ticker} with ${amountSol} ${trade.quoteSymbol || 'SOL'}. Confirmed on Solana.`);
    void app.refreshWalletInfo?.(); void app.refreshPortfolioHoldings?.();
    // Offer a call right after a confirmed buy, as on the token page.
    void import('../callouts/post-buy-call.js').then(module => {
      if(app.isWalletSessionCurrent?.(session)===false)return;
      module.showPostBuyCall({ mint, symbol, signature:result.signature, author:session.address, app });
    }).catch(() => {});
    return result;
  } catch (error) {
    const message = String(error?.message || error || 'The buy could not be completed.');
    app.showToast?.(/reject|declin|cancel/i.test(message) ? trade?.accountSetup?.signature
      ? 'Buy cancelled in the wallet. Completed token account setup remains available; its rent and network fee were paid.'
      : 'Buy cancelled in the wallet. Nothing was spent.' : message);
    void app.apiRequest?.('/api/client-errors', { method: 'POST', body: { area: 'quick-buy', side: 'buy', mint, message: message.slice(0, 300) } }).catch(() => {});
  } finally {
    busy = false;
    if (button && label != null) {
      button.textContent = label;
      if (accessibleLabel == null) button.removeAttribute('aria-label');
      else button.setAttribute('aria-label', accessibleLabel);
    }
  }
}
