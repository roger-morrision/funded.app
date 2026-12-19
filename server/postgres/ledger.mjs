import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { creatorDirectoryRecords } from '../creator-directory.mjs';
import { searchGrams } from '../creator-search.mjs';
import assert from 'node:assert/strict';
import {isDeepStrictEqual} from 'node:util';
import {requireGenerationLaunchPreparationRow,requireGenerationLaunchSourceInsertion} from '../devnet-generation-launch.mjs';
import {requireGenerationTradeSourceInsertion,requireGenerationTradeReceiptInsertion} from '../devnet-generation-trade-fee.mjs';
import {requireGenerationTradeQuoteInsertion} from '../devnet-generation-trade-quote.mjs';
import {DEVNET_PROTECTED_BUCKETS,DEVNET_SEALED_BUCKETS} from './isolation.mjs';

const schemaPath = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'db', 'schema.sql');
const buckets = ['launches', 'listings', 'listingQuotes', 'boostQuotes', 'boostReceipts', 'launchTierQuotes', 'xPublicTradeShares', 'settlements', 'v3Settlements', 'v3TokenBonusSources', 'v3TokenBonusConversions', 'v3TokenBonusScans', 'v3MintAutomationInitializations', 'v3CommunityFunding', 'v3CreatorRewardFunding', 'v3HolderRewardFunding', 'v3CreatorWalletPayout', 'v3ReferralPayouts', 'v3OperationsPayout', 'v3XClaims', 'v3BuybackOrders', 'obligations', 'claims', 'referralClaims', 'payouts', 'collections', 'burnReceipts', 'buybackOrders', 'communityReserveReceipts', 'launchReviews', 'alerts', 'xIntake', 'coinChats', 'shareVisits', 'referralCodes', 'referralWallets', 'referralAttributions', 'referralChallenges'];
const referralBuckets = { referralCodes: 'codes', referralWallets: 'wallets', referralAttributions: 'attributions', referralChallenges: 'challenges' };
buckets.push('creatorProfiles', 'top100Snapshots');
buckets.push('productIssues', 'supportRequests');
buckets.push('purchaseCalls');
buckets.push('appTradeReferralQuotes','appTradeReferralReceipts','appTradeReferralPayments','appTradeReferralScans');
buckets.push('adminSettings', 'adminAudit', 'adminWithdrawalIntents');
buckets.push('launchServiceQuotes','launchPromotionQuotes','launchPairedQuotes');
buckets.push('launchSymbolReservations');
buckets.push('v3AllocationResidualPlans');
buckets.push('v3AgencyExecutions');
buckets.push('v3AgencyPromotions');
buckets.push('communityExecutions', 'manualReferralPayoutClaims');
buckets.push('boostPayments');
buckets.push('developerTokenReleases');
buckets.push('adminJwtRevocations', 'adminWithdrawalRequests', 'outflowWatch', 'outflowAlerts');
buckets.push('launchPostEmails', 'projectUpdates');
// Mainnet app trades read from the fee wallet (keyed by signature) and the sync cursor.
buckets.push('mainnetTrades', 'mainnetTradeCursor', 'pairLaunches', 'v3PairedXClaims');
buckets.push('devnetGenerations','devnetGenerationLaunchPreparations','devnetGenerationSources');
buckets.push('walletAttributionChallenges','walletAttributionRedemptions','custodyMonetaryCaptures','custodyPreparations','custodyPreparationAliases','custodyWalletPartials','launchSetupSources','launchSetupServiceQuotes');

function entriesFor(state, bucket) { return referralBuckets[bucket] ? state.referrals[referralBuckets[bucket]] : ['launchSetupSources','launchSetupServiceQuotes','launchPromotionQuotes','launchPairedQuotes'].includes(bucket)?(state[bucket]||{}):state[bucket]; }

