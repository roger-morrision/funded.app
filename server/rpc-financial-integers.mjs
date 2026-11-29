const rawNumber = Symbol('raw RPC number');
const maxSafe = BigInt(Number.MAX_SAFE_INTEGER);
function exactSafeUnsignedInteger(raw) {
  const match = /^(0|[1-9][0-9]*)(?:\.([0-9]+))?(?:[eE]([+-]?[0-9]+))?$/.exec(raw);
  if (!match) return false;
  const digits = match[1] + (match[2] ?? '');
  if (!/[1-9]/.test(digits)) return true;
  const exponentDigits = (match[3] ?? '0').replace(/^[+-]?0+/, '').replace(/^[+-]/, '');
  if (exponentDigits.length > 4) return false;
  const exponent = Number(match[3] ?? '0');
  const shift = exponent - (match[2]?.length ?? 0);
  let integer;
  if (shift >= 0) {
    const significant = digits.replace(/^0+/, '');
    if (significant.length + shift > 16) return false;
    integer = significant + '0'.repeat(shift);
  } else {
    const fractionLength = -shift;
    if (fractionLength > digits.length || !/^0+$/.test(digits.slice(-fractionLength))) return false;
    integer = digits.slice(0, -fractionLength).replace(/^0+/, '') || '0';
  }
  return BigInt(integer) <= maxSafe;
}

function rpcId(value) {
  if (typeof value === 'string') return `string:${value}`;
  const raw = typeof value === 'object' && value !== null && rawNumber in value
    ? value[rawNumber] : null;
  if (raw !== null && exactSafeUnsignedInteger(raw.startsWith('-') ? raw.slice(1) : raw)) {
    return `number:${Number(raw)}`;
  }
  if (typeof value === 'number' && Number.isSafeInteger(value)) return `number:${value}`;
  return null;
}
const accountLamports = (account, method) => {
  if (account != null) safeInteger(account.lamports, `${method} account lamports`);
};

function safeInteger(value, field) {
  if (value == null) return;
  if (typeof value === 'object' && rawNumber in value) {
    const raw = value[rawNumber];
    if (exactSafeUnsignedInteger(raw)) return;
  } else if (Number.isSafeInteger(value) && value >= 0) return;
  throw Error(`Unsafe monetary RPC integer: ${field}.`);
}

function assertSafeRpcMonetaryNumbers(method, response) {
  if (!response || response.error || response.result == null) return;
  const result = response.result;
  switch (method) {
    case 'getBalance':
    case 'getFeeForMessage':
      safeInteger(result.value, `${method} value`);
      break;
    case 'getMinimumBalanceForRentExemption':
      safeInteger(result, `${method} result`);
      break;
    case 'getAccountInfo':
      accountLamports(result.value, method);
      break;
    case 'getMultipleAccounts':
      for (const account of result.value ?? []) accountLamports(account, method);
      break;
    case 'getTransaction':
      if (result.meta) {
        safeInteger(result.meta.fee, `${method} fee`);
        for (const value of result.meta.preBalances ?? []) safeInteger(value, `${method} preBalances`);
        for (const value of result.meta.postBalances ?? []) safeInteger(value, `${method} postBalances`);
      }
      break;
  }
}

const guardedMethods = new Set([
  'getBalance', 'getFeeForMessage', 'getMinimumBalanceForRentExemption',
  'getAccountInfo', 'getMultipleAccounts', 'getTransaction',
]);

export async function guardRpcFinancialResponse(transport, target, options = {}) {
  let request;
  try { request = JSON.parse(options.body); } catch { return transport(target, options); }
  const requests = Array.isArray(request) ? request : [request];
  const guarded = requests.filter(item => guardedMethods.has(item?.method));
  if (guarded.length) {
    const ids = guarded.map(item => rpcId(item.id));
    if (ids.some(id => id === null) || new Set(ids).size !== ids.length) {
      throw Error('Monetary RPC request IDs are invalid or ambiguous.');
    }
  }
  const response = await transport(target, options);
  if (!guarded.length || !response.ok) return response;
  if (typeof response.clone !== 'function') throw Error('Monetary RPC response cannot be inspected.');
  // Inspect the original numeric tokens. A normal JSON.parse can round a
  // fractional or oversized monetary value before a Number guard sees it.
  const body = JSON.parse(await response.clone().text(), (_key, value, context) =>
    typeof value === 'number' ? {[rawNumber]: context.source} : value);
  const replies = Array.isArray(body) ? body : [body];
  for (const item of guarded) {
    const matches = replies.filter(row => rpcId(row?.id) === rpcId(item.id));
    if (matches.length !== 1) throw Error('Monetary RPC reply ID is missing or ambiguous.');
    assertSafeRpcMonetaryNumbers(item.method, matches[0]);
  }
  return response;
}
