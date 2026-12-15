// Explicit local qualification. Only public finalized Devnet reads leave the
// host. No project environment, credential directory or existing DB is mounted.
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, lstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID, createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { captureDevnet, observePublicCosts } from './chain.mjs';
import { canaryDisabledSwitches, createLocalCandidate, database, roles, digest } from './profile.mjs';
import { devnetGenerationDigests } from '../../server/devnet-generation-policy.mjs';

const root = fileURLToPath(new URL('../../',import.meta.url));
let pgImage = 'postgres:17-alpine', nodeImage = 'funded-node24-dev:latest';
const prefix = 'devnet-qa-' + randomUUID(), postgres = prefix + '-pg';
const volumes = [], componentNames = ['operator','primary','price','app'];
let pgStarted = false, stage = 'prerequisites';
function docker(args, input) {
  const {status,stdout,stderr} = spawnSync('docker',args,{input,encoding:'utf8',timeout:120000,maxBuffer:1024*1024});
  if (status !== 0) {
    const code = stderr?.match(/Devnet local bootstrap refused \(([A-Z0-9_]+)\)/)?.[1] ?? 'DOCKER_ERROR';
    throw Object.assign(Error('Isolated Docker step failed'),{code});
  }
  return stdout.trim();
}

function stageSource(directory) {
  // Keep private settings, ignored files, repository metadata and other
  // worktrees outside Docker. Hash the exact bytes copied, including local edits.
  const paths = execFileSync('git',['ls-files','-co','--exclude-standard','-z'],{cwd:root,encoding:'utf8',maxBuffer:8*1024*1024})
    .split('\0').filter(path => /^(?:[^/]+\.js|package\.json|scripts\/devnet-e2e\/[\w.-]+\.mjs|(?:server|src|config|scripts\/devnet-qualification)\/[\w./-]+\.(?:js|mjs|json)|db\/[\w.-]+\.(?:sql|json))$/.test(path)).sort();
  const hash = createHash('sha256');
  for (const path of paths) {
    const file = join(root,path);
    assert(lstatSync(file).isFile());
    const bytes = readFileSync(file);
    hash.update(path + '\0' + digest(bytes) + '\n');
    mkdirSync(dirname(join(directory,path)),{recursive:true});
    writeFileSync(join(directory,path),bytes,{flag:'wx'});
  }
  return hash.digest('hex');
}

const volume = name => prefix + '-' + name;
const psql = (sql,db='postgres') => docker(['exec','-i','-u','postgres',postgres,'psql','-XqAt','-v','ON_ERROR_STOP=1','-d',db],sql);
async function startPostgres() {
  // The administrative peer session exists only inside this new PG container.
  // Every application-side Unix-socket login requires a fresh SCRAM password.
  const startup = [
    'set -eu', 'umask 077', 'head -c 32 /dev/urandom | base64 > /tmp/initial',
    'chown postgres:postgres /tmp/initial', 'export POSTGRES_PASSWORD_FILE=/tmp/initial',
    "printf 'local all postgres peer\\nlocal all all scram-sha-256\\n' > /tmp/hba",
    'chown postgres:postgres /tmp/hba',
    "exec docker-entrypoint.sh postgres -c listen_addresses='' -c hba_file=/tmp/hba -c log_min_error_statement=panic"
  ].join('\n');
  docker(['run','-d','--network','none','--name',postgres,'-v',volume('socket')+':/var/run/postgresql',
    '--entrypoint','sh',pgImage,'-c',startup]);
  pgStarted = true;
  for (let attempt = 0; attempt < 60; attempt++) {
    await delay(500);
    try {
      // PID 1 must be the final PostgreSQL server, not initdb's temporary process.
      if (docker(['exec',postgres,'cat','/proc/1/comm']) === 'postgres' && psql('SELECT 1;') === '1') return;
    } catch {}
  }
  throw Error('PostgreSQL did not start');
}

function prepareDatabase(passwords) {
  const script = Object.entries(passwords).map(([role,password]) => {
    assert(Object.values(roles).includes(role) && /^[a-f0-9]{64}$/.test(password));
    const privileges = role === roles.provisionerRole ? 'SUPERUSER CREATEDB CREATEROLE' : 'NOSUPERUSER NOCREATEDB NOCREATEROLE';
    return 'CREATE ROLE ' + role + ' LOGIN NOINHERIT ' + privileges + " NOREPLICATION NOBYPASSRLS PASSWORD '" + password + "';";
  });
  psql(["SET password_encryption='scram-sha-256';",...script,'CREATE DATABASE ' + database + ';'].join('\n'));
}

function installFiles(files) {
  const installer = "const fs=require('node:fs');const files=JSON.parse(fs.readFileSync(0,'utf8'));for(const [group,entries] of Object.entries(files))for(const [name,data] of Object.entries(entries))fs.writeFileSync('/install/'+group+'/'+name,data,{flag:'wx',mode:group==='public'?0o444:0o400})";
  docker(['run','--rm','-i','--network','none','--cap-drop=ALL',
    ...Object.keys(files).flatMap(key => ['-v',volume(key)+':/install/'+key]),nodeImage,'node','-e',installer],JSON.stringify(files));
}

