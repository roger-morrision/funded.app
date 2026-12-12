// Shared display values for call rows, share text and exported banners.
export const usdShort = value => {
  if (!Number.isFinite(value)) return '—';
  const abs = Math.abs(value), sign = value < 0 ? '-' : '';
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(2)}K`;
  return `${sign}$${abs >= 1 || abs === 0 ? abs.toFixed(2) : abs.toPrecision(2)}`;
};
export const signedUsd = value => Number.isFinite(value) ? `${value >= 0 ? '+' : '-'}${usdShort(Math.abs(value))}` : '—';
export function purchasedSolText(lamports) {
  if(typeof lamports!=='string'||!/^\d+$/.test(lamports))return '—';
  const hundredths=(BigInt(lamports)+9999999n)/10000000n;
  return `${hundredths/100n}.${String(hundredths%100n).padStart(2,'0')} SOL`;
}
export function purchaseCallMetrics(figures) {
  const cap=value=>Number.isFinite(value)&&value>0 ? figures.solUsd ? usdShort(value*figures.solUsd) : `${value} SOL` : '—';
  const pnl=figures.purchasePnlSol;
  const solAmount=Math.abs(pnl)>=0.01||pnl===0 ? Math.abs(pnl).toFixed(2) : Math.abs(pnl).toPrecision(2);
  const estimate=Number.isFinite(pnl) ? `${figures.solUsd ? signedUsd(pnl*figures.solUsd) : `${pnl>=0?'+':'-'}${solAmount} SOL`} (${figures.purchasePnlPercent>=0?'+':''}${figures.purchasePnlPercent.toFixed(2)}%)` : '—';
  return [
    {label:'Bought',value:purchasedSolText(figures.purchase?.solLamports),className:'callout-purchase-amount'},
    {label:'Entry MC',value:cap(figures.purchase?.marketCapSol)},
    {label:'Now MC',value:cap(figures.currentCapSol)},
    {label:'Est. P&L',value:estimate,className:'callout-pnl',trend:Number.isFinite(pnl)?pnl>=0?'up':'down':null,
      title:'Market-cap-based estimate for the original buy. Does not account for execution price differences, fees or later sales.'},
  ];
}
