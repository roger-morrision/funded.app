// Actual isolated custody writer/SQL/native verification. Deterministic wallet
// signatures and RPC chain events are synthetic; no SourcePermit or physical send.
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {devnetCustodyFixture} from '../helpers/devnet-isolation-fixture.mjs';
import {launchPreparationRequest,addManagedLaunchEvent} from '../helpers/devnet-generation-launch-event.mjs';
import {initializeDevnetGenerationCustodyResident,requireDevnetGenerationCustodyResident} from '../../server/devnet-generation-custody.mjs';
import {processLifecycle} from '../../server/process-lifecycle.mjs';
const api=await import('../../server/devnet-generation-launch-setup.mjs').catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return{};throw error;});

async function fixture(t){
 assert.equal(typeof api.createLaunchSetupProducer,'function');
 const actual=await devnetCustodyFixture(t),transactions=new Map(),f={...actual,store:actual.writerStore,transactions};
 f.connection.getTransaction=async signature=>transactions.get(signature)||null;
 f.connection.getSignatureStatuses=async signatures=>({context:{slot:f.clock.slot+1},value:signatures.map(signature=>{const tx=transactions.get(signature);return tx?{confirmationStatus:'finalized',err:tx.meta.err,slot:tx.slot}:null;})});
 const input=await launchPreparationRequest(f),prepared=await f.generation.prepareLaunch(input.request),event=await addManagedLaunchEvent(f,input);
 const producer=api.createLaunchSetupProducer({custodyResident:f.custodyOwner});t.after(async()=>{producer.stop();await producer.drain();});
 return{...f,input,event,producer,request:{mint:input.record.mint,preparationId:prepared.preparationId,signature:event.signature,registration:event.record}};
}

test('actual native-created launch setup is sealed privately before managed publication and is usable only as reward vault facts',async t=>{
 const f=await fixture(t),result=await f.producer.recordNativeCreation(f.request),pins={store:f.store,generation:f.generation,kind:'reward-vault',mint:f.request.mint},facts=api.requireLaunchSetupIdentity(result.setupIdentity,pins);
 assert.equal(facts.stage,'native-created-setup-pending');assert.equal(facts.financialAdmission,false);assert.equal(facts.sourceHash,result.setupId);assert.equal(facts.native.signature,f.event.signature);assert(facts.native.slot>f.policy.generation.baseline.slot);
 assert.equal((await f.store.read()).launches[f.request.mint],undefined);assert.equal((await f.store.read()).devnetGenerationSources['protected-v3-launch:'+f.request.mint],undefined);
 await assert.rejects(f.generation.inspectSource({source:{kind:'protected-v3-launch',mint:f.request.mint}}),/membership.*unavailable/i);
 await assert.rejects(async()=>f.generation.requireSource({source:{kind:'protected-v3-launch',mint:f.request.mint},operation:'custody-sign'}),{code:'DEVNET_GENERATION_ADAPTER_UNSUPPORTED'});
 const repeated=await f.producer.recordNativeCreation(structuredClone(f.request));assert.equal(repeated.setupId,result.setupId);
 const inspected=await f.producer.inspectRewardVaultSetup({mint:f.request.mint,setupId:result.setupId});assert.deepEqual(api.requireLaunchSetupIdentity(inspected.setupIdentity,pins),facts);
 for(const changed of [{...pins,store:f.appStore},{...pins,kind:'paired'},{...pins,mint:f.policy.generation.deployment.authority}])assert.throws(()=>api.requireLaunchSetupIdentity(result.setupIdentity,changed),/differs|reward-vault/i);
 assert.throws(()=>api.requireLaunchSetupIdentity(structuredClone(result.setupIdentity),pins),/actual private/i);
 await assert.rejects(f.app.query("SELECT payload FROM funded_private.sealed_entities WHERE bucket='launchSetupSources'"),/permission/i);
 assert.equal((await f.control.query("SELECT count(*)::int AS n FROM funded_private.sealed_entities WHERE bucket='launchSetupSources'")).rows[0].n,1);
 assert(!Object.hasOwn(await f.appStore.read(),'launchSetupSources'));
});

