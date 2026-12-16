import test from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import {syncBuiltinESMExports} from 'node:module';
import {EventEmitter} from 'node:events';
import {chown} from 'node:fs/promises';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {custodyAgencyDeliveryFixture} from '../helpers/custody-agency-delivery-fixture.mjs';
import {loadCustodyAgencyDelivery,requireCustodyAgencyDelivery} from '../../server/custody-agency-delivery-provider.mjs';
import {verifyCustodyAgencyQuote} from '../../server/custody-native-agency-adapter.mjs';

test('readonly agency provider binds actual Linux references and PostgreSQL originals without granting native billing',async t=>{
  const f=await custodyAgencyDeliveryFixture(t),requests=[];let change=null;
  const mocked=t.mock.method(https,'request',(options,callback)=>{
    const req=new EventEmitter();req.destroy=()=>req;req.end=()=>queueMicrotask(async()=>{
      try{
        requests.push(options.path);const res=new EventEmitter();res.statusCode=200;res.headers={'content-type':'application/json'};res.complete=true;res.destroy=()=>res;
        const account=options.path==='/2/users/me';
        let payload=account?{id:f.config.accountId,username:f.config.handle}:structuredClone(f.post);
        if(!account&&change)payload=await change(payload);
        callback(res);res.emit('data',Buffer.from(JSON.stringify({data:payload})));res.emit('end');
      }catch(error){req.emit('error',error);}
    });return req;
  });syncBuiltinESMExports();t.after(()=>{mocked.mock.restore();syncBuiltinESMExports();});
  const cap=await loadCustodyAgencyDelivery({context:f.context,eventId:f.eventId});
  const proof=requireCustodyAgencyDelivery(cap,{context:f.context,eventId:f.eventId,eventHash:f.row.eventHash,postId:f.post.id});
  assert.equal(proof.delivery.authorId,f.config.accountId);assert.equal(proof.delivery.text,f.event.text);assert.equal(proof.sourceHash.length,64);
  assert.equal(proof.financialAdmission,false);assert.equal(proof.signingAllowed,false);assert.equal(proof.transportAllowed,false);
  assert.deepEqual(requests,['/2/users/me','/2/tweets/123456?tweet.fields=author_id,created_at,entities']);
  assert.throws(()=>requireCustodyAgencyDelivery({...proof},{context:f.context}));
  await assert.rejects(verifyCustodyAgencyQuote({context:f.context,request:{adapter:{kind:'agency-promotion-v1',input:proof}},wire:null}),/unsupported|provider/);
  for(const patch of [{id:'999999'},{author_id:'99999'},{text:'Different publication'},{created_at:'2000-01-01T00:00:00Z'}]){
    change=async post=>({...post,...patch});await assert.rejects(loadCustodyAgencyDelivery({context:f.context,eventId:f.eventId}),/unavailable/);
  }
  change=async post=>{await f.control.query("UPDATE public.x_post_outbox SET result=$1 WHERE event_id=$2",[{id:'654321',url:'https://x.com/i/web/status/654321'},f.eventId]);return post;};
  await assert.rejects(loadCustodyAgencyDelivery({context:f.context,eventId:f.eventId}),/unavailable/);
  const before=requests.length;
  await assert.rejects(loadCustodyAgencyDelivery({context:{...f.context,connection:{}},eventId:f.eventId}),/owner|connection/);
  assert.equal(requests.length,before,'Foreign connection must fail before authenticated readback.');
  assert.equal(f.currentKeyOpens,f.producerKeyOpens,'Provider observations must not reopen the setup authority.');assert.equal(f.producerSends,1,'Only the earlier synthetic setup may transport.');
  const clock=t.mock.method(Date,'now',()=>proof.observedAt+60001);assert.throws(()=>requireCustodyAgencyDelivery(cap,{context:f.context}),/freshness/);clock.mock.restore();
  // The actual image runs as node (1000). A root-owned parent/readonly mount
  // may contain a 0400 token owned by that process, without granting other roles.
  await chown(join(f.privateSource,'agency-x-read-token'),1000,1000);
  const reader=new URL('../../server/custody-agency-delivery-config.mjs',import.meta.url).href;
  execFileSync(process.execPath,['--input-type=module','-e',`import {readAgencyDeliveryCredential} from ${JSON.stringify(reader)}; const value=readAgencyDeliveryCredential({credentialFile:'/run/secrets/agency-x-read-token'}); if(value.length<32)process.exit(1);`],{uid:1000,gid:1000,stdio:'pipe'});
  t.diagnostic('Synthetic HTTPS observations, actual isolated PG/readonly mounts only; no provider delivery or native billing acceptance.');
});
