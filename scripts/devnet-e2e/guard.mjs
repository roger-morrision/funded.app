import { DEVNET_GENESIS_HASH, LIVE_ENV, LIVE_VALUE } from './config.mjs';

export class LiveGuardError extends Error {}

export async function assertLiveAllowed({ env = process.env, connection }) {
  if (env[LIVE_ENV] !== LIVE_VALUE) throw new LiveGuardError(`Live mode requires ${LIVE_ENV}=${LIVE_VALUE}.`);
  const genesis = await connection.getGenesisHash();
  if (genesis !== DEVNET_GENESIS_HASH) throw new LiveGuardError('RPC genesis is not Solana Devnet; refusing to send transactions.');
  return { genesis };
}
