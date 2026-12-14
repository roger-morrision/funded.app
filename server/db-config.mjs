import { readFileSync } from 'node:fs';

export function pgPoolConfig(databaseUrl,env=process.env) {
  const url = new URL(databaseUrl);
  const sslMode = url.searchParams.get('sslmode');
  for (const key of ['sslmode', 'sslcert', 'sslkey', 'sslrootcert']) url.searchParams.delete(key);
  const useTls = env.DATABASE_SSL === 'true' || (sslMode && sslMode !== 'disable');
  const ca = env.DATABASE_CA_CERT || (env.DATABASE_CA_CERT_PATH ? readFileSync(env.DATABASE_CA_CERT_PATH, 'utf8') : undefined);
  return {
    connectionString: url.toString(),
    max: Number(env.DATABASE_POOL_MAX || 10),
    connectionTimeoutMillis: 5000,
    statement_timeout: 30000,
    idle_in_transaction_session_timeout: 30000,
    ssl: useTls ? { rejectUnauthorized: true, ...(ca ? { ca } : {}) } : undefined,
  };
}
