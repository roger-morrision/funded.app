export const DEVNET_GENESIS_HASH = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
export const PROGRAM_ID = '9E7wuzUbNLpauYH5BR6qPmg6mjb5qsZJW96zjLJELfCf';
export const PROGRAM_DATA_SHA256 = '7e06c5c013926dce5a154ee450f86dbf8a8a8c20730a3c40c2898a0cfa2ed80c';
export const LIVE_ENV = 'FUNDED_E2E_LIVE';
export const LIVE_VALUE = 'devnet-ephemeral';
export const HARD_MAX_CAP_LAMPORTS = 10_000_000_000n;
export const DEFAULT_CAP_LAMPORTS = 3_000_000_000n;

export function loadConfig(env = process.env) {
  const cap = env.FUNDED_E2E_TOTAL_CAP_LAMPORTS ? BigInt(env.FUNDED_E2E_TOTAL_CAP_LAMPORTS) : DEFAULT_CAP_LAMPORTS;
  if (cap <= 0n || cap > HARD_MAX_CAP_LAMPORTS) throw new Error('FUNDED_E2E_TOTAL_CAP_LAMPORTS must be between 1 and 10 SOL.');
  return Object.freeze({
    appOrigin: env.FUNDED_E2E_APP_ORIGIN || 'https://funded.vip',
    rpcUrl: env.FUNDED_E2E_RPC_URL || env.SOLANA_RPC_URL || 'https://api.devnet.solana.com',
    programId: PROGRAM_ID,
    programDataSha256: env.FUNDED_E2E_PROGRAM_DATA_SHA256 || PROGRAM_DATA_SHA256,
    capLamports: cap,
    outDir: env.FUNDED_E2E_OUT_DIR || 'tmp/devnet-e2e-out',
    funderKeyFile: env.FUNDED_E2E_FUNDER_KEY_FILE || null,
    apiTokenFile: env.FUNDED_E2E_API_TOKEN_FILE || null,
  });
}
