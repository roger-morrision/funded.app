// Solana responses contain u64 values (notably rentEpoch=u64::MAX). Preserve
// their original numeric JSON tokens rather than rounding them through Number.
// Node 24 supplies reviver source contexts and JSON.rawJSON.
export function parseRpcJson(text) {
  return JSON.parse(text, (_key, value, context) => {
    if (typeof value === 'number' && Math.abs(value) > Number.MAX_SAFE_INTEGER) {
      if (!context?.source) throw Error('Exact RPC numeric parsing requires Node 24.');
      return JSON.rawJSON(context.source);
    }
    return value;
  });
}
