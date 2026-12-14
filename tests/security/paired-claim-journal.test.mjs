import test from 'node:test';
import assert from 'node:assert/strict';
import {createPairedClaimJournal,requirePairedJournalMutation} from '../../server/paired-claim-journal.mjs';
import {createPairedClaimRepository} from '../../server/postgres/paired-claims.mjs';

test('paired journal refuses caller stores and copied PostgreSQL labels before any storage or RPC',()=>{
 const deny=()=>assert.fail('Caller dependency reached before actual factory ownership.');
 for(const store of [{read:deny,update:deny},{backend:'postgres',durable:true,databaseUrl:'postgresql://untrusted',read:deny}])
  assert.throws(()=>createPairedClaimJournal({store,connection:new Proxy({},{get:deny})}),/owned|factory|PostgreSQL|integration/i);
});

test('only journal-owned transition functions may mutate private paired rows',async()=>{
 assert.throws(()=>requirePairedJournalMutation(()=>{}),/owned|transition/i);
 const deny=()=>assert.fail('Unbranded mutator reached a pool.');
 const repo=createPairedClaimRepository({pool:new Proxy({},{get:deny}),ensureReady:deny,assertOwned:deny,assertIsolation:deny,onPoison:deny});
 await assert.rejects(repo.transact({generationId:'synthetic',intentId:'a'.repeat(64),resourceKey:'synthetic',authority:'synthetic'},()=>{}),/owned|transition/i);
});
