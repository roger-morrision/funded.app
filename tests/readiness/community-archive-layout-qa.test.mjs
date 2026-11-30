import test from 'node:test';import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';import {join} from 'node:path';import {createHash} from 'node:crypto';
import {PublicKey} from '@solana/web3.js';import {unpackMint,unpackAccount,TOKEN_PROGRAM_ID} from '@solana/spl-token';
import {communityArchiveFixture} from './community-archive-fixture.mjs';
import {deriveAgencyPolicyV3,agencyDiscriminator} from '../../agency-mint-router-v3.js';
import {encodeAgencyRules} from '../../agency-rules-v3.js';
import {DEFAULT_AGENCY_RULES} from '../../config/agency-rules.js';
for(const size of [383,423,663])test('community preparation reads the immutable window from policy layout '+size,async t=>{
 const f=await communityArchiveFixture(t),address=deriveAgencyPolicyV3(f.program,f.launch).address,original=f.connection.getAccountInfo,bytes=Buffer.alloc(size);
 agencyDiscriminator('MintAgencyPolicyV3').copy(bytes);f.launch.toBuffer().copy(bytes,8);
 if(size!==383)encodeAgencyRules({...DEFAULT_AGENCY_RULES,communityWindowSeconds:300}).copy(bytes,size-40);
 // Carry bytes occupy the old extension offset in the modern layout.
 if(size===663)bytes.fill(255,383,423);
 f.connection.getAccountInfo=async key=>key.equals(address)?{owner:f.program,executable:false,data:bytes}:original(key);
 const prepared=await f.service().prepare(f.input);assert.equal(prepared.manifest.claimWindowSeconds,size===383?DEFAULT_AGENCY_RULES.communityWindowSeconds:300);
 assert.equal(prepared.manifest.expiresAt,prepared.snapshot.blockTime+prepared.manifest.claimWindowSeconds);
});
for(const mode of ['wrong-owner','wrong-mint','malformed-rules'])test('modern community policy rejects '+mode,async t=>{
 const f=await communityArchiveFixture(t),address=deriveAgencyPolicyV3(f.program,f.launch).address,original=f.connection.getAccountInfo,bytes=Buffer.alloc(663);
 agencyDiscriminator('MintAgencyPolicyV3').copy(bytes);f.launch.toBuffer().copy(bytes,8);encodeAgencyRules().copy(bytes,623);
 if(mode==='wrong-mint')bytes.fill(0,8,40);if(mode==='malformed-rules')bytes[623]^=1;
 f.connection.getAccountInfo=async key=>key.equals(address)?{owner:mode==='wrong-owner'?f.authority:f.program,executable:false,data:bytes}:original(key);
 await assert.rejects(f.service().prepare(f.input),/Community launch settings|agency settings/);
});
for(const mode of ['control','classic-mint-trailing-byte','classic-token-trailing-byte'])test('archive restart '+mode+' requires supported raw account layout',async t=>{
 const f=await communityArchiveFixture(t),r=await f.service().prepare(f.input);
 const p=JSON.parse(await readFile(join(f.directory,r.snapshotEvidence.sha256+'.json'),'utf8'));
 const isMint=mode!=='classic-token-trailing-byte',row=isMint?p.evidence.bankEvidence.mint:p.evidence.bankEvidence.accounts[0];
 if(mode!=='control')row.account.dataBase64=Buffer.concat([Buffer.from(row.account.dataBase64,'base64'),Buffer.from([99])]).toString('base64');
 let sdkAccepted=false,sdkError;try{(isMint?unpackMint:unpackAccount)(new PublicKey(row.address),{...row.account,owner:new PublicKey(row.account.owner),data:Buffer.from(row.account.dataBase64,'base64')},TOKEN_PROGRAM_ID);sdkAccepted=true;}catch(e){sdkError=e.constructor.name;}
 assert.equal(sdkAccepted,mode==='control');
 const bytes=Buffer.from(JSON.stringify(p)),sha=createHash('sha256').update(bytes).digest('hex');await writeFile(join(f.directory,sha+'.json'),bytes);
 await f.store.transaction(s=>Object.assign(s.communityDrops[String(f.launch)].snapshotEvidence,{sha256:sha,bytes:bytes.length}));
 for(const name of Object.keys(f.connection))if(typeof f.connection[name]==='function')f.connection[name]=async()=>{throw Error('No RPC/current balances');};
 let accepted=false,error;try{await f.reopen().prepared(f.launch);accepted=true;}catch(e){error=e.message;}
 console.log(JSON.stringify({mode,sdkAccepted,sdkError,validContentHash:true,offlineRestartAccepted:accepted,error}));
 assert.equal(accepted,mode==='control','Malformed raw bank must not qualify even with a valid content hash');
});
