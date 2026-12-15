// Only for brand new, network-none Docker volumes. No external credential,
// existing generation, chain baseline override or live wallet is accepted.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { Keypair, PublicKey } from '@solana/web3.js';
import { CONFIGURED_DEVNET_PROGRAM as program } from '../../configured-devnet-program.js';
import { APPROVED_PROTOCOL_FEE_SPLIT } from '../../distribution-policy.js';
import { DEFAULT_SERVICE_FEES } from '../../service-fees.js';
import { createTradeReferralPolicy } from '../../app-trade-referrals.js';
import { pumpKeeperPolicy } from '../../server/custody-native-pump-collection-adapter.mjs';
import { validatePriceSignerConfig } from '../../server/price-signer-service.mjs';
import { V3_DEVNET_FUNDED_MINT, V3_DEVNET_FUNDED_POOL } from '../../server/buyback-assets.mjs';
import { canonicalGenerationJSON as canonical, devnetGenerationConfigurationDigest as pin,
  parseDevnetGenerationPolicy, DEVNET_GENERATION_POLICY_PATH } from '../../server/devnet-generation-policy.mjs';

export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const secret = () => randomBytes(32).toString('hex');
const disposableAddress = () => String(Keypair.generate().publicKey);
const policyRoot = '/run/funded-devnet-generation/', privateRoot = '/run/devnet-private/';
export const database = 'devnet_local_qualification';
export const roles = Object.freeze({ ownerRole: 'qa_owner', appRole: 'qa_app',
  custodyWriterRole: 'qa_writer', provisionerRole: 'qa_provisioner' });
export const genesisHash = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
export const canaryDisabledSwitches = Object.freeze([
  'FUNDED_V3_AUTO_SETTLEMENT_ENABLED','FUNDED_V3_AUTO_DISBURSEMENT_ENABLED',
  'FUNDED_V3_COMMUNITY_FUNDING_ENABLED','FUNDED_V3_CREATOR_REWARD_FUNDING_ENABLED',
  'FUNDED_V3_OPERATIONS_PAYOUT_ENABLED','FUNDED_V3_CREATOR_WALLET_PAYOUT_ENABLED',
  'FUNDED_V3_REFERRAL_PAYOUT_ENABLED','FUNDED_APP_TRADE_REFERRALS_ENABLED'
]);

export function createLocalCandidate({systemIdentifier,...facts}) {
  assert(/^[1-9][0-9]{12,19}$/.test(systemIdentifier));
  return createCandidateTemplate({...facts,databaseServerIdentitySha256:digest(systemIdentifier)});
}

