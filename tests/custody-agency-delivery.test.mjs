import test from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import {rootCertificates} from 'node:tls';
import {syncBuiltinESMExports} from 'node:module';
import {EventEmitter} from 'node:events';
import {readAgencyProviderJSON} from '../server/custody-agency-delivery-http.mjs';
import {devnetGenerationConfigurationDigest} from '../server/devnet-generation-policy.mjs';
import {validateDevnetGenerationResidentSelection} from '../server/devnet-generation-resident.mjs';
const api=await import('../server/custody-agency-delivery-provider.mjs').catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return{};throw error;});
const configApi=await import('../server/custody-agency-delivery-config.mjs').catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return{};throw error;});
const config={version:1,cluster:'devnet',genesisHash:'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',generationId:'test-generation',programId:'9E7wuzUbNLpauYH5BR6qPmg6mjb5qsZJW96zjLJELfCf',programDataSha256:'a'.repeat(64),apiOrigin:'https://api.x.com',publicOrigin:'https://funded.vip',accountId:'12345',handle:'fundedvip',outboxAccount:'fundedvip',credentialFile:'/run/secrets/agency-x-read-token'};

test('agency delivery config fixes network provider account target and private readonly credential reference',()=>{
  assert.equal(typeof configApi.validateAgencyDeliveryConfiguration,'function');
  assert.deepEqual(configApi.validateAgencyDeliveryConfiguration(config),config);
  for(const change of [{cluster:'mainnet-beta'},{apiOrigin:'http://api.x.com'},{apiOrigin:'https://evil.example'},
    {apiOrigin:'https://api.x.com:444'},{publicOrigin:'https://richpad.fun'},{accountId:'account-label'},
    {credentialFile:'/tmp/token'},{credentialFile:'/run/secrets/../token'},{fetch:()=>({verified:true})}])
    assert.throws(()=>configApi.validateAgencyDeliveryConfiguration({...config,...change}));
  let touched=0;const accessor={...config};Object.defineProperty(accessor,'accountId',{enumerable:true,get(){touched++;throw Error('CALLER GETTER');}});
  assert.throws(()=>configApi.validateAgencyDeliveryConfiguration(accessor));assert.equal(touched,0);
});

test('agency provider receipts cannot be manufactured from JSON acknowledgements or copied labels',()=>{
  assert.equal(typeof api.requireCustodyAgencyDelivery,'function');
  for(const value of [null,{verified:true,postId:'12345'},{status:'posted',accountId:'12345',deliveryHash:'a'.repeat(64)},Object.freeze({actualHttps:true,financialAdmission:false})])
    assert.throws(()=>api.requireCustodyAgencyDelivery(value),/actual|private|provider/i);
});

test('agency provider refuses caller fetch verifier credential URL and context copies before effects',async()=>{
  assert.equal(typeof api.loadCustodyAgencyDelivery,'function');
  for(const name of ['fetch','verifyPost','readFile','credential','url','provider']){
    let touched=0;const input={context:{generation:{verified:true}},eventId:'event'};
    Object.defineProperty(input,name,{enumerable:true,get(){touched++;throw Error('CALLER PROVIDER');}});
    await assert.rejects(api.loadCustodyAgencyDelivery(input));assert.equal(touched,0);
  }
  await assert.rejects(api.loadCustodyAgencyDelivery({context:{generation:{verified:true},store:{read:async()=>{throw Error('STORE MUST NOT READ');}}},eventId:'event'}),/actual private Devnet generation/i);
});

test('optional delivery references remain absent by default and bind exact resident configuration without credential reads',()=>{
  const env={SOLANA_CLUSTER:'devnet',VITE_SOLANA_CLUSTER:'devnet',FUNDED_DEVNET_GENERATION_RESIDENT:'true',FUNDED_SKIP_LOCAL_ENV:'true',FUNDED_DEVNET_GENERATION_POLICY_FILE:'/run/funded-devnet-generation/policy.json',FUNDED_DEVNET_GENERATION_POLICY_SHA256:'a'.repeat(64)};
  assert.equal(validateDevnetGenerationResidentSelection(env),true);
  const refs={FUNDED_DEVNET_AGENCY_DELIVERY_CONFIG_FILE:'/run/agency-delivery/config.json',FUNDED_DEVNET_AGENCY_DELIVERY_CONFIG_SHA256:'b'.repeat(64)};
  assert.equal(validateDevnetGenerationResidentSelection({...env,...refs}),true);
  assert.notEqual(devnetGenerationConfigurationDigest(env),devnetGenerationConfigurationDigest({...env,...refs}));
  for(const patch of [{FUNDED_DEVNET_AGENCY_DELIVERY_CONFIG_FILE:refs.FUNDED_DEVNET_AGENCY_DELIVERY_CONFIG_FILE},{FUNDED_DEVNET_AGENCY_DELIVERY_CONFIG_SHA256:refs.FUNDED_DEVNET_AGENCY_DELIVERY_CONFIG_SHA256},
    {...refs,FUNDED_DEVNET_AGENCY_DELIVERY_CONFIG_FILE:'relative'},{...refs,FUNDED_DEVNET_AGENCY_DELIVERY_CONFIG_FILE:'/run/../token'},{...refs,FUNDED_DEVNET_AGENCY_DELIVERY_CONFIG_SHA256:'B'.repeat(64)}])
    assert.throws(()=>validateDevnetGenerationResidentSelection({...env,...patch}),/delivery|config/i);
  let touched=0;const input={...env,...refs};Object.defineProperty(input,'FUNDED_DEVNET_AGENCY_DELIVERY_CONFIG_FILE',{enumerable:true,get(){touched++;throw Error('REFERENCE GETTER');}});
  assert.throws(()=>validateDevnetGenerationResidentSelection(input));assert.equal(touched,0);
});