function baseState() {
  return { version: 4, launches: {}, listings: {}, listingQuotes: {}, boostQuotes: {}, boostReceipts: {}, launchTierQuotes: {}, xPublicTradeShares: {}, settlements: {}, v3Settlements: {}, v3TokenBonusSources: {}, v3TokenBonusConversions: {}, v3TokenBonusScans: {}, v3MintAutomationInitializations: {}, v3CommunityFunding: {}, v3CreatorRewardFunding: {}, v3HolderRewardFunding: {}, v3CreatorWalletPayout: {}, v3ReferralPayouts: {}, v3OperationsPayout: {}, v3XClaims: {}, v3BuybackOrders: {}, obligations: {}, claims: {}, referralClaims: {}, payouts: {}, collections: {}, burnReceipts: {}, buybackOrders: {}, communityReserveReceipts: {}, launchReviews: {}, alerts: {}, xIntake: {}, coinChats: {}, shareVisits: {}, creatorProfiles: {}, referrals: { codes: {}, wallets: {}, attributions: {}, challenges: {} } };
}

function initialState() { return { ...baseState(), walletAttributionChallenges:{}, walletAttributionRedemptions:{}, custodyMonetaryCaptures:{}, custodyPreparations:{}, custodyPreparationAliases:{}, custodyWalletPartials:{}, purchaseCalls:{}, appTradeReferralQuotes:{}, appTradeReferralReceipts:{}, appTradeReferralPayments:{}, appTradeReferralScans:{}, v3PairedXClaims:{}, mainnetTrades:{}, mainnetTradeCursor:{}, pairLaunches:{}, projectUpdates:{}, launchPostEmails:{}, developerTokenReleases:{}, boostPayments:{}, top100Snapshots:{}, productIssues:{}, supportRequests:{}, adminSettings:{}, adminAudit:{}, adminWithdrawalIntents:{}, adminJwtRevocations:{}, adminWithdrawalRequests:{}, outflowWatch:{}, outflowAlerts:{}, launchServiceQuotes:{}, launchSymbolReservations:{}, v3AllocationResidualPlans:{}, v3AgencyExecutions:{}, v3AgencyPromotions:{}, communityExecutions:{}, manualReferralPayoutClaims:{} }; }

function normalizeState(state) {
  const next = { ...initialState(), ...state };
  next.devnetGenerations||={};next.devnetGenerationLaunchPreparations||={};next.devnetGenerationSources||={};
  next.launchPostEmails ||= {};
  next.projectUpdates ||= {};
  next.developerTokenReleases ||= {};
  next.productIssues ||= {};
  next.supportRequests ||= {};
  next.purchaseCalls ||= {};
  next.mainnetTrades ||= {};
  next.pairLaunches ||= {};
  next.mainnetTradeCursor ||= {};
  next.top100Snapshots ||= {};
  next.adminSettings ||= {};
  next.adminAudit ||= {};
  next.adminWithdrawalIntents ||= {};
  next.launches ||= {};
  next.launchSymbolReservations ||= {};
  next.listings ||= {};
  next.listingQuotes ||= {};
  next.boostQuotes ||= {};
  next.boostReceipts ||= {};
  next.boostPayments ||= {};
  next.launchTierQuotes ||= {};
  next.xPublicTradeShares ||= {};
  next.settlements ||= {};
  next.v3Settlements ||= {};
  next.v3TokenBonusSources ||= {};
  next.v3TokenBonusConversions ||= {};
  next.v3TokenBonusScans ||= {};
  next.v3CommunityFunding ||= {};
  next.v3CreatorRewardFunding ||= {};
  next.v3HolderRewardFunding ||= {};
  next.v3CreatorWalletPayout ||= {};
  next.v3ReferralPayouts ||= {};
  next.appTradeReferralQuotes ||= {}; next.appTradeReferralReceipts ||= {};
  next.appTradeReferralPayments ||= {}; next.appTradeReferralScans ||= {};
  next.v3OperationsPayout ||= {}; next.v3PairedXClaims ||= {};
  next.v3XClaims ||= {};
  next.v3BuybackOrders ||= {};
  next.obligations ||= {};
  next.claims ||= {};
  next.referralClaims ||= {};
  next.payouts ||= {};
  next.collections ||= {};
  next.burnReceipts ||= {};
  next.buybackOrders ||= {};
  next.communityReserveReceipts ||= {};
  next.launchReviews ||= {};
  next.alerts ||= {};
  next.xIntake ||= {};
  next.coinChats ||= {};
  next.shareVisits ||= {};
  next.creatorProfiles ||= {};
  next.referrals ||= { codes: {}, wallets: {}, attributions: {}, challenges: {} };
  next.referrals.codes ||= {};
  next.referrals.wallets ||= {};
  next.referrals.attributions ||= {};
  next.referrals.challenges ||= {};
  next.version = Math.max(4, Number(next.version) || 1);
  return next;
}