export function createCandidateTemplate({ sourceSha256, databaseServerIdentitySha256, baseline, authority, priceSigner, standardAgency, reserveTable, priceReview, publicRoles, canary=false }) {
  assert(typeof canary==='boolean','Canary selector must be boolean.');
  assert(/^[0-9a-f]{64}$/.test(sourceSha256) && /^[0-9a-f]{64}$/.test(databaseServerIdentitySha256));
  for (const identity of [authority, priceSigner]) assert(PublicKey.isOnCurve(new PublicKey(identity).toBytes()));
  assert(![authority, program.upgradeAuthority].includes(priceSigner));
  const passwords = Object.fromEntries([roles.appRole,roles.custodyWriterRole,roles.provisionerRole].map(name => [name, secret()]));
  const url = role => 'postgresql://' + role + ':' + passwords[role] + '@localhost/' + database + '?host=%2Fvar%2Frun%2Fpostgresql';
  const appUrl = url(roles.appRole), writerUrl = url(roles.custodyWriterRole), operatorUrl = url(roles.provisionerRole);
  const api = secret() + '\n', peer = secret() + '\n', wallet = secret() + '\n';
  const rewardPath = '/ledger/automatic-rewards.json';
  const tradeBps = DEFAULT_SERVICE_FEES.tradeBps, policyRevision = 1;
  const {keeper, treasury, referralVault, operationsRecipient} = publicRoles ?? {
    keeper: disposableAddress(), treasury: disposableAddress(), referralVault: disposableAddress(), operationsRecipient:disposableAddress()
  };
  assert(typeof operationsRecipient==='string' && String(new PublicKey(operationsRecipient))===operationsRecipient
    && operationsRecipient!==String(PublicKey.default),'Canonical Devnet operations recipient required.');
  assert.equal(new Set([keeper,treasury,referralVault,authority,priceSigner,operationsRecipient]).size,6);
  const generation = {
    generationId: 'local-qa-' + randomBytes(12).toString('hex'), cluster: 'devnet', genesisHash, baseline,
    deployment: { programId: program.programId, programDataSha256: program.programDataSha256, authority, keeper },
    storage: { databaseName: database, databaseRole: roles.appRole, databaseServerIdentitySha256,
      rewardFilePathSha256: digest(rewardPath), isolation: { version: 2, schema: 'funded_private', ...roles } },
    // This container has no legacy sources or historical financial authority.
    quarantine: { managedSourceMints: [], closedQaSourceMints: [], closedCaseInventorySha256: digest(canonical([])) },
    appTradeFees: { treasury, referralVault, tradeBps, policyRevision,
      policyHash: digest(canonical({ policy: createTradeReferralPolicy(APPROVED_PROTOCOL_FEE_SPLIT), policyRevision, tradeBps })) }
  };
  const keeperPolicy = canonical(pumpKeeperPolicy(generation,{generationIdentityDigest:digest(canonical(generation))})) + '\n';
  const service = canonical({ version: 1, kind: 'standard-v3-launch-setup', generationId: generation.generationId,
    generationIdentityDigest: digest(canonical(generation)), programId: program.programId,
    programDataSha256: program.programDataSha256, authority, recipient: generation.appTradeFees.treasury,
    ...(standardAgency ? { standardAgency } : {}), serviceFees: { policy: DEFAULT_SERVICE_FEES, revision: 0 } }) + '\n';
  const defaultPrice = canonical({ cluster: 'devnet', maxDailyLamports: '50000000', programs: [{
    programId: program.programId, programDataSha256: program.programDataSha256, authority,
    upgradeAuthority: program.upgradeAuthority, mint: String(V3_DEVNET_FUNDED_MINT), pool: String(V3_DEVNET_FUNDED_POOL),
    assetConfiguration: 'onchain-v1', maxOrderLamports: '10000000', allowCurve: false, allowOwnCoin: true
  }] }) + '\n';
  const price = priceReview ?? defaultPrice;
  if (priceReview !== undefined) {
    // Only these public fields may cross the process boundary. The review
    // supplies limits, never identities, executable code, signers or endpoints.
    const config = JSON.parse(priceReview), row = config.programs[0];
    const expected = JSON.parse(defaultPrice);
    expected.maxDailyLamports = config.maxDailyLamports;
    expected.programs[0].maxOrderLamports = row.maxOrderLamports;
    expected.programs[0].allowCurve = row.allowCurve;
    assert.deepEqual(config,expected);
    assert.equal(priceReview,JSON.stringify(config,null,2)+'\n');
    validatePriceSignerConfig(config,new PublicKey(priceSigner));
  }
  const base = { SOLANA_CLUSTER: 'devnet', VITE_SOLANA_CLUSTER: 'devnet', FUNDED_SKIP_LOCAL_ENV: 'true',
    FUNDED_BUILD_ID: sourceSha256.slice(0,40), AUTOMATIC_REWARD_STORE_PATH: rewardPath, SOLANA_RPC_URL: 'http://127.0.0.1:18891',
    FUNDED_DEVNET_GENERATION_POLICY_FILE: DEVNET_GENERATION_POLICY_PATH,
    FUNDED_V3_FEE_ROUTER_PROGRAM_ID: program.programId, FUNDED_V3_PROGRAM_DATA_SHA256: program.programDataSha256 };
  const reader = { ...base, DATABASE_URL: appUrl };
  const custody = { ...reader, FUNDED_CUSTODY_DATABASE_URL_FILE: privateRoot + 'custody-url',
    FUNDED_CUSTODY_DATABASE_URL_SHA256: digest(writerUrl + '\n'), PRICE_SIGNER_CONFIG_FILE: policyRoot + 'price.json',
    PRICE_SIGNER_CONFIG_SHA256: digest(price), FUNDED_DEVNET_BUYBACK_PRICE_SIGNER: priceSigner,
    FUNDED_PRICE_PEER_TOKEN_FILE: privateRoot + 'peer-token' };
  // The restricted profile still supports Standard collection readiness.
  // Creator, mint, time window and total spend remain operator constraints.
  const monetary = { FUNDED_V3_COLLECTION_ENABLED:'true', FUNDED_V3_SETTLEMENT_ENABLED:'true',
    ...Object.fromEntries(canaryDisabledSwitches.map(key=>[key,canary?'false':'true'])),
    FUNDED_V3_OPERATIONS_RECIPIENT:operationsRecipient,
    DEVNET_METADATA_ORIGIN: 'https://funded.vip', FUNDED_TRADE_FEE_OWNER: treasury,
    ...(reserveTable ? { FUNDED_LAUNCH_RESERVE_LOOKUP_TABLE: reserveTable } : {}),
    FUNDED_SIGNER_TOKEN_FILE: privateRoot + 'api-token', FUNDED_API_ONLY: 'true',
    FUNDED_WALLET_IDENTITY_URL: 'http://127.0.0.1:18892', FUNDED_WALLET_IDENTITY_TOKEN_FILE: privateRoot + 'wallet-token' };
  const env = {
    app: { ...reader, ...monetary, FUNDED_API_TOKEN: secret(), HOST: '127.0.0.1', PORT: '18890', FUNDED_LIVE_DATA: 'false', FUNDED_DEVNET_GENERATION_CUSTODY_API: 'true', FUNDED_SIGNER_URL: 'http://127.0.0.1:18893' },
    primary: { ...custody, ...monetary, FUNDED_DEVNET_GENERATION_RESIDENT: 'true', FUNDED_PRICE_PEER_URL: 'http://127.0.0.1:18894',
      FUNDED_CUSTODY_KEEPER_POLICY_FILE: policyRoot + 'keeper.json', FUNDED_CUSTODY_KEEPER_POLICY_SHA256: digest(keeperPolicy),
      FUNDED_LAUNCH_SERVICE_POLICY_FILE: policyRoot + 'service.json', FUNDED_LAUNCH_SERVICE_POLICY_SHA256: digest(service),
      FUNDED_SERVICE_FEE_RECIPIENT: generation.appTradeFees.treasury, FUNDED_V3_LAUNCH_ENABLED: 'true',
      ...(standardAgency ? { FUNDED_V3_AGENCY_ENABLED: 'true' } : {}) },
    // An intentionally absent signing-key mount makes financial use impossible.
    price: { ...custody, FUNDED_DEVNET_GENERATION_PRICE_RESIDENT: 'true', PRICE_SIGNER_KEY_FILE: privateRoot + 'price-key' },
    operator: { ...base, DATABASE_POOL_MAX: '1', FUNDED_DEVNET_GENERATION_OPERATOR: 'true',
      FUNDED_DEVNET_GENERATION_OPERATOR_DATABASE_URL_FILE: privateRoot + 'operator-url',
      FUNDED_DEVNET_GENERATION_OPERATOR_DATABASE_URL_SHA256: digest(operatorUrl + '\n') }
  };
  const policy = parseDevnetGenerationPolicy({ version: 3, generation, runtimeRelease: {
    serial: 1, previousReleaseDigest: null, build: base.FUNDED_BUILD_ID, configurationSha256: pin(env.app),
    databaseUrlSha256: digest(appUrl), custodyDatabaseUrlSha256: digest(writerUrl), residentConfigurationSha256: pin(env.primary),
    operatorConfigurationSha256: pin(env.operator), priceConfigurationSha256: pin(env.price)
  } });
  const bytes = canonical(policy) + '\n';
  for (const environment of Object.values(env)) environment.FUNDED_DEVNET_GENERATION_POLICY_SHA256 = digest(bytes);
  const files = {
    public: { 'policy.json': bytes, 'service.json': service, 'price.json': price, 'keeper.json': keeperPolicy },
    operator: { 'operator-url': operatorUrl + '\n' },
    app: { 'api-token': api, 'wallet-token': wallet },
    primary: { 'custody-url': writerUrl + '\n', 'api-token': api, 'wallet-token': wallet, 'peer-token': peer },
    price: { 'custody-url': writerUrl + '\n', 'peer-token': peer }
  };
  return { policy, files, env, passwords };
}
