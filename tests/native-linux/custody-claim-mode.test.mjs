import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {custodySourcePhysicalFixture} from '../helpers/custody-source-physical-fixture.mjs';
import {createCustodyPreparedExecution} from '../../server/custody-prepared-execution.mjs';
import {createAppCustodyRuntime} from '../../server/app-custody-runtime.mjs';
import {createWalletReferralClient} from '../../server/wallet-referral-client.mjs';
import {createWalletReferralResidentHttp} from '../../server/wallet-referral-http.mjs';
import {createReferralAuth} from '../../server/referral-auth.mjs';
import {WALLET_IDENTITY_ORIGIN as origin} from '../../server/wallet-referral-http-data.mjs';
import {createReferralActivityRoutes} from '../../server/routes/referral-activity.mjs';
import {requireDevnetGenerationSourcePermit} from '../../server/devnet-generation-admission.mjs';

test('Selected referral activity marks only current published Standard launch rows through the owned app runtime',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'claim-mode-')),identityFile=join(directory,'identity'),signerFile=join(directory,'signer');
 await writeFile(identityFile,'i'.repeat(48),{mode:0o400});await writeFile(signerFile,'s'.repeat(48),{mode:0o400});
 let privateIdentity;
 const server=createServer((req,res)=>void privateIdentity.handle(req,res));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(async()=>{await new Promise(resolve=>server.close(resolve));privateIdentity?.stop();await privateIdentity?.drain();await rm(directory,{recursive:true,force:true});});
 const endpoint='http://127.0.0.1:'+server.address().port+'/';
 const f=await custodySourcePhysicalFixture(t,{agency:true,walletIdentityReferences:{FUNDED_WALLET_IDENTITY_URL:endpoint,FUNDED_WALLET_IDENTITY_TOKEN_FILE:identityFile},
  residentFinancialReferences:{FUNDED_SIGNER_TOKEN_FILE:signerFile},selectedAppReferences:{FUNDED_DEVNET_GENERATION_CUSTODY_API:'true',FUNDED_SIGNER_URL:endpoint,FUNDED_SIGNER_TOKEN_FILE:signerFile}});
 privateIdentity=createWalletReferralResidentHttp({custodyResident:f.custodyOwner});
 const identity=createWalletReferralClient({store:f.appStore,generation:f.appGeneration});
 const auth=createReferralAuth(f.appStore,{walletReferralClient:identity,requireWalletReferralIdentity:true});
 const options={store:f.appStore,generation:f.appGeneration,walletReferralClient:identity,referralAuth:auth,body:assert.fail,respond:assert.fail};
 const runtime=createAppCustodyRuntime(options),service=await createCustodyPreparedExecution({custodyResident:f.custodyOwner});
 t.after(async()=>{runtime.stop();service.stop();identity.stop();await Promise.all([runtime.drain(),service.drain(),identity.drain()]);});
 assert.throws(()=>createAppCustodyRuntime({...options,store:f.store}));
 const g=f.policy.generation,mint=f.registration.mint,sourceKey='protected-v3-launch:'+mint,prior=g.quarantine.managedSourceMints[0];
 let sends=0;f.connection.sendRawTransaction=async bytes=>{assert.equal(++sends,1);return f.landVault(Buffer.from(bytes).toString('base64')).signature;};
 assert.equal(runtime.claimMode(await f.appStore.read(),mint),null);
 const target={schemaVersion:1,preparationId:f.preparation.preparationId};
 await service.execute(target);assert.equal(runtime.claimMode(await f.appStore.read(),mint),null);
 assert.equal((await service.recover(target)).terminalOutcome,'succeeded');
 const state=await f.appStore.read(),opens=f.keyOpens;
 assert.equal(runtime.claimMode(state,mint),'standard-v3-claim');
 assert.throws(()=>requireDevnetGenerationSourcePermit(runtime.claimMode(state,mint)));
 const stale=[
  (s,l)=>s.key.kind='plain-pair-launch',(s,l)=>s.key.mint=prior,
  (s,l)=>s.binding.generationId='other-generation',(s,l)=>s.binding.generationIdentityDigest='0'.repeat(64),
  (s,l)=>s.native.slot=g.baseline.slot,(s,l)=>l.cluster='mainnet-beta',(s,l)=>l.onchainVerified=false,
  (s,l)=>l.marketingAgency.version='other-agency',(s,l)=>l.pumpFeeRoute.scope='shared',
  (s,l)=>l.pumpFeeRoute.programId=prior,(s,l)=>l.pumpFeeRoute.initialAuthority=prior,
 ];
 for(const change of stale){const copy=structuredClone(state);change(copy.devnetGenerationSources[sourceKey],copy.launches[mint]);assert.equal(runtime.claimMode(copy,mint),null);}
 const pair=nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(109)),wallet=bs58.encode(pair.publicKey);
 const challenge=await auth.prepareCombined('siws',origin,'devnet',{referralCode:null,referralSource:null}),i=challenge.input;
 const bytes=Buffer.from(`${i.domain} wants you to sign in with your Solana account:\n${wallet}\n\n${i.statement}\n\nURI: ${i.uri}\nVersion: ${i.version}\nChain ID: ${i.chainId}\nNonce: ${i.nonce}\nIssued At: ${i.issuedAt}\nExpiration Time: ${i.expirationTime}`);
 const session=await auth.verifyCombined({kind:'siws',challengeId:challenge.challengeId,wallet,signatureType:'ed25519',signedMessage:bytes.toString('base64'),signature:bs58.encode(nacl.sign.detached(bytes,pair.secretKey))},origin,'devnet');
 assert(session?.token);
 await f.appStore.update(s=>{
  s.launches[prior]={...s.launches[mint],mint:prior,claimMode:'standard-v3-claim'};
  for(const asset of [mint,prior])s.v3ReferralPayouts[asset]={recipient:wallet,mint:asset,collectionSignature:'collection-'+asset,
   level:1,amount:'10',signature:'payout-'+asset,status:'finalized',balanceDeltaVerified:true,claimMode:'standard-v3-claim'};
 });
 let result;
 const activity=createReferralActivityRoutes({store:f.appStore,custodyRuntime:runtime,walletKey:value=>value,referralSession:()=>auth.session(session.token),
  respond:(_res,status,data)=>{assert.equal(status,200);result=data;}});
 await activity.handleReferralActivity({method:'GET'},{},new URL('/api/referral-claims?wallet='+wallet,origin));
 assert.equal(result.claims.length,2);
 assert.equal(result.claims.find(row=>row.mint===mint).claimMode,'standard-v3-claim');
 assert.equal(result.claims.find(row=>row.mint===prior).claimMode,undefined);
 assert.equal(f.keyOpens,opens);assert.equal(sends,1);
});