export async function migrate(pool) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(81730421)');
    await client.query(await readFile(schemaPath, 'utf8'));
    await client.query('CREATE TABLE IF NOT EXISTS paired_claim_journal(generation_id TEXT NOT NULL,intent_id TEXT NOT NULL,resource_key TEXT NOT NULL,intent_hash TEXT NOT NULL,revision BIGINT NOT NULL CHECK(revision>0),payload JSONB NOT NULL,PRIMARY KEY(generation_id,intent_id))');
    await client.query('CREATE INDEX IF NOT EXISTS paired_claim_journal_resource ON paired_claim_journal(generation_id,resource_key)');
    await client.query('CREATE TABLE IF NOT EXISTS custody_reservations(reservation_id TEXT PRIMARY KEY,genesis_hash TEXT NOT NULL,authority TEXT NOT NULL,generation_id TEXT NOT NULL,family TEXT NOT NULL,message_hash TEXT NOT NULL,maximum_authority_debit NUMERIC(20,0) NOT NULL,reserved_at_ms BIGINT NOT NULL,terminal_slot BIGINT,terminal_at_ms BIGINT,revision BIGINT NOT NULL,payload JSONB NOT NULL,UNIQUE(genesis_hash,authority,message_hash))');
    await client.query('CREATE TABLE IF NOT EXISTS custody_reservation_aliases(genesis_hash TEXT NOT NULL,authority TEXT NOT NULL,alias_key TEXT NOT NULL,reservation_id TEXT NOT NULL REFERENCES custody_reservations(reservation_id),payload JSONB NOT NULL,PRIMARY KEY(genesis_hash,authority,alias_key))');
    const initialized = await client.query('SELECT id FROM state_meta WHERE id = 1');
    if (!initialized.rowCount) {
      const legacy = await client.query('SELECT payload FROM app_state WHERE id = 1');
      const state = normalizeState(legacy.rows[0]?.payload || initialState());
      for (const bucket of buckets) for (const [key, value] of Object.entries(entriesFor(state, bucket))) {
        await client.query('INSERT INTO state_entities (bucket, entity_key, payload) VALUES ($1, $2, $3::jsonb) ON CONFLICT DO NOTHING', [bucket, key, JSON.stringify(value)]);
        if (['launches', 'collections', 'settlements', 'referralClaims'].includes(bucket)) await project(client, bucket, key, value);
      }
      await client.query('INSERT INTO state_meta (id, version, last_indexed_at) VALUES (1, $1, $2)', [state.version, state.lastIndexedAt || null]);
    }
    const directoryVersion = await client.query("SELECT version FROM read_model_versions WHERE name = 'creator-directory'");
    if (!directoryVersion.rowCount || directoryVersion.rows[0].version < 3) {
      await projectCreatorDirectory(client, await readState(client));
      await client.query("INSERT INTO read_model_versions (name, version) VALUES ('creator-directory', 3) ON CONFLICT(name) DO UPDATE SET version=3");
    }
    const receiptCountVersion=await client.query("SELECT version FROM read_model_versions WHERE name='receipt-counts'");
    if(!receiptCountVersion.rowCount) {
      await client.query('DELETE FROM receipt_counts');
      await client.query(`INSERT INTO receipt_counts(bucket,cluster,record_count)
        SELECT bucket,receipt_count_cluster(bucket,payload),count(*) FROM state_entities
        WHERE receipt_count_cluster(bucket,payload) IS NOT NULL GROUP BY bucket,receipt_count_cluster(bucket,payload)`);
      await client.query("INSERT INTO read_model_versions(name,version) VALUES('receipt-counts',1)");
    }
    await client.query(await readFile(resolve(dirname(schemaPath), 'discovery.sql'), 'utf8'));
    await client.query('COMMIT');
  } catch (error) { await client.query('ROLLBACK'); throw error; }
  finally { client.release(); }
}

