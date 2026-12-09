import test from 'node:test';import assert from 'node:assert/strict';
import {Keypair,PublicKey,Transaction,SystemProgram} from '@solana/web3.js';import bs58 from 'bs58';
import {createFreshManifest,digest} from '../scripts/devnet-e2e/community-fresh-manifest.mjs';
const api=await import('../scripts/devnet-e2e/community-fresh-aborted-cleanup.mjs').catch(e=>{if(e.code==='ERR_MODULE_NOT_FOUND')return{};throw e;});
function fixture(){const manifest=createFreshManifest({version:1,scope:'fresh-archived-community-devnet',cluster:'devnet',phase:'proposal',runDirectoryHash:'e'.repeat(64),localRevision:'a'.repeat(40),deployedRevision:'b'.repeat(40),mint:String(Keypair.generate().publicKey),wallet:String(Keypair.generate().publicKey),identity:{source:'private-qa-keygen-v1',mintAbsent:true,walletBalanceLamports:'0'},deposit:{signature:bs58.encode(Buffer.alloc(64,1)),slot:10,afterSlot:9,amountLamports:'5000000000'},claimWindowSeconds:300}),state={version:1,mint:manifest.mint,wallet:manifest.wallet,funder:manifest.funder,proposalHash:digest(manifest),wires:{},completed:{}},failure={kind:'operator-aborted-before-completion',reportSha256:'f'.repeat(64)};return{manifest,state,failure};}
test('aborted fresh authorization pins original manifest journal and failure report without classifying success',()=>{
 assert.equal(typeof api.createFreshAbortedEvidence,'function');const f=fixture(),evidence=api.createFreshAbortedEvidence(f);
 assert.equal(evidence.status,'unverified');assert.equal(evidence.airdropVerified,false);
 assert.throws(()=>api.assertFreshAbortedCleanupAuthorization({...f,evidence,env:{}}),/aborted.*approval/i);
 const env={QA_COMMUNITY_FRESH_ABORT_CLEANUP_APPROVED:`${f.manifest.localRevision}:${digest(f.manifest)}:${digest(evidence)}`};api.assertFreshAbortedCleanupAuthorization({...f,evidence,env});
 for(const mutate of [e=>e.airdropVerified=true,e=>e.status='verified',e=>e.manifestHash='a'.repeat(64),e=>e.originalJournalHash='b'.repeat(64),e=>e.failure.reportSha256='0'.repeat(64)]){const e=structuredClone(evidence);mutate(e);assert.throws(()=>api.assertFreshAbortedCleanupAuthorization({...f,evidence:e,env}));}
});
test('aborted cleanup permits only exact genuine full sale then one refund and handles a fund-only zero-token return',()=>{
 assert.equal(typeof api.assertFreshAbortedInventory,'function');
 api.assertFreshAbortedInventory({action:'refund',actualTokenRaw:'0',genuineTokenRaw:'0',history:[]});
 api.assertFreshAbortedInventory({action:'sell',actualTokenRaw:'100',genuineTokenRaw:'100',history:[]});
 const history=[{label:'sell:trade',proof:{finalized:true,tokenDebitRaw:'100',netCreditLamports:'1'}}];api.assertFreshAbortedInventory({action:'refund',actualTokenRaw:'0',genuineTokenRaw:'100',history});
 for(const input of [{action:'sell',actualTokenRaw:'101',genuineTokenRaw:'100',history:[]},{action:'sell',actualTokenRaw:'100',genuineTokenRaw:'100',history},{action:'refund',actualTokenRaw:'0',genuineTokenRaw:'100',history:[]},{action:'refund',actualTokenRaw:'1',genuineTokenRaw:'100',history},{action:'refund',actualTokenRaw:'0',genuineTokenRaw:'0',history:[{label:'refund'}]}])assert.throws(()=>api.assertFreshAbortedInventory(input));
});
test('aborted refund unsigned message contains only the exact residual return to the original funder',()=>{
 assert.equal(typeof api.assertFreshAbortedRefundMessage,'function');const f=fixture(),wallet=new PublicKey(f.manifest.wallet),funder=new PublicKey(f.manifest.funder),build=to=>new Transaction({feePayer:wallet,recentBlockhash:String(Keypair.generate().publicKey)}).add(SystemProgram.transfer({fromPubkey:wallet,toPubkey:to,lamports:95000}));
 api.assertFreshAbortedRefundMessage({manifest:f.manifest,transaction:build(funder),beforeLamports:100000,feeLamports:5000});
 assert.throws(()=>api.assertFreshAbortedRefundMessage({manifest:f.manifest,transaction:build(Keypair.generate().publicKey),beforeLamports:100000,feeLamports:5000}));
 const extra=build(funder).add(SystemProgram.transfer({fromPubkey:wallet,toPubkey:funder,lamports:1}));assert.throws(()=>api.assertFreshAbortedRefundMessage({manifest:f.manifest,transaction:extra,beforeLamports:100000,feeLamports:5000}));
 assert.throws(()=>api.assertFreshAbortedRefundMessage({manifest:f.manifest,transaction:build(funder),beforeLamports:100001,feeLamports:5000}));
});
