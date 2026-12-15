import pg from 'pg';
import {observePostgresDurability,originalProcessStore} from './process-store-ownership.mjs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {requireGenerationRegistryTransaction} from './devnet-generation-registry.mjs';
import { pgPoolConfig } from './db-config.mjs';
import { migrate, createLedgerRepository } from './postgres/ledger.mjs';
import { createReceiptsRepository } from './postgres/receipts.mjs';
import { createCreatorsRepository } from './postgres/creators.mjs';
import { createAccountsRepository } from './postgres/accounts.mjs';
import { createAssetsRepository } from './postgres/assets.mjs';
import { createDiscoveryRepository } from './postgres/discovery.mjs';
import { createBoostRepository } from './postgres/boosts.mjs';
import {createPairedClaimRepository} from './postgres/paired-claims.mjs';
import {createCustodyReservationRepository} from './postgres/custody-reservations.mjs';
import {assertDevnetPostgresIsolation} from './postgres/isolation.mjs';
import {createCustodyHistoryReader} from './postgres/custody-history.mjs';
import {createWalletReferralIdentityRepository} from './postgres/wallet-referral-identities.mjs';
import {createLaunchSetupRepository} from './postgres/launch-setup.mjs';
import {createLaunchServiceQuoteRepository} from './postgres/launch-service-quotes.mjs';
import {createCustodyPreparationRepository} from './postgres/custody-preparations.mjs';
import {createLaunchPromotionQuoteRepository} from './postgres/launch-promotion-quotes.mjs';
import {createPairedLaunchQuoteRepository} from './postgres/paired-launch-quotes.mjs';
import {createAgencyDeliveryOutboxRepository} from './postgres/agency-delivery-outbox.mjs';
import {requireDevnetGenerationPolicy,requireDevnetGenerationIsolation,assertDevnetGenerationEffectiveConfig,assertDevnetGenerationResidentEffectiveConfig,devnetGenerationEnvironmentData,assertDevnetGenerationPriceEffectiveConfig} from './devnet-generation-policy.mjs';
import {validateDevnetGenerationResidentSelection} from './devnet-generation-resident.mjs';
import {requireDevnetGenerationCustodyBootstrap} from './devnet-generation-custody.mjs';

