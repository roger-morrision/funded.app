import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {devnetCustodyFixture} from '../helpers/devnet-isolation-fixture.mjs';
import {custodyLaunchSetupFixture} from '../helpers/custody-launch-setup-fixture.mjs';
import {createLaunchServiceQuoteProducer} from '../../server/custody-launch-service-quote.mjs';
import {verifyRewardVaultSetupEligibility} from '../../server/custody-launch-setup-eligibility.mjs';
import {initializeDevnetGenerationCustodyResident,requireDevnetGenerationCustodyResident} from '../../server/devnet-generation-custody.mjs';
import {processLifecycle} from '../../server/process-lifecycle.mjs';
test('private quote COMMIT lost acknowledgement retains one immutable original for a fresh actual owner',async t=>{
 const connect=pg.Pool.prototype.connect,seen=new WeakSet();let armed=false,committed=false,f,producer;
 const wrap=client=>{if(!seen.has(client)){seen.add(client);const query=client.query.bind(client);client.query=(...args)=>{const result=query(...args);if(typeof args[0]==='string'&&args[0].startsWith('INSERT INTO funded_private.sealed_entities')&&args[1]?.[0]==='launchSetupServiceQuotes')armed=true;return armed&&args[0]==='COMMIT'?Promise.resolve(result).then(()=>{armed=false;committed=true;throw Error('Lost private quote COMMIT acknowledgement.');}):result;};}return client;};
 pg.Pool.prototype.connect=function(...args){const callback=args.at(-1);return typeof callback==='function'?connect.call(this,(error,client,release)=>callback(error,error?client:wrap(client),release)):connect.call(this).then(wrap);};
 try{f=await devnetCustodyFixture(t,{launchServicePolicy:true});producer=createLaunchServiceQuoteProducer({custodyResident:f.custodyOwner});t.after(async()=>{producer.stop();await producer.drain();});await assert.rejects(producer.issue({mint:f.policy.generation.deployment.authority,payer:f.policy.generation.deployment.keeper}),/acknowledgement/i);assert.equal(committed,true);await assert.rejects(producer.issue({mint:f.policy.generation.deployment.authority,payer:f.policy.generation.deployment.keeper}),/unavailable|ownership|uncertain/i);}finally{pg.Pool.prototype.connect=connect;}
 const rows=(await f.control.query("SELECT payload FROM funded_private.sealed_entities WHERE bucket='launchSetupServiceQuotes'")).rows;assert.equal(rows.length,1);
 const owner=await initializeDevnetGenerationCustodyResident({resident:f.resident}),actual=requireDevnetGenerationCustodyResident(owner);f.trackStore(actual.store);const fresh=createLaunchServiceQuoteProducer({custodyResident:owner});t.after(async()=>{fresh.stop();await fresh.drain();});assert.deepEqual(await fresh.inspect({quoteId:rows[0].payload.id}),rows[0].payload);
});
test('app written quote and paid labels never replace missing private provenance',async t=>{
 const missingId='launch_service_1_1111111111111111',f=await custodyLaunchSetupFixture(t,{claimChange:record=>record.launchServiceFee.quoteId=missingId});await f.control.query("INSERT INTO public.state_entities(bucket,entity_key,payload) VALUES('launchServiceQuotes',$1,$2::jsonb)",[missingId,JSON.stringify({...f.quote,id:missingId,paid:true,finalized:true,verified:true})]);await assert.rejects(verifyRewardVaultSetupEligibility({context:f.context,mint:f.request.sources[0].mint,setupId:f.setup.setupId}),/actual private launch service quote scope/i);
});
test('actual private quote epoch cannot follow changed registry labels',async t=>{
 const f=await custodyLaunchSetupFixture(t);await f.control.query("UPDATE funded_private.generation_registry SET payload=jsonb_set(payload,'{binding,generationIdentityDigest}',to_jsonb($1::text)) WHERE entity_key='active'",['e'.repeat(64)]);await assert.rejects(f.quoteProducer.inspect({quoteId:f.quote.id}),/generation|marker|binding|epoch/i);await assert.rejects(verifyRewardVaultSetupEligibility({context:f.context,mint:f.request.sources[0].mint,setupId:f.setup.setupId}),/generation|marker|binding|epoch/i);
});
test('quote stop during actual SQL ownership wait stays tracked and inserts no second original',async t=>{
 const f=await custodyLaunchSetupFixture(t),lock=await f.control.connect();await lock.query('BEGIN');await lock.query('LOCK TABLE funded_private.generation_registry IN ACCESS EXCLUSIVE MODE');const pending=f.quoteProducer.issue({mint:f.input.record.mint,payer:f.input.record.creatorWallet});let failure;void pending.catch(e=>{failure=e;});
 try{let blocked=false;const deadline=Date.now()+5000;while(Date.now()<deadline){blocked=(await f.control.query("SELECT EXISTS(SELECT 1 FROM pg_catalog.pg_stat_activity WHERE datname=current_database() AND usename='isolation_writer' AND wait_event_type='Lock') AS blocked")).rows[0].blocked;if(blocked)break;await new Promise(resolve=>setTimeout(resolve,20));}assert(blocked);assert(processLifecycle.stats().active>0);f.quoteProducer.stop();await assert.rejects(f.quoteProducer.inspect({quoteId:f.quote.id}),/stopped/i);}finally{await lock.query('ROLLBACK');lock.release();await pending.catch(()=>{});await f.quoteProducer.drain();}
 assert.match(failure.message,/stopped|unavailable|ownership/i);assert.equal((await f.control.query("SELECT count(*)::int AS n FROM funded_private.sealed_entities WHERE bucket='launchSetupServiceQuotes'")).rows[0].n,1);
});
