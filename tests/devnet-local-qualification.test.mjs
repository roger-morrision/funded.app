import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair } from '@solana/web3.js';
import { build } from 'vite';
import { browserBuildSettings, browserMetadataDefines } from '../vite.config.js';
import { verifyRoleIdentity } from '../scripts/devnet-qualification/identity.mjs';
import { createAdminWallets } from '../server/admin-wallets.mjs';
import { replayRead } from '../scripts/devnet-qualification/chain.mjs';
import { createLocalCandidate, digest } from '../scripts/devnet-qualification/profile.mjs';
import { devnetGenerationConfigurationDigest, validateDevnetGenerationCustodyAPISelection } from '../server/devnet-generation-policy.mjs';
import { validateDevnetGenerationPriceSelection } from '../server/devnet-generation-price.mjs';
import { validateDevnetGenerationResidentSelection } from '../server/devnet-generation-resident.mjs';
import { compileHostCandidate, hostTarget, quarantineManifest } from '../scripts/devnet-qualification/host-profile.mjs';
import { hostDatabaseScript } from '../scripts/devnet-qualification/host-candidate.mjs';
import {runtimeManifest,verifyCandidateImage,expectedBrowserSettings} from '../scripts/devnet-qualification/host-source.mjs';

const address = () => String(Keypair.generate().publicKey);
const context = () => ({ sourceSha256: digest('local test sources'), systemIdentifier: '1234567890123456789',
  baseline: { slot: 534000001, blockhash: address() }, authority: address(), priceSigner: address() });

function imageFixture(){
  const file=(path,s='reviewed')=>({path,bytes:Buffer.byteLength(s),sha256:digest(s)});
  const rows=['server/index.mjs','server/custody-resident-service.mjs','server/devnet-generation-operator-cli.mjs',
    'scripts/run-custody-price.mjs','scripts/devnet-qualification/host-mount-check.mjs','scripts/browser-source-digest.mjs',
    'package.json','package-lock.json','src/app.js','config/public.json','db/schema.sql','index.html'].map(path=>file(path));
  const expected=runtimeManifest(rows),treasury=address(),release={image:'sha256:'+'c'.repeat(64),build:'a'.repeat(40),sourceSha256:expected.sourceSha256};
  const image={Id:release.image,Config:{Labels:{'org.opencontainers.image.revision':release.build},WorkingDir:'/app',Env:['DEVNET_METADATA_ORIGIN=https://funded.vip']}};
  const settings=expectedBrowserSettings(expected.browserSourceSha256,treasury);
  const verify=(files,options={})=>verifyCandidateImage({expected,release,image,treasury,inventory:{files,settings,distIndex:true,compiledMetadataOrigins:['https://funded.vip'],...options}});
  return {file,rows,expected,release,settings,verify};
}

test('Devnet host render rejects relabeled stale code, missing and extra runtime files and mismatched browser provenance',()=>{
  const {file,rows,expected,release,settings,verify}=imageFixture();
  assert.equal(verify([...rows].reverse()).sourceSha256,expected.sourceSha256);
  assert.throws(()=>verify([file('server/index.mjs','stale'),...rows.slice(1)]));
  assert.throws(()=>verify(rows.slice(1)));
  assert.throws(()=>verify([...rows,file('server/extra.mjs')]));
  assert.throws(()=>verify([...rows,rows[0]]));
  assert.throws(()=>verify(rows,{settings:{...settings,sourceDigest:'0'.repeat(64)}}));
  assert.throws(()=>verify(rows,{settings:{...settings,mainnetEnabled:true}}));
  assert.throws(()=>verify(rows,{settings:{...settings,devWalletEnabled:true}}));
  assert.throws(()=>verify(rows,{distIndex:false}));
  assert.throws(()=>verify(rows,{settings:{...settings,publicIdentity:{...settings.publicIdentity,tradeFeeRecipient:address()}}}));
  release.sourceSha256='d'.repeat(64);assert.throws(()=>verify(rows));
});

test('Devnet host rejects a mismatched compiled metadata origin even with reviewed settings and runtime identity',()=>{
  const {rows,settings,verify}=imageFixture();
  verify(rows);
  for(const compiledMetadataOrigins of [['https://richpad.fun'],[],undefined,['https://funded.vip','https://funded.vip']]){
    assert.throws(()=>verify(rows,{compiledMetadataOrigins}),/compiled metadata origin/i);
  }
  assert.throws(()=>verify(rows,{settings:{...settings,devnetMetadataOrigin:'https://richpad.fun'}}));
  const {devnetMetadataOrigin,...missing}=settings;
  assert.equal(devnetMetadataOrigin,'https://funded.vip');
  assert.throws(()=>verify(rows,{settings:missing}));
});