import {validateDevnetGenerationPriceSelection,requireDevnetGenerationPriceBootstrap} from './devnet-generation-price.mjs';
const { Pool } = pg;
const owners=new WeakMap(),generationStates=new WeakMap();
function archiveOwner(store){const actual=originalProcessStore(store),owned=owners.get(actual);assert(owned&&!owned.closed,'Actual owned original PostgreSQL archive repository required; closed ownership refuses.');for(const [name,method]of owned.methods)assert.equal(actual[name],method,'Owned PostgreSQL repository method changed.');return owned;}
function owner(store){const owned=archiveOwner(store);assert(!owned.poisoned,'Actual owned PostgreSQL repository required; closed/uncertain ownership refuses.');return owned;}
export function requirePostgresStoreIdentity(store){return owner(store).identity;}
export function requirePostgresGenerationHistoryReader(store,policy){const saved=owner(store);assert(saved.historyPolicy===policy,'Actual immutable legacy generation history reader required.');return saved.identity;}
function writerOwner(store,{price=false}={}){const owned=owner(store);assert(owned.isolation?.component==='custody'&&owned.isolationReady&&(price||owned.isolation.purpose!=='price'),'Actual initialized isolated primary custody writer required.');return owned;}
export function requireOwnedPairedClaimRepository(store){const owned=writerOwner(store);assert(owned.pairedClaims,'Owned private paired claim repository required.');return owned.pairedClaims;}
export function requireOwnedCustodyReservationRepository(store){const owned=writerOwner(store,{price:true});assert(owned.custodyReservations,'Owned private custody reservation repository required.');return owned.custodyReservations;}
export function requireOwnedWalletReferralIdentityRepository(store){const owned=writerOwner(store);assert(owned.walletReferrals,'Owned private wallet identity repository required.');return owned.walletReferrals;}
export function requireOwnedCustodyPreparationRepository(store){const owned=writerOwner(store);assert(owned.custodyPreparations,'Owned private custody preparation repository required.');return owned.custodyPreparations;}
export function requireOwnedLaunchSetupRepository(store){const owned=writerOwner(store);assert(owned.launchSetup,'Owned private launch setup repository required.');return owned.launchSetup;}
export function requireOwnedLaunchServiceQuoteRepository(store){const owned=writerOwner(store);assert(owned.launchServiceQuotes,'Owned private launch service quote repository required.');return owned.launchServiceQuotes;}
export function requireOwnedPairedLaunchQuoteRepository(store){const owned=writerOwner(store);assert(owned.launchPairedQuotes,'Owned private paired launch quote repository required.');return owned.launchPairedQuotes;}
export function requireOwnedLaunchPromotionQuoteRepository(store){const owned=writerOwner(store);assert(owned.launchPromotionQuotes,'Owned private launch promotion quote repository required.');return owned.launchPromotionQuotes;}
export function requireOwnedAgencyDeliveryOutboxRepository(store){const owned=writerOwner(store);assert(owned.agencyDeliveryOutbox,'Owned private agency delivery outbox repository required.');return owned.agencyDeliveryOutbox;}
export function requireOwnedCustodyHistoryReader(store){const owned=owner(store);assert(owned.isolation?.component==='app'&&owned.isolationReady&&owned.custodyHistory,'Actual initialized isolated app history reader required.');return owned.custodyHistory;}
export async function assertPostgresStoreIsolationCurrent(store){const owned=owner(store);if(owned.isolation){await owned.ensureReady();owner(store);}return owned.isolation?Object.freeze({component:owned.isolation.component,policy:owned.isolation.policy}):null;}
export function requirePostgresStoreIsolation(store){const owned=owner(store);assert(owned.isolation&&owned.isolationReady,'Actual initialized SQL isolation required.');return Object.freeze({component:owned.isolation.component,policy:owned.isolation.policy});}
export function requireOwnedPostgresGenerationState(state,store){const saved=generationStates.get(state),owned=owner(store);assert(saved&&saved.store===originalProcessStore(store)&&saved.identity===owned.identity,'Actual owned PostgreSQL generation producer transaction required.');}
export async function inspectPostgresStoreIdentity(store){
  const owned=owner(store);await owned.ensureReady();const {rows}=await owned.pool.query("SELECT current_database() AS database,current_user AS role,(SELECT system_identifier::text FROM pg_control_system()) AS server");
  assert(rows.length===1&&/^\d+$/.test(rows[0].server),'Actual PostgreSQL server identity unavailable.');
  return Object.freeze({...owned.identity,databaseName:rows[0].database,databaseRole:rows[0].role,databaseServerIdentitySha256:createHash('sha256').update(rows[0].server).digest('hex')});
}
async function generationDurability(owned,client){
  const {rows}=await client.query("SELECT current_setting('synchronous_commit') AS sync,current_setting('fsync') AS fsync,current_setting('full_page_writes') AS full");
  const safe=rows[0]?.sync==='on'&&rows[0].fsync==='on'&&rows[0].full==='on';if(!safe)owned.poisoned=true;
  assert(safe,'Generation transaction requires synchronous_commit/fsync/full_page_writes ON.');
}
// Narrow marker transactions, using the canonical ledger's SAME advisory lock.
// Neither SQL nor the native pool/connection is exposed to caller callbacks.
export async function transactPostgresGeneration(store,mutator,{readOnly=false}={}){
  const kind=readOnly?null:requireGenerationRegistryTransaction(mutator);
  const owned=owner(store);await owned.ensureReady();assert((!owned.isolation&&!owned.historyPolicy)||readOnly,'Isolated/legacy generation markers/releases require explicit operator provisioning, never runtime writes.');const client=await owned.pool.connect();let began=false,finalizing=false;
  try{
    await client.query(readOnly?'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY':'BEGIN');began=true;
    if(!readOnly){await generationDurability(owned,client);await client.query('SELECT pg_advisory_xact_lock(81730421)');}
    const {rows}=await client.query(owned.isolation||owned.historyPolicy?.version===3?'SELECT entity_key,payload FROM funded_private.'+(owned.isolation?.component==='custody'?'generation_registry':'generation_history'):"SELECT entity_key,payload FROM state_entities WHERE bucket='devnetGenerations'");
    const before=Object.fromEntries(rows.map(row=>[row.entity_key,row.payload])),state=structuredClone(before),output=await mutator(state);
    if(kind==='provision'){
      const prior=await client.query("SELECT EXISTS(SELECT 1 FROM state_entities WHERE bucket<>'devnetGenerations' AND NOT(bucket='adminSettings' AND entity_key=ANY($1::text[]))) OR EXISTS(SELECT 1 FROM paired_claim_journal) OR EXISTS(SELECT 1 FROM custody_reservations) OR EXISTS(SELECT 1 FROM custody_reservation_aliases) OR EXISTS(SELECT 1 FROM launches) OR EXISTS(SELECT 1 FROM collections) OR EXISTS(SELECT 1 FROM settlements) OR EXISTS(SELECT 1 FROM referral_claims) OR EXISTS(SELECT 1 FROM app_state) AS financial",[['protocolFeePolicy','serviceFees','appLimits']]);
      assert(prior.rows[0].financial===false,'Initial generation PG must have no prior financial/unknown state.');
    }
    if(readOnly)assert(JSON.stringify(state)===JSON.stringify(before),'Generation read cannot mutate state.');
    else{
      assert(Object.keys(before).every(key=>Object.hasOwn(state,key)),'Generation marker cannot be deleted.');
      for(const [key,value]of Object.entries(state))if(JSON.stringify(value)!==JSON.stringify(before[key]))await client.query("INSERT INTO state_entities(bucket,entity_key,payload) VALUES('devnetGenerations',$1,$2::jsonb) ON CONFLICT(bucket,entity_key) DO UPDATE SET payload=EXCLUDED.payload",[key,JSON.stringify(value)]);
    }
    if(!readOnly)await generationDurability(owned,client);
    finalizing=true;const ack=await client.query('COMMIT');assert.equal(ack.command,'COMMIT','Generation commit acknowledgement unconfirmed.');began=false;if(!readOnly||Object.keys(before).length)owned.generationActive=true;return output;
  }catch(error){if(finalizing||error.code!=='ERR_ASSERTION')owned.poisoned=true;if(began){try{await client.query('ROLLBACK');}catch{owned.poisoned=true;}}throw error;}
  finally{client.release();}
}