// PRICE shares the writer login for its fixed reservation journal. Its ledger
// API only consumes public agency funding inputs and sealed launch projections.
// Keep mutable buckets out of the sealed namespaces at the SQL boundary.
async function readPriceState(client) {
  const mutable = ['launches','v3AgencyExecutions','v3Settlements','collections'];
  const projected = ['devnetGenerationLaunchPreparations','devnetGenerationSources'];
  const state = Object.fromEntries([...mutable,...projected,'devnetGenerations'].map(name=>[name,{}]));
  const meta = await client.query('SELECT version, last_indexed_at FROM state_meta WHERE id = 1');
  const {rows} = await client.query(`
    SELECT bucket,entity_key,payload FROM public.state_entities WHERE bucket=ANY($1::text[])
    UNION ALL SELECT bucket,entity_key,payload FROM funded_private.app_sealed_state WHERE bucket=ANY($2::text[])
    UNION ALL SELECT 'devnetGenerations',entity_key,payload FROM funded_private.generation_registry WHERE entity_key='active'`,
    [mutable,projected]);
  for (const {bucket,entity_key,payload} of rows) {
    assert(Object.hasOwn(state,bucket),'Unexpected PRICE projection bucket.');
    Object.defineProperty(state[bucket],entity_key,{value:payload,enumerable:true,writable:true});
  }
  state.version = meta.rows[0]?.version || 4;
  if (meta.rows[0]?.last_indexed_at) state.lastIndexedAt = new Date(meta.rows[0].last_indexed_at).toISOString();
  return state;
}

async function readState(client,isolation=null) {
  if (isolation?.purpose==='price') {
    assert.equal(isolation.component,'custody','Independent PRICE requires the isolated custody writer.');
    return readPriceState(client);
  }
  const privateScans=isolation?.component==='custody'
    ? " WHERE bucket<>'appTradeReferralScans' UNION ALL SELECT 'appTradeReferralScans',quote_id,payload FROM funded_private.trade_referral_scans" : '';
  const meta = await client.query('SELECT version, last_indexed_at FROM state_meta WHERE id = 1');
  const rows = await client.query('SELECT bucket, entity_key, payload FROM public.state_entities'+privateScans+(isolation?" UNION ALL SELECT bucket,entity_key,payload FROM funded_private."+(isolation.component==='custody'?'sealed_entities':'app_sealed_state')+" UNION ALL SELECT 'devnetGenerations'::text AS bucket,entity_key,payload FROM funded_private."+(isolation.component==='custody'?'generation_registry':'generation_history'):''));
  const state = initialState();
  if(isolation?.component==='custody'){state.launchSetupSources={};state.launchSetupServiceQuotes={};state.launchPromotionQuotes={};state.launchPairedQuotes={};}
  state.devnetGenerations={};state.devnetGenerationLaunchPreparations={};state.devnetGenerationSources={};
  state.walletAttributionChallenges={};state.walletAttributionRedemptions={};state.custodyMonetaryCaptures={};state.custodyPreparations={};state.custodyPreparationAliases={};state.custodyWalletPartials={};
  state.version = meta.rows[0]?.version || 4;
  if (meta.rows[0]?.last_indexed_at) state.lastIndexedAt = new Date(meta.rows[0].last_indexed_at).toISOString();
  for (const row of rows.rows) {
    const target = entriesFor(state, row.bucket);
    if (target) target[row.entity_key] = row.payload;
  }
  return state;
}

