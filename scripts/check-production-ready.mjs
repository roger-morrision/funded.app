#!/usr/bin/env node
import { getRequiredEnv, validateRuntimeEnv, getSafeEnvSnapshot } from '../src/lib/env.js';

const snapshot = getSafeEnvSnapshot(process.env);

try {
  getRequiredEnv(['VITE_SOLANA_CLUSTER', 'VITE_API_BASE_URL'], process.env);
  const config = validateRuntimeEnv(process.env);
  if (config.mode !== 'production') {
    throw new Error('NODE_ENV must be production for a production browser build');
  }
  console.log('Production browser environment validation passed');
  console.log(JSON.stringify({ config, snapshot }, null, 2));
} catch (error) {
  console.error('Production readiness validation failed');
  console.error(error.message);
  process.exit(1);
}