test('Devnet browser metadata settings drive the minified client and preserve preview isolation',async()=>{
  assert.equal(browserBuildSettings({},{}).devnetMetadataOrigin,'https://richpad.fun');
  const preview=browserBuildSettings({VITE_SOLANA_CLUSTER:'mainnet-beta',VITE_MAINNET_READ_ONLY:'true',VITE_DEVNET_METADATA_ORIGIN:'unused'}, {});
  assert.equal(preview.mainnetReadOnly,true);
  assert(!Object.hasOwn(preview,'devnetMetadataOrigin'));
  assert.throws(()=>browserBuildSettings({VITE_DEVNET_METADATA_ORIGIN:'https://funded.vip/wrong'},{}),/metadata origin/);
  for(const origin of ['https://funded.vip','https://richpad.fun','http://localhost:8787']){
    const settings=browserBuildSettings({VITE_DEVNET_METADATA_ORIGIN:'https://ignored.example'},{VITE_DEVNET_METADATA_ORIGIN:origin+'/'});
    assert.equal(settings.devnetMetadataOrigin,origin);
    const [{output}]=await build({configFile:false,envDir:false,logLevel:'silent',define:browserMetadataDefines(settings),
      build:{write:false,minify:true,lib:{entry:'devnet-metadata.js',formats:['es']}}});
    const code=output.find(entry=>entry.type==='chunk'&&entry.isEntry).code;
    assert.deepEqual([...code.matchAll(/Object\.freeze\(\s*\{\s*fundedDevnetMetadataOrigin\s*:\s*["'\x60]([^"'\x60]+)["'\x60]\s*\}\s*\)/g)].map(match=>match[1]),[origin]);
    const client=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
    assert.equal(client.devnetLaunchMetadataUri('mint'),origin+'/m/mint');
    assert.equal(client.devnetImageUri('mint'),origin+'/devnet-images/mint');
  }
});

test('Devnet host candidate isolates SQL roles, pins private service identity and refuses an unreviewed image or omitted quarantine', () => {
  const manifest={managedSourceMints:Array.from({length:62},address).sort(),qaRecords:[]};
  assert.throws(()=>quarantineManifest(manifest));
  const release={build:'f'.repeat(40),image:'sha256:'+'e'.repeat(64)};
  const actual=context(), sources={...actual,publicRoles:{treasury:address(),keeper:address(),referralVault:address(),operationsRecipient:address()},
    reserveTable:address(),standardAgency:{revision:'4'},priceReview:undefined};
  assert.throws(()=>compileHostCandidate({...sources,release,manifest}));
  assert.throws(()=>compileHostCandidate({...sources,release:{...release,image:'latest'},manifest}));
  const {createHostLayout}=hostTarget;
  const layout=createHostLayout(release);
  for(const [name,service] of Object.entries(layout.services)){
    assert(!service.ports&&!service.environment&&!service.env_file&&!service.privileged);
    assert.equal(service.image,release.image);
    assert.equal(service.user,'0:0');
    assert.equal(service.read_only,true);
    assert.equal(service.volumes.find(m=>m.target==='/ledger').read_only,!['operator','primary'].includes(name));
    for(const m of service.volumes.filter(m=>m.target.startsWith('/run/'))){
      assert(m.read_only&&m.bind.create_host_path===false);
      assert(!m.source.includes('20261201'));
    }
    assert.equal(service.volumes.filter(m=>m.source.includes('role-files/')).length,{app:0,operator:0,primary:3,price:1}[name]);
  }
  assert.throws(()=>createHostLayout({...release,build:'unreviewed'}));
  assert.throws(()=>createHostLayout({...release,image:'latest'}));
  assert.equal(layout.networks.database.external,true);
  assert.equal(new Set(Object.values(hostTarget.roles)).size,4);
  const {appRole,custodyWriterRole,provisionerRole}=hostTarget.roles;
  const passwords=Object.fromEntries([appRole,custodyWriterRole,provisionerRole].map(role=>[role,digest(address())]));
  const sql=hostDatabaseScript(passwords);
  assert(sql.includes(hostTarget.systemHash)&&sql.indexOf('pg_control_system()')<sql.indexOf('CREATE ROLE'));
  assert.equal(sql.split('SCRAM-SHA-256').length-1,3);
  assert(!Object.values(passwords).some(secret=>sql.includes(secret)));
  assert(!/DROP |DELETE |TRUNCATE |ALTER ROLE /.test(sql));
});

