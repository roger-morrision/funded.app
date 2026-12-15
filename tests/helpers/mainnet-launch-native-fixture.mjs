// Disposable, network-none PostgreSQL only. Never use an environment DB URL.
import assert from 'node:assert/strict';
import pg from 'pg';
import {Keypair, VersionedTransaction} from '@solana/web3.js';
import bs58 from 'bs58';
import {preparationFixture, loadLaunch, digest} from '../security/mainnet-launch-standard-fixture.mjs';
import {migrate, createLedgerRepository} from '../../server/postgres/ledger.mjs';
import {createAssetsRepository} from '../../server/postgres/assets.mjs';

export function nativeLaunchDatabase(tests) {
  assert.equal(process.platform, 'linux');
  assert.equal(process.env.MAINNET_LAUNCH_TEST_DB_GO, 'disposable-network-none-unix');
  const databaseUrl = 'postgresql://postgres@localhost/funded_launch_test?host=%2Ftmp%2Fpgsocket';
  const control = new pg.Pool({connectionString: databaseUrl, max: 2, connectionTimeoutMillis: 3000});
  const ledger = createLedgerRepository({pool: control, ensureReady: async () => {}});
  const assets = createAssetsRepository({pool: control, ensureReady: async () => {}});
  const faults = {afterCommit: null,afterLock: null};
  const wrapped = new WeakSet();
  function wrap(client) {
      if (!wrapped.has(client)) {
        wrapped.add(client);
        const query = client.query.bind(client); let write = false;
        client.query = async (...args) => {
          if (/^BEGIN\b/.test(args[0])) write = args[0] === 'BEGIN';
          const value = await query(...args);
          if (write && /^SELECT pg_advisory_xact_lock/.test(args[0]) && faults.afterLock) {
            const next = faults.afterLock; faults.afterLock = null;
            await next();
          }
          if (args[0] === 'COMMIT' && write && faults.afterCommit) {
            const next = faults.afterCommit; faults.afterCommit = null;
            if (await next() === false) faults.afterCommit = next;
          }
          return value;
        };
      }
    return client;
  }
  class TestPool extends pg.Pool {
    connect(callback) {
      if (typeof callback === 'function') return super.connect((error, client, release) => callback(error, client && wrap(client), release));
      return super.connect().then(wrap);
    }
  }
  globalThis.__launchPgTestPool = {Pool: TestPool};
  tests.before(async () => {
    assert.equal((await control.query('SELECT current_database() AS name')).rows[0].name, 'funded_launch_test');
    await migrate(control);
  });
  tests.after(async () => {delete globalThis.__launchPgTestPool; await control.end();});
  async function persistStore(f) {
    faults.afterLock = null;
    await control.query('TRUNCATE state_entities,launches,devnet_metadata,creator_directory');
    await ledger.update(state => Object.assign(state, f.state));
    await assets.writeMetadata(f.metadata, Buffer.from('synthetic public image'), 'image/png');
    const owned = await loadLaunch('server/mainnet-launch-postgres.mjs', f.release);
    f.databaseUrl = databaseUrl;
    f.ledger = ledger;
    f.control = control;
    f.reopen = () => owned.createMainnetLaunchPostgresStore({databaseUrl, deployment: f.deployment, env: f.env});
    return f.reopen();
  }
  async function fixture(t, {creatorCap, beforePrepare = false} = {}) {
    faults.afterCommit = null;
    const f = await preparationFixture(t);
    if (creatorCap) f.request.maximumCreatorDebitLamports = creatorCap;
    f.release.mainnetLaunchTransportPolicy = {schemaVersion: 1, cluster: 'mainnet-beta', mode: 'exact-original-single-send', maximumNetworkFeeLamports: '15000'};
    f.release.independentReview.mainnetLaunchTransportPolicySha256 = digest(f.release.mainnetLaunchTransportPolicy);
    f.deployment.contractReleaseHash = digest(f.release);
    const deployment = structuredClone(f.deployment); delete deployment.activation.digest;
    f.deployment.activation.digest = digest(deployment);
    f.store = await persistStore(f); f.options.store = f.store; t.after(() => f.store.close());
    if (beforePrepare) return f;
    const preparation = await loadLaunch('server/mainnet-launch-preparation.mjs', f.release);
    f.prepared = await preparation.prepareMainnetLaunch(f.options);
    await preparation.savePreparedMainnetLaunch({...f.options, prepared: f.prepared});
    f.signed = VersionedTransaction.deserialize(Buffer.from(f.prepared.unsignedTransactionBase64, 'base64'));
    f.signed.sign([71,72,53].map(n => Keypair.fromSeed(new Uint8Array(32).fill(n))));
    f.signature = bs58.encode(f.signed.signatures[0]);
    f.registration = {mint: f.request.mint, intentHash: f.prepared.intentHash, proposalHash: f.prepared.proposalHash, transactionBase64: Buffer.from(f.signed.serialize()).toString('base64')};
    f.afterReservationCommit = work => {
      faults.afterCommit = async () => {
        const state = await ledger.read(), row = state.communityExecutions['__funded_mainnet_launch_originals_v1__:' + f.request.mint];
        if (!row?.transport) return false;
        await work();
      };
    };
    f.approval = {schemaVersion: 1, cluster: 'mainnet-beta', status: 'approved', reference: 'SYNTHETIC TRANSPORT APPROVAL', runtimeSourceRevision: f.env.FUNDED_BUILD_ID, launchAdmissionHash: f.deployment.activation.digest, transportPolicyHash: digest(f.release.mainnetLaunchTransportPolicy), mint: f.request.mint, intentHash: f.prepared.intentHash, proposalHash: f.prepared.proposalHash, signedWireSha256: digest(Buffer.from(f.registration.transactionBase64, 'base64')), expiresAt: f.prepared.intent.expiresAt};
    f.approval.digest = digest(f.approval);
    f.sends = [];
    f.connection.getSignatureStatuses = async () => ({context: {slot: 220}, value: [null]});
    const simulate = f.connection.simulateTransaction;
    f.connection.simulateTransaction = async (transaction, options) => {
      assert.equal(options.sigVerify, true); assert.equal(options.replaceRecentBlockhash, false);
      assert.equal(Buffer.from(transaction.serialize()).toString('base64'), f.registration.transactionBase64);
      const simulated = await simulate(new VersionedTransaction(transaction.message), options);
      // Actual bank simulation reports loaded post-accounts after payer fees.
      // Include that debit in the modeled account rather than adding it twice.
      const creator = options.accounts.addresses.indexOf(f.prepared.terms.creator);
      simulated.value.accounts[creator].lamports -= 15000;
      return simulated;
    };
    f.connection.sendRawTransaction = async (wire, options) => {
      f.sends.push({wire: Buffer.from(wire).toString('base64'), options}); return f.signature;
    };
    f.transportOptions = {...f.options, request: f.registration, approval: f.approval};
    f.transport = await loadLaunch('server/mainnet-launch-transport.mjs', f.release);
    return f;
  }
  return {fixture, faults, persistStore};
}
