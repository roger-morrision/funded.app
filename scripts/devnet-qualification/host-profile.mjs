// Offline compiler for one new Devnet namespace. Never connects to a host,
// creates a database, copies a signer credential or chooses a replacement baseline.
import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import {QA_SOURCE_MINT} from '../../server/devnet-qa-source-fence.mjs';
import {canonicalGenerationJSON as canonical,devnetGenerationConfigurationDigest as pin,
  parseDevnetGenerationPolicy,validateDevnetGenerationCustodyAPISelection} from '../../server/devnet-generation-policy.mjs';
import {validateDevnetGenerationResidentSelection} from '../../server/devnet-generation-resident.mjs';
import {validateDevnetGenerationPriceSelection} from '../../server/devnet-generation-price.mjs';
import {pumpKeeperPolicy} from '../../server/custody-native-pump-collection-adapter.mjs';
import {requireStandardAgencyPolicy} from '../../server/custody-launch-agency.mjs';
import {createCandidateTemplate,digest,roles as disposableRoles} from './profile.mjs';

const database='funded_devnet_candidate_20261215',dbHost='funded-vip-devnet-db-1';
const roles=Object.freeze({ownerRole:'fd_20261215_owner',appRole:'fd_20261215_app',
  custodyWriterRole:'fd_20261215_writer',provisionerRole:'fd_20261215_provisioner'});
const systemHash='69e6f1a47ce3713bb894daf5fdd410ea89be3025ff361a9b689f73f7ebbf49da';
const quarantineHash='1e15850fabfe5e00aada690ff33d1516aef61751be1760075054a9e1b76c5b4b';
const namespace='fd-devnet-candidate-20261215',privateRoot='/run/devnet-private/';
const expenseKeys={primary:['authority','keeper','referral'],price:['price']};
const programs={app:['server/index.mjs'],operator:['server/devnet-generation-operator-cli.mjs','provision'],
  primary:['server/custody-resident-service.mjs'],price:['scripts/run-custody-price.mjs']};
const address=v=>typeof v==='string'&&String(new PublicKey(v))===v&&v!==String(PublicKey.default);

export function quarantineManifest(manifest){
  assert.equal(digest(JSON.stringify(manifest)),quarantineHash,'Legacy inventory no longer matches the reviewed read-only capture.');
  const {managedSourceMints,qaRecords}=manifest;
  assert(managedSourceMints.length===62&&managedSourceMints.every(address)&&new Set(managedSourceMints).size===62);
  const closedQaSourceMints=[...new Set([QA_SOURCE_MINT,...qaRecords.map(r=>r.mint)])].sort();
  assert(closedQaSourceMints.length===4&&closedQaSourceMints.every(address)&&qaRecords.length===5);
  // Quarantine also includes pending QA records. It makes no assertion that
  // they have been finalized, cancelled, paid, or cleared for a new attempt.
  return {managedSourceMints:[...managedSourceMints],closedQaSourceMints,
    closedCaseInventorySha256:digest(canonical({closedQaSourceMints,qaRecords}))};
}

function createHostLayout(release){
  assert(/^[0-9a-f]{40}$/.test(release?.build)&&/^sha256:[a-f0-9]{64}$/.test(release?.image),'Exact source and local image identity required.');
  const bind=(source,target)=>({type:'bind',source:'./'+source,target,read_only:true,bind:{create_host_path:false}});
  const services={};
  for(const [name,command] of Object.entries(programs)){
    const aliases=[namespace+'-'+name];
    services[name]={image:release.image,pull_policy:'never',user:'0:0',read_only:true,cap_drop:['ALL'],security_opt:['no-new-privileges:true'],
      entrypoint:['node'],command:['--env-file='+privateRoot+'component.env',...command],
      networks:{database:{},outbound:{},...(name==='operator'?{}:{peers:{aliases}})},
      volumes:[bind('public','/run/funded-devnet-generation'),bind('private/'+name,'/run/devnet-private'),
        ...(expenseKeys[name]||[]).map(role=>bind('role-files/'+role+'-key',privateRoot+role+'-key')),
        {type:'volume',source:'rewards',target:'/ledger',read_only:!['primary','operator'].includes(name)}],
      profiles:[name==='operator'?'provision':'canary'],restart:'no'};
  }
  return {name:namespace,services,volumes:{rewards:{name:namespace+'-rewards'}},
    networks:{database:{external:true,name:'funded_vip_devnet_database'},peers:{internal:true},outbound:{}}};
}
export const hostTarget=Object.freeze({database,dbHost,roles,systemHash,namespace,quarantineHash,createHostLayout});