test('local Devnet qualification separates four component pins and restricts credentials to their owners', () => {
  const { policy, env, files } = createLocalCandidate(context());
  const { runtimeRelease: r, generation: g } = policy;
  assert.equal(g.cluster, 'devnet');
  assert.equal(g.storage.isolation.version, 2);
  assert.equal(validateDevnetGenerationCustodyAPISelection(env.app), true);
  assert.equal(validateDevnetGenerationResidentSelection(env.primary), true);
  assert.equal(validateDevnetGenerationPriceSelection(env.price), true);
  const pins = [r.configurationSha256, r.residentConfigurationSha256, r.priceConfigurationSha256, r.operatorConfigurationSha256];
  assert.deepEqual(pins, ['app','primary','price','operator'].map(name => devnetGenerationConfigurationDigest(env[name])));
  assert.equal(new Set(pins).size, 4);
  for (const [component, settings] of Object.entries(env)) {
    assert.equal(settings.FUNDED_DEVNET_GENERATION_POLICY_SHA256, digest(files.public['policy.json']));
    assert.equal('DATABASE_URL' in settings, component !== 'operator');
    assert.equal('FUNDED_CUSTODY_DATABASE_URL_FILE' in settings, ['primary','price'].includes(component));
    assert.equal('FUNDED_DEVNET_GENERATION_OPERATOR_DATABASE_URL_FILE' in settings, component === 'operator');
    assert.equal('FUNDED_SIGNER_TOKEN_FILE' in settings, ['app','primary'].includes(component));
    assert.equal('FUNDED_PRICE_PEER_TOKEN_FILE' in settings, ['primary','price'].includes(component));
  }
  for (const name of ['app','primary']) {
    assert.equal(env[name].DEVNET_METADATA_ORIGIN,'https://funded.vip');
    assert.equal(env[name].FUNDED_TRADE_FEE_OWNER,g.appTradeFees.treasury);
    assert.equal(env[name].FUNDED_WALLET_IDENTITY_TOKEN_FILE,'/run/devnet-private/wallet-token');
    assert.equal(env[name].FUNDED_WALLET_IDENTITY_URL,env.primary.FUNDED_WALLET_IDENTITY_URL);
    for (const flag of ['FUNDED_V3_COLLECTION_ENABLED','FUNDED_V3_SETTLEMENT_ENABLED','FUNDED_V3_AUTO_SETTLEMENT_ENABLED',
      'FUNDED_V3_AUTO_DISBURSEMENT_ENABLED','FUNDED_V3_COMMUNITY_FUNDING_ENABLED','FUNDED_V3_CREATOR_REWARD_FUNDING_ENABLED',
      'FUNDED_V3_OPERATIONS_PAYOUT_ENABLED','FUNDED_V3_CREATOR_WALLET_PAYOUT_ENABLED','FUNDED_V3_REFERRAL_PAYOUT_ENABLED',
      'FUNDED_APP_TRADE_REFERRALS_ENABLED']) {
      assert.equal(env[name][flag],'true');
      assert(!Object.hasOwn(env.operator,flag) && !Object.hasOwn(env.price,flag));
      assert.notEqual(devnetGenerationConfigurationDigest({...env[name],[flag]:'false'}),devnetGenerationConfigurationDigest(env[name]));
    }
    assert.notEqual(devnetGenerationConfigurationDigest({...env[name],FUNDED_V3_OPERATIONS_RECIPIENT:address()}),devnetGenerationConfigurationDigest(env[name]));
  }
  assert.equal(files.app['wallet-token'],files.primary['wallet-token']);
  assert(Object.values(env).every(component=>!component.SOLANA_REFERRAL_PAYOUT_SECRET_KEY_FILE));
  assert.equal(env.app.FUNDED_V3_OPERATIONS_RECIPIENT,env.primary.FUNDED_V3_OPERATIONS_RECIPIENT);
  assert(!env.price.FUNDED_V3_OPERATIONS_RECIPIENT&&!env.operator.FUNDED_V3_OPERATIONS_RECIPIENT);
  const keeper = JSON.parse(files.public['keeper.json']);
  assert.equal(keeper.keeper,g.deployment.keeper);
  assert.equal(keeper.maximumFeeLamports,'5000');
  assert.equal(keeper.priorityFeeLamports,'0');
  assert.equal(keeper.maximumRentLamports,'0');
  assert.equal(digest(files.public['keeper.json']),env.primary.FUNDED_CUSTODY_KEEPER_POLICY_SHA256);
  assert.equal(files.primary['api-token'], files.app['api-token']);
  assert.equal(files.primary['peer-token'], files.price['peer-token']);
  assert.notEqual(files.primary['peer-token'], files.app['api-token']);
  assert.deepEqual(Object.keys(files.operator), ['operator-url']);
  assert(!JSON.stringify(files.public).includes('postgresql:'));
  assert(!JSON.stringify(files.public).includes(files.app['api-token'].trim()));
});

