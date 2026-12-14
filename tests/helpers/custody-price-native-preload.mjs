// QA only: preserve fixed synthetic price feeds while allowing actual SDK
// traffic solely to this disposable process's loopback native/peer servers.
import assert from 'node:assert/strict';
assert.equal(process.env.DEVNET_GENERATION_TEST_DB_GO,'disposable-network-none-unix');
const localFetch=globalThis.fetch;
await import('./custody-native-agency-market-preload.mjs');
const marketFetch=globalThis.fetch;
globalThis.fetch=(url,options)=>/^http:\/\/127\.0\.0\.1:\d+(?:\/|$)/.test(String(url))?localFetch(url,options):marketFetch(url,options);
