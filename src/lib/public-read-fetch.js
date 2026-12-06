import {recoverPublicRead} from './public-read-recovery.js';
// Share simultaneous public reads across independently mounted page modules.
// No response cache: quotes, refreshes and post-transaction reads stay fresh.
// The shared call and chat feeds are included: right after a release their first snapshot
// can take a moment, and one short retry shows them instead of "unavailable".
const publicPaths = /^\/api\/(?:home\/featured|launches|callouts|token-chat\/feed|token-config|listings(?:\/config)?|pump\/explore|analytics\/summary|airdrops\/reserves|buyback\/status|rewards\/(?:automatic|experience)|x-fee\/status|evidence\/(?:receipts|payment-history)|tokens\/[1-9A-HJ-NP-Za-km-z]{32,44}\/(?:token-accounts|market-activity|fee-activity))$/;

export function createPublicReadFetch(transport = (...args) => fetch(...args), recoveryOptions) {
  const flights = new Map();
  return function read(input, options = {}) {
    if (input instanceof Request) return transport(input, options);
    const url = new URL(input, globalThis.location?.origin || 'https://funded.invalid');
    const eligible = (options.method || 'GET').toUpperCase() === 'GET' && !options.body
      && ![...new Headers(options.headers).keys()].length && options.credentials !== 'include'
      && (!options.cache || options.cache === 'default')
      && ![...url.searchParams.keys()].some(key => /wallet|address|account|session|payer|owner|user/i.test(key))
      && publicPaths.test(url.pathname);
    if (!eligible) return transport(input, options);
    const { signal } = options;
    if (signal?.aborted) return Promise.reject(signal.reason);
    const key = url.href + '|' + (options.credentials || 'same-origin');
    let entry = flights.get(key);
    if (!entry) {
      const controller = new AbortController();
      entry = { controller, users:0 };
      entry.promise = Promise.resolve().then(() => recoverPublicRead(transport, input,
        {...options, cache:'no-store', signal:controller.signal}, recoveryOptions))
        .finally(() => { if (flights.get(key) === entry) flights.delete(key); });
      flights.set(key, entry);
    }
    entry.users++;
    return new Promise((resolve, reject) => {
      let done = false;
      const finish = (callback, value) => {
        if (done) return;
        done = true; signal?.removeEventListener('abort', abort);
        if (--entry.users === 0 && flights.get(key) === entry) {
          flights.delete(key); entry.controller.abort();
        }
        callback(value);
      };
      const abort = () => finish(reject, signal.reason);
      signal?.addEventListener('abort', abort, {once:true});
      entry.promise.then(response => { if (!done) finish(resolve, response.clone()); }, error => finish(reject, error));
    });
  };
}

export const publicReadFetch = createPublicReadFetch();
