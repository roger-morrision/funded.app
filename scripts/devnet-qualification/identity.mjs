import bs58 from 'bs58';
import { Keypair } from '@solana/web3.js';

// Validate the key pair rather than comparing only its stored public suffix.
// The local caller runs this in a short-lived process with no network steps.
export function verifyRoleIdentity(bytes,expected) {
  let raw, values;
  try {
    const text = bytes.toString('utf8').trim();
    if(text.startsWith('[')) {
      values = JSON.parse(text);
      if(!Array.isArray(values) || values.length !== 64 || !values.every(n=>Number.isInteger(n) && n>=0 && n<=255)) return false;
      raw = Uint8Array.from(values);
    } else raw = bs58.decode(text);
    return raw.length === 64 && String(Keypair.fromSecretKey(raw).publicKey) === expected;
  } catch { return false; }
  finally { bytes.fill(0); raw?.fill(0); if(Array.isArray(values)) values.fill(0); }
}
