// This offline tool never executes SQL or Compose, contacts a live database,
// opens a signing key, transports a transaction or modifies an existing release.
import assert from 'node:assert/strict';
import {createHash,createHmac,pbkdf2Sync,randomBytes} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {compileHostCandidate,hostTarget as target,quarantineManifest,plannedHostGeneration} from './host-profile.mjs';
import {devnetGenerationDigest} from '../../server/devnet-generation-policy.mjs';
import {canaryDisabledSwitches,digest} from './profile.mjs';
import {requireStandardAgencyPolicy} from '../../server/custody-launch-agency.mjs';
import {CONFIGURED_DEVNET_PROGRAM} from '../../configured-devnet-program.js';
import {gitSourceManifest,inspectHostImage,workingSourceManifest} from './host-source.mjs';

const root=fileURLToPath(new URL('../../.secrets/devnet-candidate-20261215/',import.meta.url));
const read=name=>readFileSync(resolve(root,name),'utf8');
export function hostFacts(canary=false){
  assert(typeof canary==='boolean','Canary selector must be boolean.');
  const bytes=read('host-public-capture.json');
  assert.equal(digest(bytes),'6805325b26f9165dd76fcb98b15a738a5ebb3cf19722ead3a4df171d56073bbe');
  const facts=JSON.parse(bytes),manifest=JSON.parse(read('legacy-quarantine.json')),refs=JSON.parse(read('role-references.json'));
  const priceReview=read('../price-signer-devnet-20261215-review/config.json');
  const verified=JSON.parse(read('../../docs/evidence/devnet-local-qualification-2026-12-15.json'));
  assert(refs.active===false&&refs.signingAllowed===false&&refs.transportAllowed===false&&refs.cluster==='devnet');
  assert(facts.baseline.slot===533279284&&facts.reserveTable===refs.reserveTable&&facts.authority===refs.primary[0].publicKey
    &&facts.priceSigner===refs.price[0].publicKey&&refs.metadataOrigin==='https://funded.vip');
  assert(verified.programDataSha256===CONFIGURED_DEVNET_PROGRAM.programDataSha256&&verified.pricePolicySha256===digest(priceReview));
  const publicRoles={keeper:refs.primary[1].publicKey,referralVault:refs.primary[2].publicKey,treasury:refs.treasury,operationsRecipient:refs.operationsRecipient};
  const roles=JSON.parse(read('../devnet-app-roles-20260930/public.json'));
  assert(roles.filter(r=>r.cluster==='devnet'&&r.role==='trading_fee_treasury'&&r.address===publicRoles.treasury).length===1);
  assert(!refs.operationsCurrentProgramReview&&digest(publicRoles.operationsRecipient)===verified.automation.operationsRecipientSha256);
  for(const [role,key] of Object.entries({authority:facts.authority,price:facts.priceSigner,keeper:publicRoles.keeper,referral:publicRoles.referralVault})){
    assert(verified.roleChecks[role]?.matched&&verified.roleChecks[role].publicIdentitySha256===digest(key));
  }
  requireStandardAgencyPolicy(facts.standardAgency);
  quarantineManifest(manifest);
  const result={...facts,canary,manifest,publicRoles,priceReview,sourceSha256:workingSourceManifest().sourceSha256};
  const identity=devnetGenerationDigest(plannedHostGeneration(result));
  assert.equal(identity,'a3f1abe6271582241696f1f6777d97d66caad18d295e951d8e90da874059a4bc');
  assert.equal(identity,devnetGenerationDigest(JSON.parse(read('generation.json'))));
  return result;
}

// Use high-entropy ASCII passwords and PostgreSQL verifier syntax so the DDL
// cannot log the role passwords. Plaintext URLs stay in private component files.
function verifier(password){
  assert(/^[a-f0-9]{64}$/.test(password));
  const salt=randomBytes(16),iterations=16384,key=pbkdf2Sync(password,salt,iterations,32,'sha256');
  const derive=label=>createHmac('sha256',key).update(label).digest();
  const stored=createHash('sha256').update(derive('Client Key')).digest('base64');
  const server=derive('Server Key').toString('base64');
  key.fill(0);
  return 'SCRAM-SHA-256$'+iterations+':'+salt.toString('base64')+'$'+stored+':'+server;
}
export function hostDatabaseScript(passwords){
  const {database,roles,systemHash}=target;
  const names=Object.values(roles).map(n=>"'"+n+"'").join(',');
  const statements=['\\set ON_ERROR_STOP on','BEGIN;',
    "DO $$ BEGIN IF (SELECT encode(sha256(convert_to(system_identifier::text,'UTF8')),'hex') FROM pg_control_system()) <> '"+systemHash+"'",
    "OR EXISTS(SELECT 1 FROM pg_database WHERE datname='"+database+"') OR EXISTS(SELECT 1 FROM pg_roles WHERE rolname IN ("+names+"))",
    "THEN RAISE EXCEPTION 'Wrong PostgreSQL host or occupied Devnet namespace'; END IF; END $$;"];
  for(const role of [roles.appRole,roles.custodyWriterRole,roles.provisionerRole]){
    const attrs=role===roles.provisionerRole?'SUPERUSER CREATEDB CREATEROLE':'NOSUPERUSER NOCREATEDB NOCREATEROLE';
    statements.push('CREATE ROLE '+role+' LOGIN NOINHERIT '+attrs+" NOREPLICATION NOBYPASSRLS PASSWORD '"+verifier(passwords[role])+"';");
  }
  statements.push('COMMIT;','CREATE DATABASE '+database+' TEMPLATE template0;');
  return statements.join('\n')+'\n';
}