export async function project(client, bucket, key, item) {
  const tables = { launches: ['launches', 'mint'], collections: ['collections', 'id'], settlements: ['settlements', 'claim_signature'], referralClaims: ['referral_claims', 'id'] };
  if (!tables[bucket]) return;
  if (item == null) {
    const [table, column] = tables[bucket];
    await client.query(`DELETE FROM ${table} WHERE ${column} = $1`, [key]);
    return;
  }
  if (bucket === 'launches') {
    await client.query('INSERT INTO launches (mint, payload, updated_at) VALUES ($1, $2::jsonb, NOW()) ON CONFLICT (mint) DO UPDATE SET payload = EXCLUDED.payload, updated_at = NOW()', [key, JSON.stringify(item)]);
  } else if (bucket === 'collections') {
    await client.query('INSERT INTO collections (id, signature, mint, status, collected_lamports, payload, recorded_at) VALUES ($1, $2, $3, $4, $5, $6::jsonb, COALESCE($7::timestamptz, NOW())) ON CONFLICT (id) DO UPDATE SET signature = EXCLUDED.signature, mint = EXCLUDED.mint, payload = EXCLUDED.payload, status = EXCLUDED.status, collected_lamports = EXCLUDED.collected_lamports', [key, item.signature || null, item.mint || null, item.status || null, item.collectedLamports ?? null, JSON.stringify(item), item.recordedAt || null]);
  } else if (bucket === 'settlements') {
    await client.query('INSERT INTO settlements (claim_signature, status, asset, gross_creator_fees, payload, updated_at) VALUES ($1, $2, $3, $4, $5::jsonb, NOW()) ON CONFLICT (claim_signature) DO UPDATE SET payload = EXCLUDED.payload, status = EXCLUDED.status, gross_creator_fees = EXCLUDED.gross_creator_fees, updated_at = NOW()', [key, item.status || null, item.asset || null, item.grossCreatorFees ?? null, JSON.stringify(item)]);
  } else if (bucket === 'referralClaims') {
    await client.query('INSERT INTO referral_claims (id, status, level, amount, asset, payload, updated_at) VALUES ($1, $2, $3, $4, $5, $6::jsonb, NOW()) ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload, status = EXCLUDED.status, amount = EXCLUDED.amount, updated_at = NOW()', [key, item.status || null, item.level ?? null, item.amount ?? null, item.asset || null, JSON.stringify(item)]);
  }
}

export async function projectCreatorDirectory(client, state, changedIds = null) {
  for (const cluster of ['devnet', 'mainnet-beta', 'testnet']) {
    if (changedIds) await client.query('DELETE FROM creator_directory WHERE cluster = $1 AND creator_id = ANY($2::text[])', [cluster, [...changedIds]]);
    else await client.query('DELETE FROM creator_directory WHERE cluster = $1', [cluster]);
    for (const row of creatorDirectoryRecords(state, cluster)) {
      if (changedIds && !changedIds.has(row.id)) continue;
      const searchText=`${row.handle} ${row.name}`.toLowerCase();
      await client.query('INSERT INTO creator_directory (cluster, creator_id, payload, search_text, search_grams) VALUES ($1, $2, $3::jsonb, $4, $5::text[])',
        [cluster, row.id, JSON.stringify(row), searchText, searchGrams(searchText,true)]);
    }
  }
}

