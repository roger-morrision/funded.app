import {NATIVE_MINT} from '@solana/spl-token';
// Real private and public loopback HTTP, signed wallet sessions, sealed SQL, synthetic bank.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {createAppTradeReferralRuntime} from '../../server/app-trade-referral-runtime.mjs';
import {generationSourceFixture,sourceKey} from './devnet-generation-source-fixture.mjs';
import {createCustodyResidentService} from '../../server/custody-resident-service.mjs';
import {createAppCustodyRuntime} from '../../server/app-custody-runtime.mjs';
import {createWalletReferralClient} from '../../server/wallet-referral-client.mjs';
import {createReferralAuth} from '../../server/referral-auth.mjs';
import {readJsonBody} from '../../server/request-body.mjs';
import {WALLET_IDENTITY_ORIGIN as origin} from '../../server/wallet-referral-http-data.mjs';
export const pair=seed=>nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(seed));
const message=(i,wallet)=>`${i.domain} wants you to sign in with your Solana account:\n${wallet}\n\n${i.statement}\n\nURI: ${i.uri}\nVersion: ${i.version}\nChain ID: ${i.chainId}\nNonce: ${i.nonce}\nIssued At: ${i.issuedAt}\nExpiration Time: ${i.expirationTime}`;
export function claimBank(f){
 const context=()=>({slot:f.clock.slot+1});
 f.connection.getSignatureStatuses=async signatures=>({context:context(),value:signatures.map(s=>{const tx=f.transactions.get(s);return tx?{slot:tx.slot,confirmationStatus:'finalized',err:tx.meta.err}:null;})});
 f.connection.getLatestBlockhashAndContext=async()=>({context:context(),value:{blockhash:sourceKey(74),lastValidBlockHeight:2000}});
 f.connection.getBalanceAndContext=async()=>({context:context(),value:4000000000});
 f.connection.getMinimumBalanceForRentExemption=async size=>size?2039280:890880;
 f.connection.getFeeForMessage=async()=>({context:context(),value:10000});
 f.connection.isBlockhashValid=async()=>({context:context(),value:true});
 f.connection.getBlockHeight=async()=>1000;
}
export async function fixture(t,{onReadBody}={}){
 const base=await generationSourceFixture(t);

 const directory=await mkdtemp(join(tmpdir(),'custody-public-execution-')),tokenFile=join(directory,'custody-token'),identityFile=join(directory,'identity-token');
 await writeFile(tokenFile,'c'.repeat(48),{mode:0o400});await writeFile(identityFile,'i'.repeat(48),{mode:0o400});
 let service;const calls=[],privateServer=createServer((req,res)=>{calls.push(req.url);if(service)void service.handle(req,res);else{res.writeHead(503);res.end();}});
 await new Promise(resolve=>privateServer.listen(0,'127.0.0.1',resolve));const endpoint=`http://127.0.0.1:${privateServer.address().port}/`;
 t.after(async()=>{if(service){service.stop();await service.drain();}await new Promise(resolve=>privateServer.close(resolve));await rm(directory,{recursive:true,force:true});});
 const referralFile=join(directory,'referral-key');
 await writeFile(referralFile,JSON.stringify([...pair(4).secretKey]),{mode:0o400});
 const release=await base.nextRelease({tradeEndpoint:endpoint,residentEnv:{...base.residentEnv,
  FUNDED_SIGNER_TOKEN_FILE:tokenFile,FUNDED_WALLET_IDENTITY_URL:endpoint,FUNDED_WALLET_IDENTITY_TOKEN_FILE:identityFile,
  FUNDED_APP_TRADE_REFERRALS_ENABLED:'true',FUNDED_TRADE_FEE_OWNER:sourceKey(3),SOLANA_REFERRAL_PAYOUT_SECRET_KEY_FILE:referralFile}});
 const f={...base,...release};
 service=await createCustodyResidentService({custodyResident:f.custodyOwner});
 const identity=createWalletReferralClient({store:f.appStore,generation:f.appGeneration}),auth=createReferralAuth(f.appStore,{walletReferralClient:identity,requireWalletReferralIdentity:true}),routes=[];
 const makeRoute=()=>{const route=createAppCustodyRuntime({store:f.appStore,generation:f.appGeneration,walletReferralClient:identity,referralAuth:auth,body:req=>{onReadBody?.(req);return readJsonBody(req,{maxBytes:8192,timeoutMs:2000});},respond:(res,status,data)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(data));}});for(const action of ['prepare','execute','recover'])assert.equal(route.publicPost('/api/custody/reward-vault/'+action),true);assert.equal(route.publicPost('/api/custody/reward-vault/unknown'),false);routes.push(route);return route;};
 let route=makeRoute();const publicServer=createServer((req,res)=>{void route.handle(req,res,new URL(req.url,origin)).then(handled=>{if(!handled){res.writeHead(404);res.end();}});});await new Promise(resolve=>publicServer.listen(0,'127.0.0.1',resolve));
 t.after(async()=>{await new Promise(resolve=>publicServer.close(resolve));for(const r of routes)r.stop();identity.stop();await Promise.all([...routes.map(r=>r.drain()),identity.drain()]);});
 async function login(seed=31){const k=pair(seed),wallet=bs58.encode(k.publicKey),challenge=await auth.prepareCombined('siws',origin,'devnet',{referralCode:null,referralSource:null}),bytes=Buffer.from(message(challenge.input,wallet));const result=await auth.verifyCombined({challengeId:challenge.challengeId,kind:'siws',wallet,signatureType:'ed25519',signedMessage:bytes.toString('base64'),signature:bs58.encode(nacl.sign.detached(bytes,k.secretKey))},origin,'devnet');assert(result?.token);return result.token;}
 const runtime=createAppTradeReferralRuntime({store:f.appStore,generation:f.appGeneration,solanaCluster:'devnet',env:f.appEnv,
  body:()=>assert.fail(),respond:()=>assert.fail(),referralPayoutKeypair:()=>assert.fail()});
 t.after(async()=>{runtime.stop();await runtime.drain();});
 async function call(action,input,cookie='',appOrigin=origin,method='POST'){
  const response=await fetch('http://127.0.0.1:'+publicServer.address().port+'/api/trade-referrals/'+action,{method,headers:{origin:appOrigin,'content-type':'application/json',cookie:'funded_referral_session='+cookie},body:JSON.stringify(input)});
  assert.equal(response.headers.get('cache-control'),'no-store');return{status:response.status,available:response.ok,data:await response.json()};
 }
 return {...f,login,call,runtime,calls,endpoint,service,auth,publicUrl:`http://127.0.0.1:${publicServer.address().port}`};
}
export const terms={trader:sourceKey(1),mint:sourceKey(8),side:'buy',quoteMint:String(NATIVE_MINT),quoteDecimals:9,quoteAmountRaw:'1000000000',feeRaw:'10000000'};