test('local Devnet qualification refuses ambiguous chain roles and produces independent disposable namespaces', () => {
  const key = Keypair.generate();
  const encoded = Buffer.from(JSON.stringify([...key.secretKey]));
  assert.equal(verifyRoleIdentity(Buffer.from(encoded),String(key.publicKey)),true);
  assert.equal(verifyRoleIdentity(Buffer.from(encoded),address()),false);
  const corrupted = [...key.secretKey];
  corrupted[0] ^= 1;
  const corruptBytes = Buffer.from(JSON.stringify(corrupted));
  assert.equal(verifyRoleIdentity(corruptBytes,String(key.publicKey)),false);
  assert(corruptBytes.every(value => value === 0));
  const input = context();
  assert.throws(() => createLocalCandidate({ ...input, priceSigner: input.authority }));
  assert.throws(() => createLocalCandidate({ ...input, systemIdentifier: '' }));
  const first = createLocalCandidate(input), second = createLocalCandidate(input);
  const publicRoles={keeper:address(),treasury:address(),referralVault:address(),operationsRecipient:address()};
  assert.equal(createLocalCandidate({...input,publicRoles}).env.app.FUNDED_V3_OPERATIONS_RECIPIENT,publicRoles.operationsRecipient);
  for(const ops of [undefined,'','bad','1'.repeat(32),publicRoles.treasury]){
    assert.throws(()=>createLocalCandidate({...input,publicRoles:{...publicRoles,operationsRecipient:ops}}));
  }
  assert.notEqual(first.policy.generation.generationId, second.policy.generation.generationId);
  assert.notEqual(first.env.app.DATABASE_URL, second.env.app.DATABASE_URL);
  assert.notEqual(first.files.primary['custody-url'], second.files.primary['custody-url']);
  assert.notEqual(first.files.operator['operator-url'], second.files.operator['operator-url']);
  assert(!Object.hasOwn(first.files.price, 'price-key'));
  const review = JSON.parse(first.files.public['price.json']);
  const candidate = () => createLocalCandidate({...input,priceReview:JSON.stringify(review,null,2)+'\n'});
  assert.equal(candidate().env.price.FUNDED_DEVNET_BUYBACK_PRICE_SIGNER,input.priceSigner);
  review.programs[0].authority = address();
  assert.throws(candidate);
  review.programs[0].authority = input.authority;
  review.programs[0].unreviewedField = 'refused';
  assert.throws(candidate);
});

test('local Devnet replay refuses sends, stale contexts, unfinalized reads and uncaptured accounts', () => {
  const capture = { slot: 10, context: {slot: 12}, accounts: {captured: {data:['AQ==','base64']}} };
  const read = (id, overrides={}) => replayRead(capture,'getMultipleAccounts',[[id],{encoding:'base64',commitment:'finalized',minContextSlot:12,...overrides}]);
  assert.deepEqual(read('captured').value,[capture.accounts.captured]);
  assert.throws(() => read('other'));
  assert.throws(() => read('__proto__'));
  assert.throws(() => read('captured',{minContextSlot:13}));
  assert.throws(() => read('captured',{commitment:'confirmed'}));
  assert.throws(() => replayRead(capture,'getBlock',[11,{commitment:'finalized',transactionDetails:'none'}]));
  for (const method of ['sendTransaction','simulateTransaction','requestAirdrop','signTransaction']) {
    assert.throws(() => replayRead(capture,method));
  }
});

test('selected Devnet admin startup retains public balances without constructing legacy signers or reading role files', () => {
  const treasury = address();
  let reads = 0;
  const unavailable = () => { reads++; throw Error('Unexpected legacy credential access'); };
  const env = { SOLANA_CLUSTER: 'devnet', FUNDED_TRADE_FEE_OWNER: treasury,
    get FUNDED_ADMIN_TRADE_FEE_SIGNER_FILE() { return unavailable(); } };
  const deps = { env, keeperKeypair:unavailable, v3AuthorityKeypair:unavailable, referralPayoutKeypair:unavailable };
  const legacyKey = Keypair.generate();
  const ordinary = createAdminWallets({env:{SOLANA_CLUSTER:'devnet'},keeperKeypair:()=>legacyKey});
  assert.equal(ordinary.signerFor(String(legacyKey.publicKey)), legacyKey);
  assert.equal(ordinary.roles()[0].withdrawable, true);
  const late = createAdminWallets(deps);
  env.FUNDED_DEVNET_GENERATION_CUSTODY_API = 'true';
  Object.defineProperty(env,'FUNDED_SIGNER_URL',{get:unavailable});
  const selected = createAdminWallets(deps);
  for (const wallets of [selected, late]) {
    assert.equal(wallets.signerFor(treasury),null);
    const [row] = wallets.roles();
    assert.equal(row.address,treasury);
    assert.equal(row.withdrawable,false);
  }
  delete env.FUNDED_DEVNET_GENERATION_CUSTODY_API;
  assert.equal(selected.signerFor(treasury),null);
  assert.equal(late.signerFor(treasury),null);
  assert.equal(reads,0);
});
