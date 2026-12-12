import { types } from 'node:util';
import { Message, MessageV0, PublicKey } from '@solana/web3.js';

const unsupported = () => { throw new TypeError('Unsupported finalized transaction memo value.'); };

function dataField(value, name) {
  const field = Object.getOwnPropertyDescriptor(value, name);
  if (!field || !Object.hasOwn(field, 'value')) unsupported();
  return field;
}

function encodeOption(value) {
  if (value === undefined) return ['undefined'];
  if (Object.is(value, -0)) return ['negative zero'];
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)) return value;
  if (typeof value !== 'object' || types.isProxy(value)) unsupported();

  const prototype = Object.getPrototypeOf(value);
  const array = prototype === Array.prototype;
  if (!array && prototype !== Object.prototype && prototype !== null) unsupported();
  const fields = Reflect.ownKeys(value).sort().map(name => {
    const field = dataField(value, name);
    if (typeof name !== 'string' || (!field.enumerable && !(array && name === 'length'))) unsupported();
    return [name, encodeOption(field.value)];
  });
  return [array ? 'array' : 'object', fields];
}

function finalizedKey(args) {
  const [signature, options] = args;
  if (args.length !== 2 || typeof signature !== 'string' || !signature) return null;
  if (options === 'finalized') return JSON.stringify([signature, options]);
  if (!options || typeof options !== 'object' || types.isProxy(options)) return null;
  try {
    const prototype = Object.getPrototypeOf(options);
    if (prototype !== Object.prototype && prototype !== null) return null;
    if (dataField(options, 'commitment').value !== 'finalized') return null;
    return JSON.stringify([signature, encodeOption(options)]);
  } catch {
    return null;
  }
}

function copySdkValue(value, copy) {
  const keys = Reflect.ownKeys(value);
  for (const name of keys) {
    if (typeof dataField(value, name).value === 'function') unsupported();
  }
  const result = copy();
  if (keys.length !== Reflect.ownKeys(result).length || keys.some(name => !Object.hasOwn(result, name))) unsupported();
  return result;
}

function copyPayload(value) {
  if (typeof value === 'function' || typeof value === 'symbol' || types.isProxy(value)) unsupported();
  if (value === null || typeof value !== 'object') return value;

  const prototype = Object.getPrototypeOf(value);
  if (prototype === PublicKey.prototype) return copySdkValue(value, () => new PublicKey(value.toBytes()));
  if (prototype === Message.prototype) return copySdkValue(value, () => new Message({
    header: copyPayload(value.header),
    accountKeys: copyPayload(value.accountKeys),
    recentBlockhash: value.recentBlockhash,
    instructions: copyPayload(value.instructions),
  }));
  if (prototype === MessageV0.prototype) return copySdkValue(value, () => new MessageV0({
    header: copyPayload(value.header),
    staticAccountKeys: copyPayload(value.staticAccountKeys),
    recentBlockhash: value.recentBlockhash,
    compiledInstructions: copyPayload(value.compiledInstructions),
    addressTableLookups: copyPayload(value.addressTableLookups),
  }));
  if (prototype === Uint8Array.prototype || prototype === Buffer.prototype) {
    if (Reflect.ownKeys(value).length !== value.length) unsupported();
    const bytes = new Uint8Array(value);
    return prototype === Buffer.prototype ? Buffer.from(bytes.buffer) : bytes;
  }

  const array = prototype === Array.prototype;
  if (!array && prototype !== Object.prototype && prototype !== null) unsupported();
  const result = array ? [] : Object.create(prototype);
  for (const name of Reflect.ownKeys(value)) {
    const field = dataField(value, name);
    Object.defineProperty(result, name, { ...field, value: copyPayload(field.value) });
  }
  return result;
}

function balanceList(value) {
  return Array.isArray(value) && value.length > 0
    && Array.from(value).every(amount => Number.isInteger(amount) && amount >= 0);
}

function finalizedSnapshot(receipt, signature) {
  try {
    const snapshot = copyPayload(receipt);
    const {slot, meta, transaction} = snapshot ?? {};
    const {message, signatures} = transaction ?? {};
    if (!Number.isSafeInteger(slot) || slot <= 0 || meta?.err !== null
      || !Number.isSafeInteger(meta.fee) || meta.fee < 0
      || !balanceList(meta.preBalances) || !balanceList(meta.postBalances)
      || meta.preBalances.length !== meta.postBalances.length
      || !Array.isArray(signatures) || signatures[0] !== signature
      || signatures.length !== message?.header?.numRequiredSignatures
      || !Array.from(signatures).every(value => typeof value === 'string' && value.length > 0)
      || !(message instanceof Message || message instanceof MessageV0)) return null;
    message.serialize();
    return snapshot;
  } catch {
    return null;
  }
}

export function createXFinalizedTransactionMemo(connection, { maxEntries = 128 } = {}) {
  const entries = new Map();
  const enabled = Number.isSafeInteger(maxEntries) && maxEntries > 0;
  const fetchTransaction = (...args) => connection.getTransaction(...args);

  async function getTransaction(...args) {
    const key = enabled ? finalizedKey(args) : null;
    if (key === null) return fetchTransaction(...args);

    const existing = entries.get(key);
    if (existing?.snapshot) return copyPayload(existing.snapshot);
    if (existing) {
      const outcome = await existing.pending;
      if (Object.hasOwn(outcome, 'error')) throw outcome.error;
      // Uncacheable replies belong to the caller that made the fetch.
      return outcome.snapshot ? copyPayload(outcome.snapshot) : fetchTransaction(...args);
    }

    if (entries.size >= maxEntries) {
      const completed = [...entries].find(([, entry]) => entry.snapshot);
      if (!completed) return fetchTransaction(...args);
      entries.delete(completed[0]);
    }

    const {promise, resolve} = Promise.withResolvers();
    entries.set(key, {pending: promise});
    let receipt;
    try {
      receipt = await fetchTransaction(...args);
    } catch (error) {
      entries.delete(key);
      resolve({error});
      throw error;
    }

    const snapshot = finalizedSnapshot(receipt, args[0]);
    if (snapshot) entries.set(key, {snapshot});
    else entries.delete(key);
    resolve({snapshot});
    return snapshot ? copyPayload(snapshot) : receipt;
  }

  // Use a separate proxy target so frozen connections and private receivers work.
  return new Proxy(Object.create(connection), {
    get(_target, name) {
      const value = Reflect.get(connection, name, connection);
      if (typeof value !== 'function') return value;
      return name === 'getTransaction' ? getTransaction : value.bind(connection);
    },
  });
}