async function run() {
  const canary = process.argv[2] === '--canary';
  const checkRoles = process.argv[2] === '--check-local-roles';
  const checkPrice = checkRoles || process.argv[2] === '--check-local-price-policy';
  assert.equal(process.argv.length,checkPrice || canary ? 3 : 2);
  const local = docker(['context','inspect','--format','{{(index .Endpoints "docker").Host}}']);
  assert(!process.env.DOCKER_HOST || process.env.DOCKER_HOST === local);
  assert(local.startsWith('unix:///') || local.startsWith('npipe:////./pipe/'));
  const images = [nodeImage,pgImage].map(image => docker(['image','inspect','--format','{{.Id}}',image]));
  [nodeImage,pgImage] = images;
  stage = 'public finalized Devnet capture';
  const {snapshot,...facts} = await captureDevnet();
  if (checkPrice) {
    stage = 'optional inactive public PRICE review';
    const path = join(root,'.secrets','price-signer-devnet-20261215-review');
    const record = JSON.parse(readFileSync(join(path,'review.json'),'utf8'));
    const publicPolicy = readFileSync(join(path,'config.json'),'utf8');
    assert(record.active === false && record.signingAllowed === false && record.transportAllowed === false);
    assert(record.configSha256 === digest(publicPolicy) && record.priceSignerPublicKeySha256 === digest(facts.priceSigner));
    facts.priceReview = publicPolicy;
  }
  let roleChecks;
  if (checkRoles) {
    stage = 'inactive local role binding';
    const refs = JSON.parse(readFileSync(join(root,'.secrets','devnet-candidate-20261215','role-references.json'),'utf8'));
    const publicFile = JSON.parse(readFileSync(join(root,'.secrets','devnet-app-roles-20260930','public.json'),'utf8'));
    const role = name => publicFile.find(row => row.role === name && row.cluster === 'devnet').address;
    assert(refs.cluster === 'devnet' && refs.active === false && refs.signingAllowed === false && refs.transportAllowed === false);
    assert(refs.metadataOrigin === 'https://funded.vip' && refs.reserveTable === facts.reserveTable);
    assert(refs.primary[0].publicKey === facts.authority && refs.price[0].publicKey === facts.priceSigner);
    assert(refs.pricePolicy.sha256 === digest(facts.priceReview));
    const keeper = role('pump_fee_keeper'), treasury = role('trading_fee_treasury'), referralVault = role('referral_payout_funder');
    assert(refs.primary[1].publicKey === keeper && refs.primary[2].publicKey === referralVault && refs.treasury === treasury);
    // Run an explicit local key/public identity comparison outside Docker.
    // Signer material never enters the networked capture or Docker processes.
    const check = spawnSync(process.execPath,['scripts/devnet-qualification/check-role-references.mjs'],{
      cwd:root,env:{},encoding:'utf8',timeout:15000,maxBuffer:4096,
      input:JSON.stringify({authority:facts.authority,priceSigner:facts.priceSigner,keeper,referralVault})
    });
    assert.equal(check.status,0);
    roleChecks = JSON.parse(check.stdout);
    for (const name of ['authority','price','keeper','referral']) {
      assert(roleChecks[name]?.matched && /^[a-f0-9]{64}$/.test(roleChecks[name].publicIdentitySha256));
    }
    // Explicit legacy operations reference. Its earlier ProgramData pin does
    // not authorize the current deployment or any transfer to this address.
    const {operationsRecipient} = refs;
    assert(refs.operationsCurrentProgramReview === false);
    assert.equal(digest(operationsRecipient),'146abf182b3fe323ca84fbaa94e328ffa05b52f1c7aab0f4ad48d556cf7c8c76');
    facts.publicRoles = {keeper,treasury,referralVault,operationsRecipient};
  }
  stage = 'public fee and balance snapshot';
  const costObservations = checkRoles ? await observePublicCosts({snapshot,...facts}) : undefined;
  const directory = mkdtempSync(join(tmpdir(),'funded-local-devnet-'));
  try {
    stage = 'source staging';
    const source = join(directory,'source'), capture = join(directory,'capture');
    const sourceSha256 = stageSource(source);
    mkdirSync(capture);
    const bytes = JSON.stringify(snapshot);
    writeFileSync(join(capture,'snapshot.json'),bytes,{flag:'wx'});
    stage = 'disposable volumes';
    for (const name of ['socket','ledger','public',...componentNames]) {
      assert.equal(docker(['volume','create',volume(name)]),volume(name));
      volumes.push(volume(name));
    }
    stage = 'PostgreSQL startup';
    await startPostgres();
    stage = 'private candidate preparation';
    const systemIdentifier = psql('SELECT system_identifier::text FROM pg_catalog.pg_control_system();');
    const {policy,env,files,passwords} = createLocalCandidate({...facts,canary,sourceSha256,systemIdentifier});
    for(const key of canaryDisabledSwitches){
      assert(env.app[key]===String(!canary)&&env.primary[key]===String(!canary)&&!(key in env.operator)&&!(key in env.price));
    }
    prepareDatabase(passwords);
    installFiles(files);
    const digests = devnetGenerationDigests(policy), checks = [];
    for (const name of ['operator','http','primary','price','app']) {
      const owner = name === 'http' ? 'app' : name;
      stage = name + ' bootstrap';
      const result = JSON.parse(docker(['run','--rm','--network','none','-i','--cap-drop=ALL','--read-only',
        '-v',source+':/app/candidate:ro','-v',capture+':/capture:ro','-v',volume('public')+':/run/funded-devnet-generation:ro',
        '-v',volume(owner)+':/run/devnet-private:ro','-v',volume('socket')+':/var/run/postgresql:ro',
        '-v',volume('ledger')+':/ledger' + (name === 'operator' ? '' : ':ro'),'-w','/app/candidate',
        nodeImage,'node','scripts/devnet-qualification/bootstrap.mjs'],JSON.stringify({name,env:env[owner]})));
      assert.equal(result.component,name);
      assert.equal(result.generationIdentityDigest,digests.generationIdentityDigest);
      assert.equal(result.runtimeReleaseDigest,digests.runtimeReleaseDigest);
      checks.push({component:name,reads:result.reads});
    }
    stage = 'committed storage verification';
    assert.equal(psql("SELECT count(*) FROM funded_private.generation_registry WHERE entity_key='active' AND jsonb_array_length(payload->'releases')=1;",database),'1');
    assert.equal(psql('SELECT count(*) FROM funded_private.sealed_entities;',database),'0');
    assert.equal(psql('SELECT version FROM public.state_meta WHERE id=1;',database),'4');
    const selectedSwitches=['FUNDED_V3_AUTO_DISBURSEMENT_ENABLED','FUNDED_V3_OPERATIONS_PAYOUT_ENABLED',
      'FUNDED_V3_CREATOR_WALLET_PAYOUT_ENABLED','FUNDED_V3_REFERRAL_PAYOUT_ENABLED','FUNDED_APP_TRADE_REFERRALS_ENABLED'];
    return {kind:'disposable-devnet-bootstrap',observedAtUtc:new Date().toISOString(),sourceSha256,images,
      ...(canary?{profile:'standard-canary',activationAuthorized:false,mountsSigningKeys:false}:{}),
      capturedSlot:snapshot.slot,accountSlot:snapshot.context.slot,snapshotSha256:digest(bytes),programDataSha256:policy.generation.deployment.programDataSha256,
      agencyRevision:facts.standardAgency.revision, reserveLookup:facts.lookup,
      pricePolicySha256:digest(files.public['price.json']), checkedLocalPriceReview:checkPrice, checkedLocalPublicRoles:checkRoles, roleChecks, costObservations,
      metadataOrigin:env.app.DEVNET_METADATA_ORIGIN, keeperPolicySha256:digest(files.public['keeper.json']),
      automation:{operationsRecipientSha256:digest(env.app.FUNDED_V3_OPERATIONS_RECIPIENT),currentDeploymentApproval:false,
        origin:checkRoles?'prior-devnet-profile':'disposable',
        ...(canary?{categories:[],disabledOnAppAndPrimary:canaryDisabledSwitches}
          :{categories:['community-funding','holder-reward-funding'],appAndPrimaryOnly:selectedSwitches})},
      http:{health:200,launchConfig:200,anonymousRecovery:401,anonymousKeeper:401,unknownCollectionSource:409,
        ...(canary?{disabledSettlement:503,disabledCommunityFunding:503,disabledHolderRewardFunding:503,disabledOperationsPayout:503}
          :{unknownSettlementSource:409,unknownCommunityFundingSource:409,unknownHolderRewardFundingSource:409}),
        newLaunchReady:false,cleanShutdown:true},
      storage:{roles:4,activeReleases:1,stateVersion:4,sealedEntries:0},policySha256:digest(files.public['policy.json']),...digests,
      checks, financialAdmission:false, signingAllowed:false, transportAllowed:false };
  } finally {
    const failures = [];
    if (pgStarted) try { docker(['rm','-f','-v',postgres]); } catch { failures.push(postgres); }
    for (const name of volumes) try { docker(['volume','rm',name]); } catch { failures.push(name); }
    rmSync(directory,{recursive:true,force:true});
    if (failures.length) {
      console.error('Local cleanup incomplete. Disposable Docker resources remaining',failures);
      throw Error('Incomplete cleanup');
    }
  }
}

run().then(result => console.log(JSON.stringify(result,null,2))).catch(error => {
  const code = /^[A-Z0-9_]+$/.test(error?.code) ? error.code : 'REFUSED';
  console.error('Devnet local qualification stopped during ' + stage + ' (' + code + ').');
  process.exitCode=1;
});