function template({manifest,sourceSha256,...facts}){
  const quarantine=quarantineManifest(manifest);
  assert(/^[0-9a-f]{64}$/.test(sourceSha256)&&sourceSha256!==quarantineHash,'Independent source manifest required.');
  assert(facts.publicRoles&&facts.priceReview&&address(facts.reserveTable));
  requireStandardAgencyPolicy(facts.standardAgency);
  // Reuse the same tested policy construction and per-component credentials.
  // All transient database and generation bindings are replaced before output.
  const base=createCandidateTemplate({...facts,sourceSha256,
    databaseServerIdentitySha256:systemHash});
  const generation=structuredClone(base.policy.generation);
  generation.generationId=namespace;
  generation.quarantine=quarantine;
  Object.assign(generation.storage,{databaseName:database,databaseRole:roles.appRole,databaseServerIdentitySha256:systemHash,
    isolation:{version:2,schema:'funded_private',...roles}});
  return {generation,...base};
}
export function plannedHostGeneration(facts){return template(facts).generation;}

export function compileHostCandidate({release,canary=false,...facts}){
  assert(typeof canary==='boolean','Canary selector must be boolean.');
  const compose=createHostLayout(release),base=template({...facts,canary,sourceSha256:release.sourceSha256});
  const {env,files,generation}=base;
  const passwords=Object.fromEntries(['appRole','custodyWriterRole','provisionerRole'].map(key=>[roles[key],base.passwords[disposableRoles[key]]]));
  const url=role=>'postgresql://'+role+':'+passwords[role]+'@'+dbHost+':5432/'+database;
  const appUrl=url(roles.appRole),writerUrl=url(roles.custodyWriterRole),operatorUrl=url(roles.provisionerRole);
  const generationIdentityDigest=digest(canonical(generation));
  const service=JSON.parse(files.public['service.json']);
  Object.assign(service,{generationId:namespace,generationIdentityDigest});
  files.public['service.json']=canonical(service)+'\n';
  files.public['keeper.json']=canonical(pumpKeeperPolicy(generation,{generationIdentityDigest}))+'\n';
  files.operator['operator-url']=operatorUrl+'\n';
  for(const [name,e] of Object.entries(env)){
    Object.assign(e,{NODE_ENV:'production',HOST:'0.0.0.0',PORT:'8787',DEVNET_METADATA_ORIGIN:'https://funded.vip',
      FUNDED_BUILD_ID:release.build,FUNDED_DEVNET_SOURCE_SHA256:release.sourceSha256,SOLANA_RPC_URL:'https://api.devnet.solana.com'});
    if(name!=='operator')e.DATABASE_URL=appUrl;
    if(name==='primary'||name==='price'){
      files[name]['custody-url']=writerUrl+'\n';e.FUNDED_CUSTODY_DATABASE_URL_SHA256=digest(files[name]['custody-url']);
    }
  }
  const endpoint='http://'+namespace+'-primary:8790';
  Object.assign(env.app,{FUNDED_SIGNER_URL:endpoint,FUNDED_WALLET_IDENTITY_URL:endpoint});
  Object.assign(env.primary,{FUNDED_SIGNER_PORT:'8790',FUNDED_WALLET_IDENTITY_URL:endpoint,FUNDED_PRICE_PEER_URL:'http://'+namespace+'-price:8791',
    FUNDED_V3_ROUTER_AUTHORITY_SECRET_KEY_FILE:privateRoot+'authority-key',SOLANA_KEEPER_SECRET_KEY_FILE:privateRoot+'keeper-key',
    SOLANA_REFERRAL_PAYOUT_SECRET_KEY_FILE:privateRoot+'referral-key',FUNDED_LAUNCH_SERVICE_POLICY_SHA256:digest(files.public['service.json']),
    FUNDED_CUSTODY_KEEPER_POLICY_SHA256:digest(files.public['keeper.json'])});
  env.price.FUNDED_PRICE_PEER_PORT='8791';
  env.operator.FUNDED_DEVNET_GENERATION_OPERATOR_DATABASE_URL_SHA256=digest(files.operator['operator-url']);
  const policy=parseDevnetGenerationPolicy({version:3,generation,runtimeRelease:{serial:1,previousReleaseDigest:null,build:release.build,
    databaseUrlSha256:digest(appUrl),custodyDatabaseUrlSha256:digest(writerUrl),configurationSha256:pin(env.app),
    residentConfigurationSha256:pin(env.primary),priceConfigurationSha256:pin(env.price),operatorConfigurationSha256:pin(env.operator)}});
  files.public['policy.json']=canonical(policy)+'\n';
  for(const [name,e] of Object.entries(env)){
    e.FUNDED_DEVNET_GENERATION_POLICY_SHA256=digest(files.public['policy.json']);
    assert(Object.values(e).every(v=>typeof v==='string'&&!/[\r\n"'#]/.test(v)));
    files[name]['component.env']=Object.entries(e).map(([k,v])=>k+'='+v).join('\n')+'\n';
  }
  assert(validateDevnetGenerationCustodyAPISelection(env.app)&&validateDevnetGenerationResidentSelection(env.primary)
    &&validateDevnetGenerationPriceSelection(env.price));
  return {compose,policy,env,files,passwords};
}