function transport(t,behavior){
  const requests=[];
  const mocked=t.mock.method(https,'request',(options,callback)=>{
    const req=new EventEmitter();req.destroy=()=>{req.destroyed=true;return req;};
    req.end=()=>queueMicrotask(()=>{
      const res=new EventEmitter();res.headers={'content-type':'application/json'};res.statusCode=200;res.complete=true;
      res.destroy=()=>{res.destroyed=true;return res;};requests.push({options,req,res});behavior({options,req,res,callback});
    });return req;
  });
  syncBuiltinESMExports();t.after(()=>{mocked.mock.restore();syncBuiltinESMExports();});return requests;
}
const token='synthetic-read-token-for-local-transport-tests';

test('provider transport uses fixed GET TLS roots and returns observations without issuing delivery authority',async t=>{
  const requests=transport(t,({res,callback})=>{callback(res);res.emit('data',Buffer.from('{"data":{"id":"12345"}}'));res.emit('end');});
  assert.deepEqual(await readAgencyProviderJSON({token,resource:'account'}),{data:{id:'12345'}});
  await readAgencyProviderJSON({token,resource:'12345'});
  assert.deepEqual(requests.map(r=>r.options.path),['/2/users/me','/2/tweets/12345?tweet.fields=author_id,created_at,entities']);
  for(const {options} of requests){
    assert.equal(options.hostname,'api.x.com');assert.equal(options.servername,'api.x.com');assert.equal(options.port,443);
    assert.equal(options.method,'GET');assert.equal(options.protocol,'https:');assert.equal(options.agent,false);
    assert.equal(options.rejectUnauthorized,true);assert.deepEqual(options.ca,[...rootCertificates]);
    assert.equal(options.maxHeaderSize,16384);assert.equal(typeof options.checkServerIdentity,'function');
  }
  assert.throws(()=>api.requireCustodyAgencyDelivery({data:{id:'12345'}}));
});

test('provider transport refuses redirects oversized compressed incomplete and malformed responses',async t=>{
  let mode='redirect';const requests=transport(t,({res,callback})=>{
    if(mode==='redirect'){res.statusCode=302;res.headers.location='https://other.example';}
    if(mode==='compressed')res.headers['content-encoding']='gzip';
    if(mode==='length')res.headers['content-length']='32769';
    if(mode==='incomplete')res.complete=false;
    callback(res);
    res.emit('data',Buffer.from(mode==='oversized'?'x'.repeat(32769):mode==='malformed'?'{':'{}'));res.emit('end');
  });
  for(mode of ['redirect','compressed','length','incomplete','oversized','malformed']){
    await assert.rejects(readAgencyProviderJSON({token,resource:'12345'}),error=>error.message==='Authenticated agency provider readback is unavailable.'&&!error.message.includes(token));
    assert.equal(requests.at(-1).req.destroyed,true);assert.equal(requests.at(-1).res.destroyed,true);
  }
  assert.equal(requests.length,6,'No redirect or fallback request may occur.');
});

test('provider transport enforces its full body deadline and destroys the owned connection',async t=>{
  let expire;const timer={};const set=t.mock.method(globalThis,'setTimeout',(fn,delay)=>{assert.equal(delay,15000);expire=fn;return timer;});
  const clear=t.mock.method(globalThis,'clearTimeout',handle=>assert.equal(handle,timer));
  t.after(()=>{set.mock.restore();clear.mock.restore();});
  const requests=transport(t,({res,callback})=>{callback(res);res.emit('data',Buffer.from('{"data":'));expire();});
  await assert.rejects(readAgencyProviderJSON({token,resource:'account'}),/unavailable/);
  assert.equal(requests.length,1);assert.equal(requests[0].req.destroyed,true);assert.equal(requests[0].res.destroyed,true);
});