export function parseHostRender(args){
  const [mode,build,image,sourceSha256]=args;
  assert(args.length===4&&['--render','--render-canary'].includes(mode));
  assert(/^[a-f0-9]{40}$/.test(build)&&/^sha256:[a-f0-9]{64}$/.test(image)&&/^[a-f0-9]{64}$/.test(sourceSha256));
  return {canary:mode==='--render-canary',release:{build,image,sourceSha256}};
}
function render(facts,{release,canary}){
  const {image,manifest}=inspectHostImage(release,facts.publicRoles.treasury);
  const {files,passwords,compose,policy}=compileHostCandidate({...facts,release,canary});
  const inherited=Object.fromEntries(image.Config.Env.map(item=>[item.split('=')[0],item.slice(item.indexOf('=')+1)]));
  for(const name of ['app','operator','primary','price']){
    const config=Object.fromEntries(files[name]['component.env'].trim().split('\n').map(line=>[line.split('=')[0],line.slice(line.indexOf('=')+1)]));
    for(const key of canaryDisabledSwitches)assert.equal(config[key],['app','primary'].includes(name)?String(!canary):undefined);
    for(const [key,value] of Object.entries(inherited))if(/^(FUNDED_|SOLANA_|VITE_|DEVNET_|DATABASE_|PRICE_SIGNER_|NODE_OPTIONS|NODE_PATH|HOST$|PORT$|NODE_ENV$)/.test(key))assert.equal(config[key],value);
  }
  const directory=resolve(root,(canary?'bundle-canary-':'bundle-')+release.build);
  mkdirSync(directory,{mode:0o700});
  const write=(name,value,mode=0o400)=>writeFileSync(resolve(directory,name),value,{flag:'wx',mode});
  for(const [name,entries] of Object.entries(files)){
    const group=name==='public'?'public':'private/'+name;
    mkdirSync(resolve(directory,group),{recursive:true,mode:0o700});
    for(const [key,bytes] of Object.entries(entries))write(group+'/'+key,bytes,name==='public'?0o444:0o400);
  }
  write('initialize-new-database.sql',hostDatabaseScript(passwords));
  const scope=canary?{profile:'standard-canary',disabledSwitches:canaryDisabledSwitches}:{};
  write('verified-source-manifest.json',JSON.stringify({...manifest,release,...scope},null,2)+'\n');
  write('compose.json',JSON.stringify(compose,null,2)+'\n');
  return {...release,...scope,browserSourceSha256:manifest.browserSourceSha256,policySha256:digest(files.public['policy.json']),serial:policy.runtimeRelease.serial};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    const [mode,build]=process.argv.slice(2);
    if(mode==='--review-source'){
      assert(process.argv.length===4);
      const manifest=gitSourceManifest(build);
      console.log(JSON.stringify({build,...manifest},null,2));
    }else{
    const request=mode==='--preflight'&&process.argv.length===3?null:parseHostRender(process.argv.slice(2));
    const facts=hostFacts(request?.canary??false),generation=plannedHostGeneration(facts),q=generation.quarantine;
    const rendered=request?render(facts,request):null;
    console.log(JSON.stringify({kind:'offline-devnet-host-candidate',rendered,baselineSlot:facts.baseline.slot,
      generationId:generation.generationId,proposedGenerationIdentityDigest:devnetGenerationDigest(generation),
      database:target.database,roles:target.roles,databaseServerIdentitySha256:target.systemHash,
      retainedLaunchMints:q.managedSourceMints.length,quarantinedQaMints:q.closedQaSourceMints.length,
      distinctBlockedMints:new Set([...q.managedSourceMints,...q.closedQaSourceMints]).size,
      pendingArchiveBarriers:facts.manifest.qaRecords.filter(r=>r.status==='pending').length,
      closedCaseInventorySha256:q.closedCaseInventorySha256,quarantineManifestSha256:target.quarantineHash,
      missing:rendered?['root-owned isolated signer mounts']:['reviewed source revision, manifest SHA-256 and full local image identity','root-owned isolated signer mounts'],
      remoteChanges:false,financialAdmission:false,activationAuthorized:false,keysCopied:false},null,2));
    }
  }catch{console.error('Offline Devnet candidate refused. Check the fixed capture, release image, inherited environment and unused destination.');process.exitCode=1;}
}
