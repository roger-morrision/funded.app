// Actual isolated v3 primary writer/root readonly policy/FILE. Native RPC and
// wallet keys are synthetic QA facts; no financial SourcePermit or send grant.
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {Keypair,PublicKey} from '@solana/web3.js';
import {MintLayout,TOKEN_PROGRAM_ID} from '@solana/spl-token';
import {APPROVED_PROTOCOL_FEE_SPLIT} from '../../distribution-policy.js';
import {canonicalGenerationJSON,devnetGenerationDigest as hash,devnetGenerationDigests,devnetGenerationConfigurationDigest,loadDevnetGenerationPolicy} from '../../server/devnet-generation-policy.mjs';
import {initializeDevnetGeneration} from '../../server/devnet-generation-admission.mjs';
import {initializeDevnetGenerationResident} from '../../server/devnet-generation-resident.mjs';
import {initializeDevnetGenerationCustodyResident,requireDevnetGenerationCustodyResident} from '../../server/devnet-generation-custody.mjs';
import {createPostgresStore} from '../../server/postgres-store.mjs';
import {establishGenerationSourceUpline} from './devnet-generation-upline-fixture.mjs';
import {devnetOperatorFixture} from './devnet-isolation-fixture.mjs';
import {generationOperatorRpc} from './devnet-generation-operator-rpc.mjs';
import {provisionDevnetGenerationOperator,admitDevnetGenerationOperatorRelease} from '../../server/devnet-generation-operator.mjs';
export const sourceKey=n=>String(Keypair.fromSeed(new Uint8Array(32).fill(n)).publicKey);
export async function generationSourceFixture(t){
 const rpc=await generationOperatorRpc(t),f=await devnetOperatorFixture(t,{rpcUrl:rpc.url});rpc.attach(f);await provisionDevnetGenerationOperator({env:f.operatorEnv});const transactions=new Map(),{connection,accounts,clock,rewardStore}=f;
 const initialAppStore=createPostgresStore(f.appUrl,{policy:f.policy,env:f.appEnv});f.trackStore(initialAppStore);const initialAppGeneration=await initializeDevnetGeneration({policy:f.policy,env:f.appEnv,store:initialAppStore,rewardStore,connection}),initialResident=await initializeDevnetGenerationResident({policy:f.policy,env:f.residentEnv,store:initialAppStore,rewardStore,connection}),initialCustodyOwner=await initializeDevnetGenerationCustodyResident({resident:initialResident}),initialActual=requireDevnetGenerationCustodyResident(initialCustodyOwner);f.trackStore(initialActual.store);Object.assign(f,{appStore:initialAppStore,appGeneration:initialAppGeneration,resident:initialResident,custodyOwner:initialCustodyOwner,writerStore:initialActual.store,generation:initialActual.generation});
 connection.getTransaction=async signature=>transactions.get(signature)||null;connection.getParsedTransaction=connection.getTransaction;connection.getSignatureStatuses=async signatures=>({value:signatures.map(signature=>{const tx=transactions.get(signature);return tx?{confirmationStatus:'finalized',err:tx.meta.err,slot:tx.slot}:null;})});
 const oldMint=Buffer.alloc(MintLayout.span);MintLayout.encode({mintAuthorityOption:0,mintAuthority:PublicKey.default,supply:1000000000000000n,decimals:6,isInitialized:true,freezeAuthorityOption:0,freezeAuthority:PublicKey.default},oldMint);accounts.set(sourceKey(8),{owner:TOKEN_PROGRAM_ID,executable:false,data:oldMint,lamports:2000000});
 await f.writerStore.update(state=>{state.adminSettings.protocolFeePolicy={revision:1,split:APPROVED_PROTOCOL_FEE_SPLIT};});await establishGenerationSourceUpline(t,f);
 const options={store:f.writerStore,rewardStore,policy:f.policy,env:f.residentEnv,connection};
 async function openWriter({policy=f.policy,appEnv=f.appEnv,residentEnv=f.residentEnv}={}){const appStore=createPostgresStore(f.appUrl,{policy,env:appEnv});f.trackStore(appStore);const appGeneration=await initializeDevnetGeneration({policy,env:appEnv,store:appStore,rewardStore,connection}),resident=await initializeDevnetGenerationResident({policy,env:residentEnv,store:appStore,rewardStore,connection}),custodyOwner=await initializeDevnetGenerationCustodyResident({resident}),actual=requireDevnetGenerationCustodyResident(custodyOwner);f.trackStore(actual.store);return{store:actual.store,generation:actual.generation,appStore,appGeneration,resident,custodyOwner};}
 async function nextRelease({residentEnv=null,admit=true,build='d'.repeat(40)}={}){
  const base=JSON.parse(canonicalGenerationJSON(f.policy));base.runtimeRelease={...base.runtimeRelease,serial:2,previousReleaseDigest:devnetGenerationDigests(f.policy).runtimeReleaseDigest,build};
  const operatorEnv={...f.operatorEnv,FUNDED_BUILD_ID:base.runtimeRelease.build};base.runtimeRelease.operatorConfigurationSha256=devnetGenerationConfigurationDigest(operatorEnv);const appEnv={...f.appEnv,FUNDED_BUILD_ID:base.runtimeRelease.build},nextResidentEnv={...(residentEnv||f.residentEnv),FUNDED_BUILD_ID:base.runtimeRelease.build};base.runtimeRelease.configurationSha256=devnetGenerationConfigurationDigest(appEnv);base.runtimeRelease.residentConfigurationSha256=devnetGenerationConfigurationDigest(nextResidentEnv);const raw=canonicalGenerationJSON(base)+'\n';await writeFile(join(f.directory,'policy.json'),raw);appEnv.FUNDED_DEVNET_GENERATION_POLICY_SHA256=hash(Buffer.from(raw));nextResidentEnv.FUNDED_DEVNET_GENERATION_POLICY_SHA256=appEnv.FUNDED_DEVNET_GENERATION_POLICY_SHA256;operatorEnv.FUNDED_DEVNET_GENERATION_POLICY_SHA256=appEnv.FUNDED_DEVNET_GENERATION_POLICY_SHA256;const policy=await loadDevnetGenerationPolicy({env:appEnv});
  if(admit)await admitDevnetGenerationOperatorRelease({env:operatorEnv});
  const appStore=createPostgresStore(f.appUrl,{policy,env:appEnv});f.trackStore(appStore);if(!admit)return{policy,env:appEnv,appEnv,operatorEnv,residentEnv:nextResidentEnv,store:appStore,appStore,rewardStore,connection,generation:null};
  const appGeneration=await initializeDevnetGeneration({policy,env:appEnv,store:appStore,rewardStore,connection}),resident=await initializeDevnetGenerationResident({policy,env:nextResidentEnv,store:appStore,rewardStore,connection}),custodyOwner=await initializeDevnetGenerationCustodyResident({resident}),actual=requireDevnetGenerationCustodyResident(custodyOwner);f.trackStore(actual.store);return{policy,env:nextResidentEnv,residentEnv:nextResidentEnv,appEnv,operatorEnv,store:actual.store,appStore,appGeneration,resident,custodyOwner,rewardStore,connection,generation:actual.generation,openWriter:()=>openWriter({policy,appEnv,residentEnv:nextResidentEnv})};
 }
 return {...f,...options,generation:f.generation,accounts,transactions,clock,rpc,nextRelease,openWriter,rewardFilePath:join(f.directory,'rewards.json'),traderWallet:sourceKey(1),inviterWallet:sourceKey(2)};
}
