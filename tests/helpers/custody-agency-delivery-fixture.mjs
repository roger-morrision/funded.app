// Isolated PG + readonly dummy provider references. HTTPS observations below
// are synthetic; no live provider, credential or financial transport is used.
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,chmod,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {CONFIGURED_DEVNET_PROGRAM} from '../../configured-devnet-program.js';
import {custodySourcePhysicalFixture} from './custody-source-physical-fixture.mjs';
import {createCustodyPreparedExecution} from '../../server/custody-prepared-execution.mjs';
import {requirePostgresStoreIdentity} from '../../server/postgres-store.mjs';
import {allocationAuditHash} from '../../server/allocation-audit-hash.mjs';

export async function custodyAgencyDeliveryFixture(t){
  const directory=await mkdtemp(join(tmpdir(),'agency-delivery-native-')),publicMount='/run/funded-custody-agency-delivery',privateMount='/run/secrets';
  const config={version:1,cluster:'devnet',genesisHash:'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',generationId:'devnet-isolation-testing',programId:CONFIGURED_DEVNET_PROGRAM.programId,programDataSha256:CONFIGURED_DEVNET_PROGRAM.programDataSha256,apiOrigin:'https://api.x.com',publicOrigin:'https://funded.vip',accountId:'12345',handle:'fundedvip',outboxAccount:'fundedvip',credentialFile:'/run/secrets/agency-x-read-token'};
  const pub=join(directory,'public'),secret=join(directory,'secret');await mkdir(pub);await mkdir(secret);
  const bytes=JSON.stringify(config)+'\n';await writeFile(join(pub,'config.json'),bytes,{mode:0o444});await chmod(join(pub,'config.json'),0o444);
  await writeFile(join(secret,'agency-x-read-token'),'synthetic-read-token-for-isolated-native-fixture\n',{mode:0o400});await chmod(join(secret,'agency-x-read-token'),0o400);
  const mounted=[];t.after(async()=>{for(const path of mounted.reverse())execFileSync('umount',[path]);assert(directory.startsWith('/tmp/agency-delivery-native-'));await rm(directory,{recursive:true,force:true});});
  for(const [source,target] of [[pub,publicMount],[secret,privateMount]]){await mkdir(target,{recursive:true});execFileSync('mount',['--bind',source,target]);mounted.push(target);execFileSync('mount',['-o','remount,bind,ro',target]);}
  const refs={FUNDED_DEVNET_AGENCY_DELIVERY_CONFIG_FILE:publicMount+'/config.json',FUNDED_DEVNET_AGENCY_DELIVERY_CONFIG_SHA256:createHash('sha256').update(bytes).digest('hex')};
  const f=await custodySourcePhysicalFixture(t,{agency:true,agencyDeliveryReferences:refs});
  const service=await createCustodyPreparedExecution({custodyResident:f.custodyOwner});t.after(async()=>{service.stop();await service.drain();});
  let setupSends=0;f.connection.sendRawTransaction=async bytes=>{assert.equal(++setupSends,1);return f.landVault(Buffer.from(bytes).toString('base64')).signature;};
  const target={schemaVersion:1,preparationId:f.preparation.preparationId};
  await service.execute(target);assert.equal(setupSends,1);
  const terminal=await service.recover(target);assert.equal(terminal.terminalOutcome,'succeeded');
  const mint=f.registration.mint,launch=(await f.store.read()).launches[mint];
  assert(launch?.marketingAgency,'Actual completed agency publication must precede the delivery fixture.');
  const context={store:f.store,identity:requirePostgresStoreIdentity(f.store),connection:f.connection,generation:f.generation};
  const producerKeyOpens=f.keyOpens,createdAt=new Date(Date.now()-5000).toISOString(),eventId=`agency:${mint}:0:0`;
  const event={id:eventId,kind:'agency_promotion',cluster:'devnet',occurredAt:createdAt,text:`Immutable promotion\nhttps://funded.vip/token/${mint}`};
  const row={key:eventId,mint,programId:config.programId,approvedHash:config.programDataSha256,sequence:0,amount:'10000000',recipient:f.standardAgency.promotionRecipient,event,eventHash:allocationAuditHash(event),status:'queued',createdAt};
  await f.store.update(state=>{state.v3AgencyPromotions||={};state.v3AgencyPromotions[eventId]=row;});
  // Fixture-only provisioning; the production producer never creates a table
  // or broadens role privileges. Its actual app reader performs only SELECT.
  await f.control.query('CREATE TABLE public.x_post_outbox(account_id text,event_id text,payload jsonb,status text,result jsonb)');
  await f.control.query('GRANT SELECT ON public.x_post_outbox TO isolation_app');
  await f.control.query('INSERT INTO public.x_post_outbox VALUES($1,$2,$3,$4,$5)',['fundedvip',eventId,event,'posted',{id:'123456',url:'https://x.com/i/web/status/123456'}]);
  const post={id:'123456',author_id:config.accountId,text:event.text,created_at:new Date(Date.now()-1000).toISOString()};
  return{...f,context,config,refs,eventId,event,row,post,privateSource:secret,producerKeyOpens,get producerSends(){return setupSends;},get currentKeyOpens(){return f.keyOpens;}};
}
