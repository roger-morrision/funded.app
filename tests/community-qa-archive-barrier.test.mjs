import test from 'node:test';import assert from 'node:assert/strict';
import {Keypair,TransactionMessage,VersionedTransaction,SystemProgram} from '@solana/web3.js';
import bs58 from 'bs58';
import {executeCommunityJournal} from '../server/community-execution-journal.mjs';
import {DEVNET_GENESIS_HASH} from '../server/automatic-reward-chain.mjs';
const api=await import('../server/community-qa-archive-barrier.mjs').catch(e=>{if(e.code==='ERR_MODULE_NOT_FOUND')return{};throw e;});
function fixture(){const payer=Keypair.generate(),mint=String(Keypair.generate().publicKey),programId=String(Keypair.generate().publicKey),action=String(Keypair.generate().publicKey),state={},store={read:async()=>structuredClone(state),update:async fn=>fn(state)};
 let signs=0,sends=0;const authority={publicKey:payer.publicKey,get secretKey(){signs++;return payer.secretKey;}};
 const intent={cluster:'devnet',authority:String(payer.publicKey),mint,programId,approvedHash:'a'.repeat(64),action,root:'b'.repeat(64),snapshotHash:'c'.repeat(64)};
 const configuration={version:1,cluster:'devnet',genesisHash:DEVNET_GENESIS_HASH,mint,authority:intent.authority,programId,approvedHash:intent.approvedHash,proposalHash:'d'.repeat(64)};
 const connection={getGenesisHash:async()=>DEVNET_GENESIS_HASH,getLatestBlockhash:async()=>({blockhash:String(Keypair.generate().publicKey),lastValidBlockHeight:100}),getFeeForMessage:async()=>({value:5000}),isBlockhashValid:async()=>({value:true}),getBalanceAndContext:async()=>({context:{slot:100},value:4000000000}),sendRawTransaction:async wire=>{sends++;return bs58.encode(VersionedTransaction.deserialize(wire).signatures[0]);}};
 const args={store,connection,key:`community:${mint}:${action}`,intent,authority,expiresAt:9999999999,prove:async()=>null,prepare:async()=>({transaction:new VersionedTransaction(new TransactionMessage({payerKey:payer.publicKey,recentBlockhash:String(Keypair.generate().publicKey),instructions:[SystemProgram.transfer({fromPubkey:payer.publicKey,toPubkey:Keypair.generate().publicKey,lamports:1})]}).compileToV0Message()),lastValidBlockHeight:100,estimatedRentLamports:'0'})};
 const release={version:1,proposalHash:configuration.proposalHash,manifestHash:'e'.repeat(64),mint,programId,authority:intent.authority,approvedHash:intent.approvedHash,root:intent.root,snapshotHash:intent.snapshotHash,migrationSignature:bs58.encode(Buffer.alloc(64,1)),migrationSlot:90,expiresAt:9999999999,claimWindowSeconds:300,serverArchive:{version:1,sha256:'1'.repeat(64),bytes:100,migrationSlot:90},independentArchive:{version:1,sha256:'2'.repeat(64),bytes:101,migrationSlot:90}};
 return{state,store,connection,configuration,args,release,get signs(){return signs;},get sends(){return sends;}};
}
test('pending QA archive barrier blocks actual journal signing and survives a fresh store reader',async()=>{
 assert.equal(typeof api.armCommunityQaArchiveBarrier,'function');const f=fixture();await api.armCommunityQaArchiveBarrier({store:f.store,connection:f.connection,configuration:f.configuration});
 for(let n=0;n<2;n++)await assert.rejects(executeCommunityJournal({...f.args,store:{...f.store,read:async()=>JSON.parse(JSON.stringify(f.state))}}),/archive.*barrier/i);
 assert.equal(f.signs,0);assert.equal(f.sends,0);
});
test('only matching distinct persisted archive-pair release permits the selected journal and cannot be rebound',async()=>{
 assert.equal(typeof api.releaseCommunityQaArchiveBarrier,'function');const f=fixture();await api.armCommunityQaArchiveBarrier({store:f.store,connection:f.connection,configuration:f.configuration});
 for(const change of [r=>r.independentArchive.sha256=r.serverArchive.sha256,r=>r.proposalHash='f'.repeat(64),r=>r.migrationSlot++,r=>r.claimWindowSeconds=301]){const release=structuredClone(f.release);change(release);await assert.rejects(api.releaseCommunityQaArchiveBarrier({store:f.store,release}));}
 await api.releaseCommunityQaArchiveBarrier({store:f.store,release:f.release});
 await executeCommunityJournal(f.args);assert.equal(f.signs,1);assert.equal(f.sends,1);
 const changed=structuredClone(f.release);changed.root='f'.repeat(64);await assert.rejects(api.releaseCommunityQaArchiveBarrier({store:f.store,release:changed}));
});
test('unselected mints remain unchanged while wrong or removed release metadata fails closed for selected mints',async()=>{
 const f=fixture();await executeCommunityJournal(f.args);assert.equal(f.signs,1);assert.equal(f.sends,1);
 const g=fixture();assert.equal(typeof api.armCommunityQaArchiveBarrier,'function');await api.armCommunityQaArchiveBarrier({store:g.store,connection:g.connection,configuration:g.configuration});
 await api.releaseCommunityQaArchiveBarrier({store:g.store,release:g.release});
 const row=g.state.communityExecutions.__qa_archive_barriers_v1[g.configuration.mint];row.release.root='f'.repeat(64);
 await assert.rejects(executeCommunityJournal(g.args));assert.equal(g.signs,0);assert.equal(g.sends,0);
});
test('selected-mint budget binding detects a missing barrier map and pre-sign recheck catches corruption after preparation',async()=>{
 const f=fixture();f.state.communityExecutions={__mint_budgets_v1:{[f.configuration.mint]:{archiveBarrierProposalHash:f.configuration.proposalHash}}};
 await assert.rejects(executeCommunityJournal(f.args),/archive.*barrier/i);assert.equal(f.signs,0);
 const g=fixture();await api.armCommunityQaArchiveBarrier({store:g.store,connection:g.connection,configuration:g.configuration});await api.releaseCommunityQaArchiveBarrier({store:g.store,release:g.release});
 g.connection.getFeeForMessage=async()=>{delete g.state.communityExecutions.__qa_archive_barriers_v1[g.configuration.mint].releaseHash;return{value:5000};};
 await assert.rejects(executeCommunityJournal(g.args));assert.equal(g.signs,0);assert.equal(g.sends,0);
});
test('an existing null or corrupt selected-mint barrier cannot be overwritten by rearming',async()=>{
 for(const bad of [null,false,0,'',[]]){const f=fixture();f.state.communityExecutions={__qa_archive_barriers_v1:{[f.configuration.mint]:bad}};await assert.rejects(api.armCommunityQaArchiveBarrier({store:f.store,connection:f.connection,configuration:f.configuration}));assert.equal(f.signs,0);}
});
test('a corrupt present selected-mint barrier fails closed before budget arming and cannot be treated as unselected',async()=>{
 for(const bad of [null,false,0,'',[]]){const f=fixture();f.state.communityExecutions={__qa_archive_barriers_v1:{[f.configuration.mint]:bad}};await assert.rejects(executeCommunityJournal(f.args),/barrier/i);assert.equal(f.signs,0);assert.equal(f.sends,0);}
});
test('new Node processes reconstruct the same pending and released selected-mint barrier from durable state',async()=>{
 const {execFile}=await import('node:child_process'),{promisify}=await import('node:util'),f=fixture();await api.armCommunityQaArchiveBarrier({store:f.store,connection:f.connection,configuration:f.configuration});
 const url=new URL('../server/community-qa-archive-barrier.mjs',import.meta.url).href,code=`import{enforceCommunityQaArchiveBarrier as check}from${JSON.stringify(url)};const state=JSON.parse(process.argv[1]),intent=JSON.parse(process.argv[2]);try{check({state,intent});process.stdout.write('released');}catch(error){if(!error.message.includes('archive barrier'))throw error;process.stdout.write('blocked');}`;
 const run=()=>promisify(execFile)(process.execPath,['--input-type=module','-e',code,JSON.stringify(f.state),JSON.stringify(f.args.intent)],{timeout:30000});
 assert.equal((await run()).stdout,'blocked');await api.releaseCommunityQaArchiveBarrier({store:f.store,release:f.release});assert.equal((await run()).stdout,'released');
});
test('released archive barrier rejects a changed frozen delivery deadline before signing',async()=>{
 const f=fixture();await api.armCommunityQaArchiveBarrier({store:f.store,connection:f.connection,configuration:f.configuration});await api.releaseCommunityQaArchiveBarrier({store:f.store,release:f.release});
 await assert.rejects(executeCommunityJournal({...f.args,expiresAt:f.release.expiresAt+1}),/deadline/i);assert.equal(f.signs,0);assert.equal(f.sends,0);
});
