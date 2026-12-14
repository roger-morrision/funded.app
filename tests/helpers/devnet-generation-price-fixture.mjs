// Actual role-separated PG/FILE with fixed SDK HTTP native reads. Public
// policy/key/token references below are QA-only; keys/tokens are never opened.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,chmod,rm} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Keypair,PublicKey} from '@solana/web3.js';
import {devnetCustodyFixture} from './devnet-isolation-fixture.mjs';
import {generationOperatorRpc} from './devnet-generation-operator-rpc.mjs';
import {configuredDevnetProgram,CONFIGURED_DEVNET_PROGRAM} from '../../configured-devnet-program.js';
import {V3_DEVNET_FUNDED_MINT,V3_DEVNET_FUNDED_POOL} from '../../server/buyback-assets.mjs';
import {priceConfigAddress} from '../../server/buyback-price-signer.mjs';
const key=n=>String(Keypair.fromSeed(new Uint8Array(32).fill(n)).publicKey);
export async function devnetPriceFixture(t,{signer=key(55),nativeSigner=signer,mode=0o444,readonly=true,withPricePin=true}={}){
 const rpc=await generationOperatorRpc(t),directory=await mkdtemp(join(tmpdir(),'generation-price-')),mount='/run/funded-generation-price',program=CONFIGURED_DEVNET_PROGRAM.programId,reviewed=configuredDevnetProgram('devnet',program);let mounted=false;
 t.after(async()=>{if(mounted)execFileSync('umount',[mount]);assert(directory.startsWith('/tmp/generation-price-'));await rm(directory,{recursive:true,force:true});});
 const config={cluster:'devnet',maxDailyLamports:'50000000',programs:[{programId:program,programDataSha256:CONFIGURED_DEVNET_PROGRAM.programDataSha256,authority:key(12),upgradeAuthority:reviewed.upgradeAuthority,mint:String(V3_DEVNET_FUNDED_MINT),pool:String(V3_DEVNET_FUNDED_POOL),assetConfiguration:'onchain-v1',maxOrderLamports:'10000000',allowCurve:false,allowOwnCoin:true}]},bytes=JSON.stringify(config)+'\n';await writeFile(join(directory,'public.json'),bytes,{mode});await chmod(join(directory,'public.json'),mode);await chmod(directory,0o755);await mkdir(mount,{recursive:true});execFileSync('mount',['--bind',directory,mount]);mounted=true;if(readonly)execFileSync('mount',['-o','remount,bind,ro',mount]);
 const references={PRICE_SIGNER_KEY_FILE:mount,PRICE_SIGNER_CONFIG_FILE:mount+'/public.json',PRICE_SIGNER_CONFIG_SHA256:createHash('sha256').update(bytes).digest('hex'),FUNDED_DEVNET_BUYBACK_PRICE_SIGNER:signer,FUNDED_PRICE_PEER_TOKEN_FILE:mount};
 const f=await devnetCustodyFixture(t,{priceReferences:withPricePin?references:{},residentRuntimeReferences:{SOLANA_RPC_URL:rpc.url}});rpc.attach(f);const data=Buffer.concat([createHash('sha256').update('account:BuybackPriceConfig').digest().subarray(0,8),new PublicKey(nativeSigner).toBuffer()]);f.accounts.set(String(priceConfigAddress(program)),{owner:new PublicKey(program),executable:false,lamports:1000,data});
 return{...f,rpc,priceReferences:references,priceEnv:f.priceEnv??{...references,SOLANA_RPC_URL:rpc.url,DATABASE_URL:f.appUrl,AUTOMATIC_REWARD_STORE_PATH:join(f.directory,'rewards.json'),SOLANA_CLUSTER:'devnet',VITE_SOLANA_CLUSTER:'devnet',FUNDED_SKIP_LOCAL_ENV:'true',FUNDED_DEVNET_GENERATION_PRICE_RESIDENT:'true',FUNDED_BUILD_ID:f.policy.runtimeRelease.build,FUNDED_DEVNET_GENERATION_POLICY_FILE:f.appEnv.FUNDED_DEVNET_GENERATION_POLICY_FILE,FUNDED_DEVNET_GENERATION_POLICY_SHA256:f.appEnv.FUNDED_DEVNET_GENERATION_POLICY_SHA256,FUNDED_CUSTODY_DATABASE_URL_FILE:f.residentEnv.FUNDED_CUSTODY_DATABASE_URL_FILE,FUNDED_CUSTODY_DATABASE_URL_SHA256:f.residentEnv.FUNDED_CUSTODY_DATABASE_URL_SHA256}};
}