test('actual launch setup refuses changed preparation creator policy and native signatures without a sealed write',async t=>{
 const f=await fixture(t);
 await assert.rejects(f.producer.recordNativeCreation({...f.request,verified:true}),/exact/i);
 let reads=0;const accessor={...f.request,registration:{...f.request.registration}};Object.defineProperty(accessor.registration,'policySignature',{enumerable:true,get(){reads++;throw Error('Caller registration getter');}});await assert.rejects(f.producer.recordNativeCreation(accessor),/accessor|hidden/i);assert.equal(reads,0);
 await assert.rejects(f.producer.recordNativeCreation({...f.request,preparationId:'not-the-original'}),/preparation/i);
 const changed=structuredClone(f.request);changed.registration.communityAllocation=4;await assert.rejects(f.producer.recordNativeCreation(changed),/policy|signature/i);
 const signature=f.event.transaction.transaction.signatures[0];f.event.transaction.transaction.signatures[0]=f.event.transaction.transaction.signatures[1];
 await assert.rejects(f.producer.recordNativeCreation(f.request),/native|creation|signature/i);f.event.transaction.transaction.signatures[0]=signature;
 assert.equal((await f.control.query("SELECT count(*)::int AS n FROM funded_private.sealed_entities WHERE bucket='launchSetupSources'")).rows[0].n,0);
 const good=await f.producer.recordNativeCreation(f.request);f.event.transaction.meta.err={InstructionError:[0,'Custom']};await assert.rejects(f.producer.inspectRewardVaultSetup({mint:f.request.mint,setupId:good.setupId}),/finalized|native|creation/i);f.event.transaction.meta.err=null;
 const programData=[...f.accounts.values()].find(account=>account.data?.length>45&&account.data.readUInt32LE(0)===3),original=Buffer.from(programData.data);programData.data[programData.data.length-1]^=1;
 try{await assert.rejects(f.producer.inspectRewardVaultSetup({mint:f.request.mint,setupId:good.setupId}),/ProgramData|program|reviewed|hash/i);}finally{programData.data=original;}
});

test('actual launch setup tracks its first current check and joins stopped work without a native or SQL write',async t=>{
 const f=await fixture(t),lock=await f.control.connect();await lock.query('BEGIN');await lock.query('LOCK TABLE funded_private.generation_registry IN ACCESS EXCLUSIVE MODE');
 const pending=f.producer.recordNativeCreation(f.request);let failure,drain;void pending.catch(error=>{failure=error;});
 try{let blocked=false;const deadline=Date.now()+5000;while(Date.now()<deadline){blocked=(await f.control.query("SELECT EXISTS(SELECT 1 FROM pg_catalog.pg_stat_activity WHERE datname=current_database() AND usename='isolation_writer' AND wait_event_type='Lock') AS blocked")).rows[0].blocked;if(blocked)break;await new Promise(resolve=>setTimeout(resolve,20));}assert(blocked);assert(processLifecycle.stats().active>0);let done=false;drain=processLifecycle.drain(['operation']).then(()=>{done=true;});await new Promise(setImmediate);assert.equal(done,false);f.producer.stop();await assert.rejects(f.producer.recordNativeCreation(f.request),/stopped|unavailable/i);}finally{await lock.query('ROLLBACK');lock.release();await pending.catch(()=>{});if(drain)await drain;}
 assert.match(failure.message,/stopped|unavailable|ownership/i);assert.equal((await f.control.query("SELECT count(*)::int AS n FROM funded_private.sealed_entities WHERE bucket='launchSetupSources'")).rows[0].n,0);
});

test('actual launch setup lost COMMIT acknowledgement preserves one original for a fresh actual writer',async t=>{
 const connect=pg.Pool.prototype.connect,seen=new WeakSet();let armed=false,committed=false,f;
 const wrap=client=>{if(!seen.has(client)){seen.add(client);const query=client.query.bind(client);client.query=(...args)=>{const result=query(...args);if(typeof args[0]==='string'&&args[0].startsWith('INSERT INTO funded_private.sealed_entities')&&args[1]?.[0]==='launchSetupSources')armed=true;return armed&&args[0]==='COMMIT'?Promise.resolve(result).then(()=>{armed=false;committed=true;throw Error('Lost launch setup COMMIT acknowledgement.');}):result;};}return client;};
 pg.Pool.prototype.connect=function(...args){const callback=args.at(-1);return typeof callback==='function'?connect.call(this,(error,client,release)=>callback(error,error?client:wrap(client),release)):connect.call(this).then(wrap);};
 try{f=await fixture(t);await assert.rejects(f.producer.recordNativeCreation(f.request),/acknowledgement/i);assert.equal(committed,true);await assert.rejects(f.producer.recordNativeCreation(f.request),/unavailable|uncertain|ownership/i);}finally{pg.Pool.prototype.connect=connect;}
 assert.equal((await f.control.query("SELECT count(*)::int AS n FROM funded_private.sealed_entities WHERE bucket='launchSetupSources'")).rows[0].n,1);
 const owner=await initializeDevnetGenerationCustodyResident({resident:f.resident}),actual=requireDevnetGenerationCustodyResident(owner);f.trackStore(actual.store);const fresh=api.createLaunchSetupProducer({custodyResident:owner});t.after(async()=>{fresh.stop();await fresh.drain();});
 const recovered=await fresh.recordNativeCreation(f.request);assert.equal(api.requireLaunchSetupIdentity(recovered.setupIdentity,{store:actual.store,generation:actual.generation,kind:'reward-vault',mint:f.request.mint}).native.signature,f.event.signature);
 assert.equal((await f.control.query("SELECT count(*)::int AS n FROM funded_private.sealed_entities WHERE bucket='launchSetupSources'")).rows[0].n,1);
});
