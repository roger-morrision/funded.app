// Run only around an externally controlled restart of a disposable network-none
// PostgreSQL container. These arguments select assertions, never admission.
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {Transaction} from '@solana/web3.js';
import {createPostgresStore,inspectPostgresStoreIdentity} from '../../server/postgres-store.mjs';
import {ownProcessStore} from '../../server/process-store-ownership.mjs';
import {createPairedClaimJournal,consumePairedSigningTicket,consumePairedTransportPermit} from '../../server/paired-claim-journal.mjs';
import {pairedClaimDigest,requirePairedClaimIntent} from '../../server/paired-claim-intent.mjs';
import {quotePairedClaimCosts} from '../../server/paired-claim-costs.mjs';
import {pairedClaimFixture} from './paired-claim-fixture.mjs';

assert.equal(process.platform,'linux');assert.equal(process.env.MAINNET_LAUNCH_TEST_DB_GO,'disposable-network-none-unix');
const phase=process.argv[2];assert(['before','after'].includes(phase));
const f=await pairedClaimFixture(),store=ownProcessStore(createPostgresStore('postgresql://postgres@localhost/funded_launch_test?host=%2Ftmp%2Fpgsocket'));
f.connection.getBalanceAndContext=async()=>({context:{slot:1000},value:10000000000});f.connection.getBlockHeight=async()=>400;
const journal=createPairedClaimJournal({store,connection:f.connection}),intentId=requirePairedClaimIntent(f.intent).intentHash,pins={generationId:f.intent.generationId,intentId,phase:'funding'};
const expectedPath='/tmp/pgsocket/paired-journal-restart.json';
try{
 await store.health();const identity=await inspectPostgresStoreIdentity(store);
 if(phase==='before'){
  let row=await journal.reserveIntent({intent:f.intent,intentHash:intentId,preparation:{phase:'funding',before:f.before}});
  const tx=Transaction.from(Buffer.from(f.original.transactionBase64,'base64'));for(const s of tx.signatures)if(String(s.publicKey)!==f.intent.wallet)s.signature=null;
  row=await journal.retainWalletApproval({...pins,expectedRevision:row.revision,transactionBase64:tx.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64')});
  const signed=await journal.reserveSigning({...pins,expectedRevision:row.revision,messageHash:row.phases.funding.messageHash,costQuote:quotePairedClaimCosts({intent:f.intent,phase:'funding',before:f.before})});
  consumePairedSigningTicket(signed.ticket,{intentId,phase:'funding',messageHash:row.phases.funding.messageHash});
  row=await journal.archiveSigned({...pins,ticket:signed.ticket,original:f.original});
  const reserved=await journal.reserveTransport({...pins,expectedRevision:row.revision,wireHash:row.phases.funding.original.wireHash});
  consumePairedTransportPermit(reserved.permit,{intentId,phase:'funding',wireHash:row.phases.funding.original.wireHash});
  // No raw send is invoked. A reserved original survives regardless of whether
  // a process crashed immediately before or after its one permitted invocation.
  await writeFile(expectedPath,JSON.stringify({digest:pairedClaimDigest(reserved.row),server:identity.databaseServerIdentitySha256}),{flag:'wx'});
 }else{
  const expected=JSON.parse(await readFile(expectedPath,'utf8')),row=await journal.readIntent(pins);
  assert.equal(identity.databaseServerIdentitySha256,expected.server);assert.equal(pairedClaimDigest(row),expected.digest);
  assert.equal(row.phases.funding.original.transactionBase64,f.original.transactionBase64);assert.equal(row.phases.funding.transport.status,'reserved');
  await assert.rejects(journal.reserveSigning({...pins,expectedRevision:row.revision,messageHash:row.phases.funding.messageHash,costQuote:row.phases.funding.costQuote}),/sign|reservation/i);
  await assert.rejects(journal.reserveTransport({...pins,expectedRevision:row.revision,wireHash:row.phases.funding.original.wireHash}),/transport|reservation/i);
 }
 console.log(`paired journal actual PostgreSQL restart ${phase}: PASS`);
}finally{await journal.drain();await store.close();}