export function createPostgresStore(databaseUrl,options={}) {
 assert(options&&Object.getPrototypeOf(options)===Object.prototype&&Object.keys(options).every(name=>['policy','env'].includes(name)),'PostgreSQL reader accepts no alternate pool or constructor.');for(const descriptor of Object.values(Object.getOwnPropertyDescriptors(options)))assert(Object.hasOwn(descriptor,'value'),'PostgreSQL reader accepts data dependencies only.');
 let isolation=null,historyPolicy=null,env=process.env;if(options.policy!=null){const policy=options.policy;requireDevnetGenerationPolicy(policy);env=devnetGenerationEnvironmentData(options.env||process.env);if(validateDevnetGenerationPriceSelection(env))assertDevnetGenerationPriceEffectiveConfig(policy,env);else if(validateDevnetGenerationResidentSelection(env))assertDevnetGenerationResidentEffectiveConfig(policy,env);else assertDevnetGenerationEffectiveConfig(policy,env);assert.equal(createHash('sha256').update(databaseUrl).digest('hex'),policy.runtimeRelease.databaseUrlSha256,'Actual app reader credential differs.');if(policy.version===3&&policy.generation.storage.isolation.version===2){requireDevnetGenerationIsolation(policy);isolation={policy,component:'app',env};}else historyPolicy=policy;}
 return createOwnedPostgresStore(databaseUrl,{isolation,historyPolicy,env});
}
export async function createDevnetCustodyPostgresStore(bootstrap){const saved=requireDevnetGenerationCustodyBootstrap(bootstrap);let store;try{store=createOwnedPostgresStore(saved.databaseUrl,{isolation:{policy:saved.policy,component:'custody',env:saved.env},env:saved.env});await store.health();writerOwner(store);return store;}catch{if(store)await store.close();throw Object.assign(new Error('Isolated custody database role/catalog initialization refused.'),{code:'DEVNET_CUSTODY_DATABASE_UNAVAILABLE',status:503});}}
export async function createDevnetPricePostgresStore(bootstrap){const saved=requireDevnetGenerationPriceBootstrap(bootstrap);assert(saved.component==='custody','Actual independent PRICE writer bootstrap required.');let store;try{store=createOwnedPostgresStore(saved.databaseUrl,{isolation:{policy:saved.policy,component:'custody',purpose:'price',env:saved.env},env:saved.env});await store.health();writerOwner(store,{price:true});return store;}catch{if(store)await store.close();throw Object.assign(new Error('Isolated PRICE database role/catalog initialization refused.'),{code:'DEVNET_PRICE_DATABASE_UNAVAILABLE',status:503});}}
function createOwnedPostgresStore(databaseUrl,{isolation,historyPolicy=null,env}) {
  if(isolation)isolation=Object.freeze({...isolation});
  let nativeOwner;
  let config;try{config=pgPoolConfig(databaseUrl,env);}catch(error){if(isolation)throw Error('Isolated PostgreSQL connection configuration is invalid.');throw error;}
  if(historyPolicy){const url=new URL(config.connectionString);assert(!url.searchParams.has('options'),'Legacy history connection refuses alternate session options.');url.searchParams.set('options','-c default_transaction_read_only=on -c search_path=pg_catalog,public,pg_temp');config.connectionString=url.toString();}
  const pool = observePostgresDurability(new Pool({...config,...(isolation?{options:'-c search_path=pg_catalog,public,pg_temp'}:{})}),{
    onUncertain:()=>{if(nativeOwner)nativeOwner.poisoned=true;},
    beforeWriteCommit:query=>nativeOwner?.generationActive?generationDurability(nativeOwner,{query}):undefined,
  });
  // An idle connection can fail independently of a request. Never log connection URLs.
  pool.on('error', () => console.error(JSON.stringify({ event: 'database_idle_connection_failure' })));
  let ready;
  let rpcCharges = 0;
  let marketWrites = 0;
  const ensureReady = async () => {if(historyPolicy){archiveOwner(store);const result=await pool.query('SHOW transaction_read_only');assert(result.rows[0]?.transaction_read_only==='on','Legacy generation history connection must remain readonly.');return;}if(isolation){archiveOwner(store);try{await assertDevnetPostgresIsolation(pool,isolation);nativeOwner.isolationReady=true;}catch(error){nativeOwner.poisoned=true;if(error.code==='ERR_ASSERTION')throw error;throw Error('Isolated PostgreSQL connection/catalog is unavailable.');}return;}ready ||= migrate(pool).catch(error => { ready = undefined;if(owners.has(store))owners.get(store).poisoned=true;throw error; }); await ready; };
  const store = {
    ...createLedgerRepository({ pool, ensureReady,isolation,captureOwnedState:state=>{const owned=archiveOwner(store);generationStates.set(state,{store,identity:owned.identity});return()=>generationStates.delete(state);} }),
    ...createReceiptsRepository({ pool, ensureReady }),
    ...createCreatorsRepository({ pool, ensureReady }),
    ...createAccountsRepository({ pool, ensureReady }),
    ...createAssetsRepository({ pool, ensureReady }),
    ...createDiscoveryRepository({ pool, ensureReady }),
    ...createBoostRepository({ pool, ensureReady }),
    async health() { await ensureReady(); await pool.query({ text: 'SELECT 1', query_timeout: 3000 }); return true; },
    async readMarketActivity(mint, cluster) {
      await ensureReady();
      const result = await pool.query('SELECT payload FROM market_activity WHERE mint = $1 AND cluster = $2', [mint, cluster]);
      return result.rows[0]?.payload || null;
    },
    async writeMarketActivity(mint, cluster, data) {
      await ensureReady();
      await pool.query('INSERT INTO market_activity (mint, cluster, payload, observed_at) VALUES ($1, $2, $3::jsonb, $4) ON CONFLICT (mint, cluster) DO UPDATE SET payload = EXCLUDED.payload, observed_at = EXCLUDED.observed_at', [mint, cluster, JSON.stringify(data), data.observedAt]);
      if (++marketWrites % 100 === 0) await pool.query("DELETE FROM market_activity WHERE observed_at < NOW() - INTERVAL '7 days'");
    },
    async chargeRpcRate(clientKey, units, limit, windowStart) {
      if (!Number.isSafeInteger(units) || !Number.isSafeInteger(limit) || units <= 0 || units > limit || !Number.isSafeInteger(windowStart)) return false;
      await ensureReady();
      const result = await pool.query('INSERT INTO rpc_rate_limits (client_key, window_start, units) VALUES ($1, $2, $3) ON CONFLICT (client_key, window_start) DO UPDATE SET units = rpc_rate_limits.units + EXCLUDED.units WHERE rpc_rate_limits.units + EXCLUDED.units <= $4 RETURNING units', [clientKey, windowStart, units, limit]);
      if (++rpcCharges % 1000 === 0) await pool.query('DELETE FROM rpc_rate_limits WHERE window_start < $1', [windowStart - 3_600_000]);
      return result.rowCount > 0;
    },
    async close() { const owned=owners.get(store);if(owned.closed)return;owned.pairedClaims?.stop();owned.custodyReservations?.stop();owned.custodyHistory?.stop();owned.walletReferrals?.stop();owned.custodyPreparations?.stop();owned.launchSetup?.stop();owned.launchServiceQuotes?.stop();owned.launchPromotionQuotes?.stop();owned.launchPairedQuotes?.stop();owned.agencyDeliveryOutbox?.stop();await Promise.all([owned.pairedClaims?.drain(),owned.custodyReservations?.drain(),owned.custodyHistory?.drain(),owned.walletReferrals?.drain(),owned.custodyPreparations?.drain(),owned.launchSetup?.drain(),owned.launchServiceQuotes?.drain(),owned.launchPromotionQuotes?.drain(),owned.launchPairedQuotes?.drain(),owned.agencyDeliveryOutbox?.drain()]);owned.closed=true;await pool.end(); },
    filePath: null,
    databaseUrl:isolation?.component==='custody'?null:databaseUrl,
  };
  if(historyPolicy){const refuse=async()=>{throw Error('Legacy generation history is readonly.');};store.update=refuse;store.transaction=refuse;}
  if(isolation?.purpose==='price'){const refuse=async()=>{throw Error('Independent PRICE store is readonly outside its private reservation journal.');};for(const[name,method]of Object.entries(store))if(typeof method==='function'&&!['read','readMetadata','health','close'].includes(name))store[name]=refuse;store.transaction=refuse;}
  nativeOwner={pool,ensureReady,isolation,historyPolicy,isolationReady:false,closed:false,poisoned:false,identity:Object.freeze({databaseUrlSha256:createHash('sha256').update(databaseUrl).digest('hex')}),methods:Object.entries(store).filter(([,method])=>typeof method==='function')};owners.set(store,nativeOwner);
  const assertIsolation=async(client,{archiveOnly=false}={})=>{const actual=archiveOnly?archiveOwner(store):owner(store);assert(actual.isolation?.component==='custody','Actual isolated custody writer SQL ownership required.');try{return await assertDevnetPostgresIsolation(client,actual.isolation);}catch(error){actual.poisoned=true;throw error;}};
  owners.get(store).pairedClaims=createPairedClaimRepository({pool,ensureReady,assertOwned:()=>owner(store),assertIsolation,onPoison:()=>{owners.get(store).poisoned=true;}});
  nativeOwner.custodyReservations=createCustodyReservationRepository({pool,ensureReady,assertOwned:()=>owner(store),assertArchiveOwned:()=>archiveOwner(store),assertIsolation,onPoison:()=>{nativeOwner.poisoned=true;}});
  nativeOwner.custodyHistory=createCustodyHistoryReader({pool,ensureReady,assertOwned:()=>{const actual=owner(store);assert(actual.isolation?.component==='app'&&actual.isolationReady,'Actual isolated app reader required.');},assertIsolation:async client=>{const actual=owner(store);assert(actual.isolation?.component==='app','App history cannot use a writer pool.');try{return await assertDevnetPostgresIsolation(client,actual.isolation);}catch(error){actual.poisoned=true;throw error;}}});
  nativeOwner.walletReferrals=createWalletReferralIdentityRepository({pool,ensureReady,assertOwned:()=>writerOwner(store),assertIsolation});
  nativeOwner.custodyPreparations=createCustodyPreparationRepository({pool,ensureReady,assertOwned:()=>writerOwner(store),assertArchiveOwned:()=>archiveOwner(store),assertIsolation,onPoison:()=>{nativeOwner.poisoned=true;}});
  nativeOwner.launchSetup=createLaunchSetupRepository({pool,ensureReady,assertOwned:()=>writerOwner(store),assertIsolation,onPoison:()=>{nativeOwner.poisoned=true;}});
  nativeOwner.launchServiceQuotes=createLaunchServiceQuoteRepository({pool,ensureReady,assertOwned:()=>writerOwner(store),assertIsolation,onPoison:()=>{nativeOwner.poisoned=true;}});
  if(isolation?.component==='custody'&&isolation.purpose!=='price')
    nativeOwner.launchPairedQuotes=createPairedLaunchQuoteRepository({pool,ensureReady,assertOwned:()=>writerOwner(store),assertIsolation,onPoison:()=>{nativeOwner.poisoned=true;}});
  nativeOwner.launchPromotionQuotes=createLaunchPromotionQuoteRepository({pool,ensureReady,assertOwned:()=>writerOwner(store),assertIsolation,onPoison:()=>{nativeOwner.poisoned=true;}});
  nativeOwner.agencyDeliveryOutbox=createAgencyDeliveryOutboxRepository({pool,ensureReady,assertOwned:()=>writerOwner(store),assertIsolation,onPoison:()=>{nativeOwner.poisoned=true;}});
  pool.on('error',()=>{owners.get(store).poisoned=true;});return store;
}
