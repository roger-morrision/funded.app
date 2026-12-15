import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair} from '@solana/web3.js';
import {createLocalCandidate,digest} from '../scripts/devnet-qualification/profile.mjs';
import * as host from '../scripts/devnet-qualification/host-candidate.mjs';
import {compileHostCandidate,hostTarget} from '../scripts/devnet-qualification/host-profile.mjs';
import {devnetGenerationConfigurationDigest as pin} from '../server/devnet-generation-policy.mjs';

const disabled=[
  'FUNDED_V3_AUTO_SETTLEMENT_ENABLED','FUNDED_V3_AUTO_DISBURSEMENT_ENABLED',
  'FUNDED_V3_COMMUNITY_FUNDING_ENABLED','FUNDED_V3_CREATOR_REWARD_FUNDING_ENABLED',
  'FUNDED_V3_OPERATIONS_PAYOUT_ENABLED','FUNDED_V3_CREATOR_WALLET_PAYOUT_ENABLED',
  'FUNDED_V3_REFERRAL_PAYOUT_ENABLED','FUNDED_APP_TRADE_REFERRALS_ENABLED'
];
const address=()=>String(Keypair.generate().publicKey);
const facts=()=>({systemIdentifier:'1234567890123456789',sourceSha256:digest('canary test'),
  authority:address(),priceSigner:address(),baseline:{slot:534000001,blockhash:address()},
  reserveTable:address(),standardAgency:{revision:'4',selectedAgents:[address(),address()]}});
const release={build:'a'.repeat(40),image:'sha256:'+'b'.repeat(64),sourceSha256:digest('canary test')};

test('Standard canary disables exactly eight switches before release pins and preserves launch prerequisites',()=>{
  const {env,policy,files}=createLocalCandidate({...facts(),canary:true});
  for(const [component,field] of [['app','configurationSha256'],['primary','residentConfigurationSha256']]){
    const settings=env[component];
    assert.deepEqual(Object.keys(settings).filter(k=>k.endsWith('_ENABLED')&&settings[k]==='false').sort(),[...disabled].sort());
    assert.equal(pin(settings),policy.runtimeRelease[field]);
    for(const flag of disabled){
      assert.equal(settings[flag],'false');
      assert.notEqual(pin({...settings,[flag]:'true'}),policy.runtimeRelease[field]);
      assert(!Object.hasOwn(env.price,flag)&&!Object.hasOwn(env.operator,flag));
    }
    for(const flag of ['COLLECTION','SETTLEMENT'])assert.equal(settings['FUNDED_V3_'+flag+'_ENABLED'],'true');
    assert.equal(settings.FUNDED_DEVNET_GENERATION_POLICY_SHA256,digest(files.public['policy.json']));
  }
  for(const flag of ['LAUNCH','AGENCY'])assert.equal(env.primary['FUNDED_V3_'+flag+'_ENABLED'],'true');
  assert.notEqual(env.primary.FUNDED_V3_X_CLAIMS_ENABLED,'true');
  assert.equal(env.primary.FUNDED_V3_ROUTER_AUTHORITY_SECRET_KEY_FILE,undefined);
  assert.equal(pin(env.price),policy.runtimeRelease.priceConfigurationSha256);
  assert.equal(pin(env.operator),policy.runtimeRelease.operatorConfigurationSha256);
});

test('Full qualification remains the default and untyped canary selectors fail closed',()=>{
  for(const options of [{},{canary:false}]){
    const {env}=createLocalCandidate({...facts(),...options});
    for(const flag of disabled)assert(env.app[flag]==='true'&&env.primary[flag]==='true');
  }
  for(const canary of ['true','false',null,0,1,{},[]]){
    assert.throws(()=>createLocalCandidate({...facts(),canary}),/canary.*boolean/i);
    assert.throws(()=>compileHostCandidate({canary,release}),/canary.*boolean/i);
  }
});

test('Only explicit canary rendering selects the restricted profile and all role mounts remain isolated',()=>{
  const args=[release.build,release.image,release.sourceSha256];
  assert.deepEqual(host.parseHostRender(['--render-canary',...args]),{canary:true,release});
  assert.deepEqual(host.parseHostRender(['--render',...args]),{canary:false,release});
  for(const invalid of [['--canary',...args],['--render-canary',...args,'extra'],['--render-canary',...args.slice(0,2)]])
    assert.throws(()=>host.parseHostRender(invalid));
  const {services}=hostTarget.createHostLayout(release);
  for(const [component,keys] of Object.entries({app:[],operator:[],primary:['authority','keeper','referral'],price:['price']})){
    assert.equal(services[component].ports,undefined);
    const mounts=services[component].volumes.filter(v=>v.source.startsWith('./role-files/'));
    assert.deepEqual(mounts.map(m=>m.source),keys.map(key=>'./role-files/'+key+'-key'));
    assert(mounts.every(m=>m.read_only&&m.bind.create_host_path===false));
  }
});