// Legacy ledger writes keep their exclusive lock and projection updates together.
export function createLedgerRepository({ pool, ensureReady,captureOwnedState,isolation=null }) {
  return {
    async readSettlementStatusInputs() {
      await ensureReady();
      // One statement gives the verifier a consistent inventory without reading
      // unrelated payout histories and other growing ledger buckets.
      const { rows } = await pool.query(
        'SELECT bucket, entity_key, payload FROM state_entities WHERE bucket=ANY($1::text[])',
        [['launches','collections','v3Settlements']]
      );
      const inputs = { launches:Object.create(null), collections:Object.create(null), v3Settlements:Object.create(null) };
      for (const { bucket, entity_key, payload } of rows) inputs[bucket][entity_key] = payload;
      return inputs;
    },
    async readDeveloperReleaseStatus(key) {
      await ensureReady();
      const {rows}=await pool.query("SELECT entity_key, payload FROM state_entities WHERE bucket='developerTokenReleases' AND entity_key=ANY($1::text[])",[ ['worker',key] ]);
      return Object.fromEntries(rows.map(row=>[row.entity_key,row.payload]));
    },
    async readHomeFeeInputs() {
      await ensureReady();
      const { rows } = await pool.query(
        "SELECT bucket, entity_key, payload FROM state_entities WHERE bucket IN ('launches', 'collections')"
      );
      const inputs = { launches:Object.create(null), collections:Object.create(null) };
      for (const { bucket, entity_key, payload } of rows) inputs[bucket][entity_key] = payload;
      return inputs;
    },
    async read() {
      await ensureReady();
      const client = await pool.connect();
      try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const state = await readState(client,isolation);
        await client.query('COMMIT');
        return state;
      } catch (error) { await client.query('ROLLBACK'); throw error; }
      finally { client.release(); }
    },
    async readPublicBuckets() {
      await ensureReady();
      const client = await pool.connect();
      try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const meta = await client.query('SELECT version FROM state_meta WHERE id = 1');
        const launches = await client.query('SELECT mint, payload FROM launches');
        const settlements = await client.query('SELECT claim_signature, payload FROM settlements');
        const v3Settlements = await client.query("SELECT entity_key, payload FROM state_entities WHERE bucket='v3Settlements'");
        const collections = await client.query('SELECT id, payload FROM collections');
        const referralClaims = await client.query('SELECT id, payload FROM referral_claims');
        await client.query('COMMIT');
        return {
          version: meta.rows[0]?.version || 4,
          launches: Object.fromEntries(launches.rows.map(row => [row.mint, row.payload])),
          settlements: Object.fromEntries(settlements.rows.map(row => [row.claim_signature, row.payload])),
          v3Settlements: Object.fromEntries(v3Settlements.rows.map(row => [row.entity_key, row.payload])),
          collections: Object.fromEntries(collections.rows.map(row => [row.id, row.payload])),
          referralClaims: Object.fromEntries(referralClaims.rows.map(row => [row.id, row.payload])),
        };
      } catch (error) { await client.query('ROLLBACK'); throw error; }
      finally { client.release(); }
    },
    async update(mutator) {
      await ensureReady();
      const client = await pool.connect();let releaseOwnedState;
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(81730421)');
        const state = await readState(client,isolation);
        releaseOwnedState=captureOwnedState?.(state);
        const before = new Map(buckets.map(bucket => [bucket, new Map(Object.entries(entriesFor(state, bucket)).map(([key, value]) => [key, JSON.stringify(value)]))]));
        const priorIndexedAt = state.lastIndexedAt || null;
        const priorVersion = state.version;
        const output = await mutator(state);
        if(isolation)for(const bucket of DEVNET_PROTECTED_BUCKETS){const previous=before.get(bucket),current=entriesFor(state,bucket);if(JSON.stringify([...previous])===JSON.stringify(Object.entries(current).map(([key,row])=>[key,JSON.stringify(row)])))continue;assert(isolation.component==='custody'&&bucket!=='devnetGenerations','App/runtime cannot mutate sealed SQL authority.');for(const[key,old]of previous)assert(Object.hasOwn(current,key)&&isDeepStrictEqual(current[key],JSON.parse(old)),'Sealed SQL evidence cannot change or disappear.');if(['referralCodes','referralWallets','referralAttributions','walletAttributionChallenges','walletAttributionRedemptions','custodyMonetaryCaptures','custodyPreparations','custodyPreparationAliases','custodyWalletPartials','launchSetupSources','launchSetupServiceQuotes','launchPromotionQuotes','launchPairedQuotes'].includes(bucket))assert(false,'Sealed wallet/capture rows require their fixed private producer repository.');}
        assert(JSON.stringify([...before.get('devnetGenerations')])===JSON.stringify(Object.entries(state.devnetGenerations).map(([key,value])=>[key,JSON.stringify(value)])),'Generation markers require the owned registry CAS; ordinary updates cannot change them.');
        assert(state.devnetGenerationSources&&typeof state.devnetGenerationSources==='object'&&!Array.isArray(state.devnetGenerationSources),'Immutable generation source registry required.');
        for(const [key,value]of before.get('appTradeReferralQuotes')){const old=JSON.parse(value),row=state.appTradeReferralQuotes[key];if(old.generationBinding||row?.generationBinding)assert(row&&isDeepStrictEqual(row,old),'Immutable original trade quote cannot change disappear or adopt generation labels.');}
        for(const [key,row]of Object.entries(state.appTradeReferralQuotes))if(!before.get('appTradeReferralQuotes').has(key)&&row.generationBinding)requireGenerationTradeQuoteInsertion({state,key,row});
        for(const [key,value]of before.get('appTradeReferralReceipts'))if(before.get('devnetGenerationSources').has('app-trade-fee:'+key))assert(isDeepStrictEqual(state.appTradeReferralReceipts[key],JSON.parse(value)),'Immutable native original receipt cannot change or disappear.');
        for(const [key,row]of Object.entries(state.appTradeReferralReceipts))if(!before.get('appTradeReferralReceipts').has(key)&&state.appTradeReferralQuotes[key]?.generationBinding)requireGenerationTradeReceiptInsertion({state,key,row,before});
        for(const [key,value]of before.get('devnetGenerationSources'))assert(Object.hasOwn(state.devnetGenerationSources,key)&&isDeepStrictEqual(state.devnetGenerationSources[key],JSON.parse(value)),'Immutable native generation source cannot change or disappear.');
        for(const [key,row]of Object.entries(state.devnetGenerationSources))if(!before.get('devnetGenerationSources').has(key))(row.key?.kind==='app-trade-fee'?requireGenerationTradeSourceInsertion:requireGenerationLaunchSourceInsertion)({state,key,row,before});
        for(const [key,row]of Object.entries(state.devnetGenerationLaunchPreparations))if(!before.get('devnetGenerationLaunchPreparations').has(key))requireGenerationLaunchPreparationRow(row);
        for(const [key,value]of before.get('devnetGenerationLaunchPreparations')){
          const previous=JSON.parse(value),current=state.devnetGenerationLaunchPreparations[key];
          assert(current&&Object.entries(previous).every(([field,entry])=>Object.hasOwn(current,field)&&isDeepStrictEqual(current[field],entry)),'Immutable native preparation evidence cannot change or disappear.');
        }
        const directoryChanges = new Set();
        for (const bucket of buckets) {
          // Private quote writes belong to their fixed repositories. Never
          // persist mutable ledger references after another awaited write.
          if(bucket==='launchPairedQuotes'||isolation&&bucket==='launchPromotionQuotes')continue;
          const previous = before.get(bucket);
          const current = entriesFor(state, bucket);
          for (const [key, value] of Object.entries(current)) {
            const encoded = JSON.stringify(value);
            if (previous.get(key) === encoded||isolation&&DEVNET_SEALED_BUCKETS.includes(bucket)&&previous.has(key)&&isDeepStrictEqual(value,JSON.parse(previous.get(key)))) continue;
            if (bucket === 'creatorProfiles') directoryChanges.add(key);
            if (bucket === 'launches') {
              const prior = previous.has(key) ? JSON.parse(previous.get(key)) : null;
              if (prior?.xUserId) directoryChanges.add(String(prior.xUserId));
              if (value.xUserId) directoryChanges.add(String(value.xUserId));
            }
            if(isolation?.component==='custody'&&bucket==='appTradeReferralScans'){
              const {requirePrivateTradeScanCheckpoint}=await import('../custody-trade-referral-scans.mjs');
              requirePrivateTradeScanCheckpoint({state,key,row:value});
              await client.query('INSERT INTO funded_private.trade_referral_scans(quote_id,payload) VALUES($1,$2::jsonb) ON CONFLICT (quote_id) DO UPDATE SET payload=EXCLUDED.payload',[key,encoded]);
            }else if(isolation&&DEVNET_SEALED_BUCKETS.includes(bucket))await client.query('INSERT INTO funded_private.sealed_entities(bucket,entity_key,payload) VALUES($1,$2,$3::jsonb)',[bucket,key,encoded]);else await client.query('INSERT INTO public.state_entities (bucket, entity_key, payload) VALUES ($1, $2, $3::jsonb) ON CONFLICT (bucket, entity_key) DO UPDATE SET payload = EXCLUDED.payload', [bucket, key, encoded]);
            await project(client, bucket, key, value);
          }
          for (const key of previous.keys()) if (!Object.hasOwn(current, key)) {
            if (bucket === 'creatorProfiles') directoryChanges.add(key);
            if (bucket === 'launches') {
              const prior = JSON.parse(previous.get(key));
              if (prior.xUserId) directoryChanges.add(String(prior.xUserId));
            }
            assert(isolation?.component!=='custody'||bucket!=='appTradeReferralScans','Private trade scans cannot disappear.');
            assert(!isolation||!DEVNET_PROTECTED_BUCKETS.includes(bucket),'Sealed SQL evidence cannot be deleted.');await client.query('DELETE FROM public.state_entities WHERE bucket = $1 AND entity_key = $2', [bucket, key]);
            await project(client, bucket, key, null);
          }
        }
        if (directoryChanges.size) await projectCreatorDirectory(client, state, directoryChanges);
        if (state.version !== priorVersion || state.lastIndexedAt !== priorIndexedAt) await client.query('UPDATE state_meta SET version = $1, last_indexed_at = $2 WHERE id = 1', [state.version, state.lastIndexedAt || null]);
        await client.query('COMMIT');
        return output;
      } catch (error) { await client.query('ROLLBACK'); throw error; }
      finally { releaseOwnedState?.();client.release(); }
    },
  };
}
