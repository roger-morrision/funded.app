// Isolated PG and immutable generation deployment with signed synthetic RPC facts.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdir,writeFile} from 'node:fs/promises';
import {createCustodyPreparedExecution} from '../../server/custody-prepared-execution.mjs';
import {createWalletReferralResidentHttp} from '../../server/wallet-referral-http.mjs';
import {createWalletReferralClient} from '../../server/wallet-referral-client.mjs';
import {createReferralAuth} from '../../server/referral-auth.mjs';
import {createPaymentHistoryReader} from '../../server/payment-history.mjs';
import nacl from 'tweetnacl';
import {createCustodyResidentClient} from '../../server/custody-resident-client.mjs';
import {createAppCustodyRuntime} from '../../server/app-custody-runtime.mjs';
import {Keypair,PublicKey,Transaction,SystemProgram} from '@solana/web3.js';
import bs58 from 'bs58';
import {custodyV3FundingFixture} from '../helpers/custody-v3-funding-fixture.mjs';
import {custodySourcePhysicalFixture} from '../helpers/custody-source-physical-fixture.mjs';
import {deriveMintAutomationV3} from '../../mint-automation-v3.js';
import {creatorVaultPda} from '@pump-fun/pump-sdk';
import {verifyV3PumpCollection} from '../../server/v3-collection-proof.mjs';
import {deriveMintRouterV3} from '../../mint-router-v3.js';
import {deriveSolCreditV3} from '../../mint-router-v3-token.js';
import {createCustodyPreparationProducer} from '../../server/custody-preparation-producer.mjs';
import {createCustodyReservationJournal} from '../../server/custody-reservation-journal.mjs';
import {custodyHash,requireCustodyNativeQuote,resolveCustodyNativeContext,verifyCustodyNativeQuote} from '../../server/custody-native-costs.mjs';
import {verifyCustodyV3SettlementTerminal,buildCustodyV3Settlement} from '../../server/custody-native-v3-settlement-adapter.mjs';
import {assertDevnetGenerationSourcePermit} from '../../server/devnet-generation-admission.mjs';
import {verifyCustodyNativeTerminal,requireCustodyNativeTerminal} from '../../server/custody-native-proof.mjs';
import {publishCustodyV3Settlement} from '../../server/custody-v3-settlement-publication.mjs';
import {prepareCustodyV3FundingIntent} from '../../server/custody-v3-funding-intent.mjs';

async function agencyFixture(t){
  const tokenFile='/tmp/collection-resident-token';
  const identityFile='/tmp/collection-identity-token',origin='https://funded.vip';
  await writeFile(identityFile,'i'.repeat(48),{mode:0o400});
  await writeFile(tokenFile,'p'.repeat(48),{mode:0o400});
  const calls=[];
  const server=createServer(async(req,res)=>{if(await identityService.handle(req,res))return;calls.push(req.url);await service.handle(req,res);});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
  const f=await custodySourcePhysicalFixture(t,{agency:true,autoSettlement:true,
    walletIdentityReferences:{FUNDED_WALLET_IDENTITY_URL:'http://127.0.0.1:'+server.address().port+'/',FUNDED_WALLET_IDENTITY_TOKEN_FILE:identityFile},
    selectedAppReferences:{FUNDED_DEVNET_GENERATION_CUSTODY_API:'true',FUNDED_SIGNER_URL:'http://127.0.0.1:'+server.address().port+'/',FUNDED_SIGNER_TOKEN_FILE:tokenFile},
    residentFinancialReferences:{FUNDED_SIGNER_TOKEN_FILE:tokenFile}});
  const service=await createCustodyPreparedExecution({custodyResident:f.custodyOwner});
  const identityService=createWalletReferralResidentHttp({custodyResident:f.custodyOwner});
  const identity=createWalletReferralClient({store:f.appStore,generation:f.appGeneration});
  const auth=createReferralAuth(f.appStore,{walletReferralClient:identity,requireWalletReferralIdentity:true});
  t.after(async()=>{identity.stop();identityService.stop();await Promise.all([identity.drain(),identityService.drain()]);});
  async function login(k,code=null){
    const wallet=String(k.publicKey),c=await auth.prepareCombined('siws',origin,'devnet',{referralCode:code,referralSource:code?'direct':null}),i=c.input;
    const bytes=Buffer.from(i.domain+' wants you to sign in with your Solana account:\n'+wallet+'\n\n'+i.statement+'\n\nURI: '+i.uri+'\nVersion: '+i.version+'\nChain ID: '+i.chainId+'\nNonce: '+i.nonce+'\nIssued At: '+i.issuedAt+'\nExpiration Time: '+i.expirationTime);
    const result=await auth.verifyCombined({challengeId:c.challengeId,kind:'siws',wallet,signatureType:'ed25519',
      signedMessage:bytes.toString('base64'),signature:bs58.encode(nacl.sign.detached(bytes,k.secretKey))},origin,'devnet');
    assert(result?.token);return result;
  }
  const inviter=Keypair.fromSeed(new Uint8Array(32).fill(94)),referral=await login(inviter);
  const creatorLogin=await login(f.input.creator,referral.walletReferral.registration.code);
  t.after(async()=>{service.stop();await service.drain();});
  const target={schemaVersion:1,preparationId:f.preparation.preparationId};
  f.connection.sendRawTransaction=async bytes=>f.landVault(Buffer.from(bytes).toString('base64')).signature;
  await service.execute(target);
  const reserve=f.accounts.get(String(f.reserve.destination));
  reserve.data.writeBigUInt64LE(0n,64);
  await assert.rejects(service.recover(target),/reserve/i);
  assert.equal((await f.journal.readOriginal(f.scope)).terminal.outcome,'succeeded');
  assert.equal((await f.store.read()).launches?.[f.registration.mint],undefined);
  reserve.data.writeBigUInt64LE(BigInt(f.reserve.amount),64);
  const client=createCustodyResidentClient({store:f.appStore,generation:f.appGeneration});
  t.after(async()=>{client.stop();await client.drain();});
  const vaultPreparation=await client.inspectPreparation({kind:'reward-vault',inputs:{mint:f.registration.mint}});
  assert.equal(vaultPreparation.preparationId,target.preparationId);
  const projection=await client.recoverPrepared({preparationId:vaultPreparation.preparationId});
  assert.equal(projection.terminalOutcome,'succeeded');
  assert.equal((await f.store.read()).launches[f.registration.mint]?.signature,f.registration.signature);
  assert.deepEqual(calls.splice(0),['/custody/inspect-preparation','/custody/recover']);
  const mint=f.registration.mint,programId=f.policy.generation.deployment.programId,router=deriveMintRouterV3(programId,mint);
  const keeper=f.policy.generation.deployment.keeper,vault=String(creatorVaultPda(router.address));
  const bank=lamports=>({owner:SystemProgram.programId,executable:false,data:Buffer.alloc(0),lamports});
  f.accounts.set(keeper,bank(895880));f.accounts.set(vault,bank(1000890880));
  const at=value=>({context:{slot:f.clock.slot+2},value}),blockhash=String(new PublicKey(Buffer.alloc(32,43)));
  const c=f.connection,priorStatus=c.getSignatureStatuses;
  c.getSignatureStatuses=async signatures=>at((await priorStatus(signatures)).value);
  c.getLatestBlockhashAndContext=async()=>at({blockhash,lastValidBlockHeight:200});
  c.getBalanceAndContext=async address=>at(String(address)===keeper?f.accounts.get(keeper).lamports:f.native.balance);
  c.isBlockhashValid=async value=>at(value===blockhash);c.getBlockHeight=async()=>100;
  c.getMinimumBalanceForRentExemption=async space=>({0:890880,106:1628640,144:1893120,152:1948800})[space];
  const input={schemaVersion:1,kind:'pump-curve-sol-collection',inputs:{mint,settledLamports:'0'}};
  await assert.rejects(service.prepare({...input,inputs:{mint,settledLamports:'1'}}));
  c.getFeeForMessage=async()=>at(5001);await assert.rejects(service.prepare(input));
  c.getFeeForMessage=async()=>at(5000);
  const prepared=await service.prepare(input),id={schemaVersion:1,preparationId:prepared.preparationId};
  assert.equal((await service.prepare(input)).preparationId,id.preparationId);
  const producer=createCustodyPreparationProducer({custodyResident:f.custodyOwner});
  t.after(async()=>{producer.stop();await producer.drain();});
  const ref=await producer.reservationReference({preparationId:id.preparationId});
  const scope={genesisHash:ref.genesisHash,authority:ref.authority,reservationId:ref.reservationId};
  let sends=0,original;
  c.sendRawTransaction=async bytes=>{
    sends++;original=await f.journal.readOriginal(scope);
    assert.equal(original.original.transactionBase64,Buffer.from(bytes).toString('base64'));
    throw Error('Synthetic lost keeper acknowledgement');
  };
  const outcome=await service.execute(id);
  assert.equal(sends,1);assert.equal(outcome.transportState,'uncertain');
  assert.equal(original.signerInvocations[0].policy.role,'keeper');
  assert.deepEqual(original.requiredSigners,[keeper]);
  assert.equal(original.quote.maximumAuthorityDebitLamports,'0');
  assert.deepEqual(original.quote.payerLiabilities,[{payer:keeper,maximumDebitLamports:'5000',floorLamports:'890880',floorComparison:'gte'}]);
  const reopened=await createCustodyPreparedExecution({custodyResident:f.custodyOwner});
  t.after(async()=>{reopened.stop();await reopened.drain();});
  assert.equal((await reopened.execute(id)).signature,outcome.signature);assert.equal(sends,1);
  const tx=Transaction.from(Buffer.from(original.original.transactionBase64,'base64'));
  const signature=bs58.encode(tx.signature),message=tx.compileMessage(),preBalances=message.accountKeys.map(k=>f.accounts.get(String(k))?.lamports||0);
  const postBalances=[...preBalances],slot=f.clock.slot+10;
  postBalances[0]-=5000;postBalances[message.accountKeys.findIndex(k=>String(k)===vault)]-=1000000000;
  postBalances[message.accountKeys.findIndex(k=>k.equals(router.address))]+=1000000000;
  const transaction={slot,blockTime:Math.floor(Date.now()/1000)-1,transaction:{message,signatures:[signature]},meta:{err:null,fee:5000,preBalances,postBalances,loadedAddresses:{writable:[],readonly:[]}}};
  f.transactions.set(signature,transaction);f.clock.slot+=100;
  f.accounts.get(keeper).lamports-=5000;f.accounts.get(vault).lamports-=1000000000;
  postBalances[0]--;
  assert.notEqual((await reopened.recover(id)).terminalOutcome,'succeeded');
  assert.equal((await f.store.read()).collections?.[signature],undefined);
  postBalances[0]++;
  const runtime=createAppCustodyRuntime({store:f.appStore,generation:f.appGeneration,walletReferralClient:identity,referralAuth:auth,
    body:req=>req.input,respond:(res,status,data)=>Object.assign(res,{status,data})});
  t.after(async()=>{runtime.stop();await runtime.drain();});
  const request=async(path,input,token='synthetic-collection-keeper')=>{
    const url=new URL('https://richpad.fun/api/keeper/'+path),res={setHeader(){}};
    assert.equal(runtime.publicPost(url.pathname),false);
    assert.equal(await runtime.handle({method:input?'POST':'GET',headers:{authorization:'Bearer '+token},input},res,url),true);
    return res;
  };
  assert.equal((await request('collection-candidates',null,'wrong')).status,401);
  const candidates=await request('collection-candidates');
  assert.equal(candidates.status,200);assert.deepEqual(candidates.data.pendingV3Collections,[{mint,reservationId:scope.reservationId}]);
  assert.equal(candidates.data.mints[0].collectionStatus,'verification-pending');
  assert.equal((await request('reconcile-v3-collection',{mint,reservationId:f.scope.reservationId})).status,409);
  const recovered=await request('reconcile-v3-collection',candidates.data.pendingV3Collections[0]);
  assert.equal(recovered.status,200);assert.equal(recovered.data.signature,signature);
  assert.deepEqual(calls.splice(0),['/custody/recover']);
  const projected=await request('collection-candidates');
  assert.deepEqual(projected.data.pendingV3Collections,[]);
  assert.equal(projected.data.pendingV3Settlements[0].collectionSignature,signature);
  assert.equal((await reopened.execute(id)).signature,signature);assert.equal(sends,1);
  const proof=await verifyV3PumpCollection({transaction,signature,programId,mint});
  assert.equal((await f.store.read()).collections[signature].custodyReservationId,scope.reservationId);
  const url=new URL('https://richpad.fun/api/keeper/collect'),res={setHeader(){}};
  assert.equal(runtime.publicPost(url.pathname),false);
  assert.equal(await runtime.handle({method:'POST',headers:{authorization:'Bearer synthetic-collection-keeper'},input:{mint}},res,url),true);
  assert.equal(res.status,200);assert.equal(res.data.collectionSignature,signature);assert.equal(res.data.collectedLamports,1000000000);
  assert.deepEqual(calls,['/custody/inspect-preparation','/custody/recover']);
  assert.equal(sends,1);
  const claimRequest=async(path,input,token)=>{
    const url=new URL(origin+'/api/tokens/'+mint+'/v3-'+path),res={setHeader(){}};
    assert.equal(runtime.publicPost(url.pathname),true);
    assert.equal(await runtime.handle({method:'POST',socket:{remoteAddress:'127.0.0.1'},headers:{origin,cookie:'funded_referral_session='+(token||'')},input},res,url),true);
    return res;
  };
  return{...f,mint,authority:f.key,router,proof,collected:{signature},runtime,reopened,service,keeperRequest:request,claimRequest,inviter,referral,creatorLogin};
}
async function fixture(t,settlementAuthorityFile,agency=false){
  const f=agency?await agencyFixture(t):await custodyV3FundingFixture(t,{pendingSettlement:true,settlementAuthorityFile});
  const {mint,connection,accounts,clock,authority,router,collected}=f;
  const opts={store:f.store,generation:f.generation},context=resolveCustodyNativeContext(opts);
  const payer=String(authority.publicKey),blockhash=String(new PublicKey(Buffer.alloc(32,42)));
  accounts.set(payer,{owner:SystemProgram.programId,executable:false,data:Buffer.alloc(0),lamports:10000000000});
  accounts.get(String(router.address)).lamports+=Number(f.proof.expectedLamports);
  const at=value=>({context:{slot:clock.slot+2},value});
  const statuses=connection.getSignatureStatuses;
  connection.getSignatureStatuses=async signatures=>at((await statuses(signatures)).value);
  connection.getAccountInfoAndContext=async(address,options)=>({context:{slot:Math.max(clock.slot,options?.minContextSlot||0)},value:accounts.get(String(address))||null});
  connection.getLatestBlockhashAndContext=async()=>at({blockhash,lastValidBlockHeight:200});
  connection.getFeeForMessage=async()=>at(5000);
  connection.getBlockHeight=async()=>100;
  connection.isBlockhashValid=async value=>at(value===blockhash);
  connection.getBalanceAndContext=async key=>at(accounts.get(String(key)).lamports);
  connection.getMinimumBalanceForRentExemption=async space=>({0:890880,106:1628640,144:1893120,152:1948800})[space];
  const producer=createCustodyPreparationProducer({custodyResident:f.custodyOwner}),journal=createCustodyReservationJournal(opts);
  t.after(async()=>{journal.stop();await journal.drain();producer.stop();await producer.drain();});
  const input={kind:'v3-settlement-sol',inputs:{mint,collectionSignature:collected.signature}};
  return{...f,opts,context,producer,journal,input,payer};
}

test('managed Devnet settlement retains one prepared authority message and revokes changed collection facts',async t=>{
  const f=await fixture(t),prepared=await f.producer.prepare(f.input),id={preparationId:prepared.preparationId};
  assert.equal(prepared.phase,'settlement');assert.deepEqual(prepared.walletSigners,[]);
  assert.deepEqual(await f.producer.inspectPreparation(f.input),prepared);
  const {quote,request}=await f.producer.resolveForReservation(id);
  const facts=requireCustodyNativeQuote(quote,{store:f.store});
  assert.deepEqual(JSON.parse(JSON.stringify(facts)),facts);
  assert.equal(facts.maximumAuthorityDebitLamports,String(5000+1893120+890880*7));
  const altered=structuredClone(request);altered.receivingWallets.reverse();
  assert.equal(await verifyCustodyNativeQuote({...f.opts,request:altered}),null);
  const {row}=await f.journal.reserve({request,quote});
  const req={source:{kind:'protected-v3-launch',mint:f.mint},operation:'custody-sign',family:'reward',phase:'settlement',
    intentId:request.intentId,intentHash:request.intentHash,messageHash:row.messageHash,reservationId:row.reservationId,
    quoteHash:custodyHash(row.quote),signerPublicKey:f.payer};
  const permit=await f.generation.requireSource(req),pins={...f.opts,rewardStore:f.rewardStore,permit,...req};
  await assertDevnetGenerationSourcePermit(pins);
  await assert.rejects(f.generation.requireSource({...req,signerPublicKey:f.policy.generation.deployment.keeper}));
  const reopened=await f.openWriter(),restart=createCustodyPreparationProducer({custodyResident:reopened.custodyOwner});
  t.after(async()=>{restart.stop();await restart.drain();});
  assert.deepEqual(await restart.prepare(f.input),prepared);
  await f.store.update(state=>{state.collections[f.collected.signature].collectedLamports++;});
  await assert.rejects(assertDevnetGenerationSourcePermit(pins));
  assert.equal((await restart.prepare(f.input)).status,'recovery-only');
  await assert.rejects(restart.resolveForReservation(id));
});

test('private settlement signs and archives once before uncertain transport and recovers the original after restart',async t=>{
  const directory='/tmp/settlement-test-key',mount='/run/settlement-test-key';
  await mkdir(directory);await mkdir(mount);
  const authority=Keypair.fromSeed(new Uint8Array(32).fill(12));
  await writeFile(directory+'/authority.json',JSON.stringify(Array.from(authority.secretKey)),{mode:0o400});
  execFileSync('mount',['--bind',directory,mount]);t.after(()=>execFileSync('umount',[mount]));
  execFileSync('mount',['-o','remount,bind,ro',mount]);
  const f=await fixture(t,mount+'/authority.json');
  const open=async custodyResident=>{
    const service=await createCustodyPreparedExecution({custodyResident});
    t.after(async()=>{service.stop();await service.drain();});return service;
  };
  const execution=await open(f.custodyOwner),prepared=await execution.prepare({schemaVersion:1,...f.input});
  const id={schemaVersion:1,preparationId:prepared.preparationId};
  const ref=await f.producer.reservationReference({preparationId:id.preparationId});
  const scope={genesisHash:ref.genesisHash,authority:ref.authority,reservationId:ref.reservationId};
  let sends=0,archived,observed;
  f.connection.sendRawTransaction=async(bytes,options)=>{
    sends++;observed={bytes:Buffer.from(bytes).toString('base64'),options};
    archived=await f.journal.readOriginal(scope);
    throw Error('Synthetic transport acknowledgement lost');
  };
  const result=await execution.execute(id);
  assert.equal(sends,1);assert.equal(archived.original.transactionBase64,observed.bytes);
  assert.equal(archived.transport.status,'reserved');assert.equal(archived.signerInvocations.length,1);
  assert.equal(archived.signerInvocations[0].policy.role,'authority');
  assert.deepEqual(observed.options,{skipPreflight:false,maxRetries:0,preflightCommitment:'finalized'});
  assert.equal(result.transportState,'uncertain');assert.equal(result.signature,archived.original.signature);
  const restarted=await open((await f.openWriter()).custodyOwner);
  assert.deepEqual(await restarted.execute(id),result);assert.deepEqual(await restarted.recover(id),result);
  assert.equal(sends,1);assert.equal((await f.journal.readOriginal(scope)).signerInvocations.length,1);
  // A separately admitted API release must locate the exact prior preparation
  // over the real private HTTP path without calling the legacy signer.
  const tokenFile='/tmp/settlement-resident-token';
  await writeFile(tokenFile,'s'.repeat(48),{mode:0o400});
  let resident;const calls=[];
  const server=createServer((req,res)=>{calls.push(req.url);void resident.handle(req,res);});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const release=await f.nextRelease({settlementEndpoint:'http://127.0.0.1:'+server.address().port+'/',
    residentEnv:{...f.residentEnv,FUNDED_SIGNER_TOKEN_FILE:tokenFile}});
  resident=await open(release.custodyOwner);
  const runtime=createAppCustodyRuntime({store:release.appStore,generation:release.appGeneration,walletReferralClient:null,referralAuth:null,
    body:req=>req.input,respond:(res,status,data)=>Object.assign(res,{status,data})});
  t.after(async()=>{runtime.stop();await runtime.drain();});
  const url=new URL('https://richpad.fun/api/keeper/settle-v3');
  assert.equal(runtime.publicPost(url.pathname),false);
  const dispatch=async(input,token='synthetic-settlement-keeper')=>{
    const res={setHeader(){}};
    assert.equal(await runtime.handle({method:'POST',input,headers:{authorization:'Bearer '+token}},res,url),true);
    return res;
  };
  url.pathname='/api/keeper/collect';
  assert.equal(runtime.publicPost(url.pathname),false);
  assert.equal((await dispatch({mint:f.mint},'wrong')).status,401);
  assert.equal((await dispatch({mint:f.mint,settledLamports:'0'})).status,400);
  assert.equal((await dispatch({mint:f.mint})).status,409);
  url.pathname='/api/keeper/settle-v3';
  assert.equal((await dispatch(f.input.inputs,'wrong')).status,401);
  assert.equal((await dispatch({...f.input.inputs,authority:f.payer})).status,400);
  assert.equal(calls.length,0);
  const pending=await dispatch(f.input.inputs);
  assert.equal(pending.status,503);assert.equal(pending.data.originalOnly,true);
  assert.deepEqual(calls,['/custody/inspect-preparation','/custody/execute']);
  assert.equal(sends,1);
});

for(const [agency,title] of [[false,'managed Devnet terminal verifies all seven SOL category deltas and canonical allocation before funding'],
  [true,'published Standard launch verifies eight native settlement vaults and retains its pinned two-agent obligation']])test(title,async t=>{
  const f=await fixture(t,undefined,agency),prepared=await f.producer.prepare(f.input);
  const {quote,request}=await f.producer.resolveForReservation({preparationId:prepared.preparationId});
  const facts=requireCustodyNativeQuote(quote,{store:f.store}),{source,before}=facts.nativeSource.v3Settlement;
  const built=buildCustodyV3Settlement(source.pins,request.adapter.input.blockhash);
  if(agency){
    assert.equal(before.categoryLamports.length,8);assert.equal(source.standardAgency.selectedAgents.length,2);
    const credit=String(deriveSolCreditV3(source.pins.programId,f.mint));
    f.accounts.set(credit,{owner:SystemProgram.programId,data:Buffer.alloc(0),lamports:1,executable:false});
    assert.equal(await verifyCustodyNativeQuote({...f.opts,request}),null);
    f.accounts.delete(credit);
    const policy=f.accounts.get(String(built.policy.address));
    for(const offset of [304,342,647]){
      policy.data[offset]^=1;assert.equal(await verifyCustodyNativeQuote({...f.opts,request}),null);policy.data[offset]^=1;
    }
  }
  const tx=Transaction.from(Buffer.from(request.transactionBase64,'base64'));tx.sign(f.authority);
  const original={signature:bs58.encode(tx.signature),transactionBase64:tx.serialize().toString('base64')};
  const reserved=await f.journal.reserve({request,quote});
  const archived=await reserved.archiveWriter.archive({transactionBase64:original.transactionBase64});
  const blockTime=agency?f.transactions.get(f.collected.signature).blockTime+1:Math.floor(Date.now()/1000)-60;
  const message=tx.compileMessage(),names=message.accountKeys.map(String);
  const pre=names.map(n=>f.accounts.get(n)?.lamports||0),post=[...pre];
  post[0]-=Number(facts.maximumAuthorityDebitLamports);
  post[names.indexOf(String(built.router.address))]-=Number(f.proof.expectedLamports);
  const claimRent=agency?1948800:1893120;
  post[names.indexOf(String(built.claim))]=claimRent;
  const policy=f.accounts.get(String(built.policy.address)),data=Buffer.from(policy.data);
  data.writeBigUInt64LE(f.proof.expectedLamports,agency?132:128);
  const receipt=Buffer.alloc(agency?152:144);createHash('sha256').update(agency?'account:MintAgencyClaimV3':'account:MintClaimRecordV3').digest().subarray(0,8).copy(receipt);
  f.proof.claimId.copy(receipt,8);new PublicKey(f.mint).toBuffer().copy(receipt,40);receipt.writeBigUInt64LE(f.proof.expectedLamports,72);
  before.categoryLamports.forEach((n,i)=>{
    post[names.indexOf(String(built.vaults[i]))]=Number(n)+890880;
    data.writeBigUInt64LE(BigInt(n),(agency?140:136)+i*8);receipt.writeBigUInt64LE(BigInt(n),80+i*8);
  });
  receipt.writeBigInt64LE(BigInt(blockTime),receipt.length-8);
  f.accounts.set(String(built.claim),{owner:new PublicKey(source.pins.programId),data:receipt,lamports:claimRent,executable:false});
  f.accounts.set(String(built.policy.address),{...policy,data});
  const native={slot:f.clock.slot+10,blockTime,transaction:{message,signatures:[original.signature]},
    meta:{err:null,fee:5000,preBalances:pre,postBalances:post,loadedAddresses:{writable:[],readonly:[]}}};
  f.transactions.set(original.signature,native);f.clock.slot+=100;
  const args={context:f.context,descriptor:{request,original,quote:facts}};
  assert.equal(await verifyCustodyV3SettlementTerminal({...args,context:{...f.context,connection:new Proxy(f.connection,{})}}),null);
  native.blockTime=null;assert.equal(await verifyCustodyV3SettlementTerminal(args),null);native.blockTime=blockTime;
  const proof=await verifyCustodyV3SettlementTerminal(args);
  assert.equal(proof?.outcome,'succeeded');assert.equal(proof.actualAuthorityDebitLamports,facts.maximumAuthorityDebitLamports);
  const plan=proof.nativeEvidence.allocationPlan;
  assert.equal(plan.sourceCollectionSignature,f.collected.signature);assert.equal(plan.settlementSignature,original.signature);
  assert.equal(plan.creatorDirected.walletLamports,'400000000');assert.equal(plan.creatorDirected.holderLamports,'400000000');
  assert.equal(plan.status,'allocated-not-funded');
  const verified=await verifyCustodyNativeTerminal({...f.opts,original:archived.original});
  assert(verified);assert.equal(requireCustodyNativeTerminal(verified,{store:f.store}).outcome,'succeeded');
  const publication={...f.opts,original:archived.original,proof:verified};
  await assert.rejects(publishCustodyV3Settlement(publication),'An uncommitted terminal cannot publish.');
  await f.journal.publishTerminal({original:archived.original,proof:verified});
  const row=await publishCustodyV3Settlement(publication);
  assert.deepEqual(row.allocationPlan,plan);
  assert.equal(row.referralQualifiedAtMs,blockTime*1000);
  assert.deepEqual(row.referralUpline,agency?[String(f.inviter.publicKey)]:[]);
  assert.equal(row.referralUplineStatus,agency?'frozen':'unregistered');
  assert.deepEqual(await publishCustodyV3Settlement(publication),row);
  if(agency){
    assert.deepEqual(plan.agency,{amountLamports:before.categoryLamports[7],status:'allocated-not-executed'});
    for(const [n,vault] of built.vaults.entries()){
      f.accounts.set(String(vault),{owner:SystemProgram.programId,executable:false,data:Buffer.alloc(0),lamports:post[names.indexOf(String(vault))]});
    }
    await standardFundingJourney(f,row,built);
  }else{
    const funding=await prepareCustodyV3FundingIntent({...f.opts,collectionSignature:f.collected.signature,kind:'community'});
    assert.equal(funding.descriptor.allocation.amount,plan.protocol.communityLamports);
  }
  await f.store.update(state=>{state.v3Settlements[f.collected.signature].referralUpline=[f.payer];});
  await assert.rejects(publishCustodyV3Settlement(publication));
  post[names.indexOf(String(built.vaults[0]))]--;post[names.indexOf(String(built.vaults.at(-1)))]++;
  assert.equal(await verifyCustodyV3SettlementTerminal(args),null);
  assert.equal(await verifyCustodyNativeQuote({...f.opts,request}),null);
});

async function standardFundingJourney(f,row,settled){
  const {mint,accounts,clock,connection}=f,programId=row.programId,authority=f.payer;
  const collectionSignature=f.collected.signature;
  const auto=deriveMintAutomationV3(programId,mint),min=connection.getMinimumBalanceForRentExemption;
  connection.getMinimumBalanceForRentExemption=async space=>({233:2512560,121:1264920})[space]||min(space);
  const input={mint,collectionSignature,category:'community'},autoKind='v3-mint-automation',fundKind='v3-reward-funding-sol';
  const prepare=(kind,inputs=input)=>f.producer.prepare({kind,inputs});
  const candidates=await f.keeperRequest('collection-candidates');
  assert.equal(candidates.status,200);assert.deepEqual(candidates.data.pendingV3Disbursements.map(e=>e.action).sort(),['community-funding','holder-reward-funding','operations-payout']);
  assert.equal(accounts.has(String(auto)),false);
  await assert.rejects(prepare(fundKind));
  const changed=async mutate=>f.store.update(state=>mutate(state.v3Settlements[collectionSignature]));
  await changed(entry=>{entry.referralUpline=[authority];});
  await assert.rejects(prepare(autoKind));
  await changed(entry=>{entry.referralUpline=[String(f.inviter.publicKey)];entry.categoryLamports[7]='1';});
  await assert.rejects(prepare(autoKind));
  await changed(entry=>{entry.categoryLamports[7]=row.categoryLamports[7];});
  let sends=0;
  const perform=async(kind,inputs)=>{
    const prepared=await prepare(kind,inputs),target={schemaVersion:1,preparationId:prepared.preparationId};
    const scope=await f.producer.reservationReference({preparationId:target.preparationId});
    const read=()=>f.journal.readOriginal({genesisHash:scope.genesisHash,authority,reservationId:scope.reservationId});
    const prior=sends;
    connection.sendRawTransaction=async bytes=>{
      sends++;
      assert.equal((await read()).original.transactionBase64,Buffer.from(bytes).toString('base64'));
      throw Error('Lost acknowledgement');
    };
    const pending=await f.service.execute(target);
    assert.equal(pending.transportState,'uncertain');
    assert.equal((await f.reopened.execute(target)).signature,pending.signature);
    assert.equal(sends,prior+1);
    const saved=await read(),tx=Transaction.from(Buffer.from(saved.original.transactionBase64,'base64'));
    const message=tx.compileMessage(),names=message.accountKeys.map(String),signature=saved.original.signature;
    const preBalances=names.map(name=>accounts.get(name)?.lamports||0);
    const rent=kind===autoKind?2512560:1264920;
    assert.equal(saved.quote.maximumAuthorityDebitLamports,String(5000+rent));
    assert.deepEqual(saved.requiredSigners,[authority]);
    accounts.get(authority).lamports-=5000+rent;
    const account={owner:new PublicKey(programId),executable:false,lamports:rent};
    if(kind===autoKind){
      const data=Buffer.alloc(233);
      Buffer.from('668959b59cb1e7ba','hex').copy(data);
      const operations=String(Keypair.fromSeed(new Uint8Array(32).fill(88)).publicKey);
      [mint,(await f.store.read()).launches[mint].creatorWallet,settled.policy.address,operations,f.inviter.publicKey].forEach((k,n)=>new PublicKey(k).toBuffer().copy(data,8+32*n));
      data[232]=PublicKey.findProgramAddressSync([Buffer.from('mint-automation-v3'),new PublicKey(mint).toBuffer()],account.owner)[1];
      accounts.set(String(auto),{...account,data});
    }else{
      const a=saved.quote.nativeSource.v3Funding.descriptor.allocation;
      const amount=inputs.category==='community'?row.allocationPlan.protocol.communityLamports:row.allocationPlan.creatorDirected.holderLamports;
      assert.equal(a.amount,amount);assert.equal(a.category,inputs.category==='community'?5:0);
      assert.equal(a.beneficiary,inputs.category==='community'?7:1);
      const receipt=Buffer.alloc(121);createHash('sha256').update('account:MintWithdrawalV3').digest().subarray(0,8).copy(receipt);
      Buffer.from(a.withdrawalId,'hex').copy(receipt,8);new PublicKey(mint).toBuffer().copy(receipt,40);receipt[72]=a.category;
      new PublicKey(a.recipient).toBuffer().copy(receipt,73);receipt.writeBigUInt64LE(BigInt(amount),105);receipt.writeBigInt64LE(BigInt(row.blockTime+1),113);
      accounts.set(saved.quote.quote.rentItems[0].address,{...account,data:receipt});
      const policy=accounts.get(String(settled.policy.address)).data;
      policy.writeBigUInt64LE(BigInt(amount),204+a.category*8);
      if(a.category===0)policy.writeBigUInt64LE(BigInt(amount),288);
      accounts.get(String(settled.vaults[a.category])).lamports-=Number(amount);
      accounts.get(a.recipient).lamports+=Number(amount);
    }
    const postBalances=names.map(name=>accounts.get(name)?.lamports||0);
    f.transactions.set(signature,{slot:clock.slot+10,blockTime:row.blockTime+1,transaction:{message,signatures:[signature]},
      meta:{err:null,fee:5000,preBalances,postBalances,loadedAddresses:{writable:[],readonly:[]},preTokenBalances:[],postTokenBalances:[]}});
    clock.slot+=100;
    const recipientOffset=104,automation=accounts.get(String(auto)).data;
    automation[recipientOffset]^=1;assert.notEqual((await f.reopened.recover(target)).terminalOutcome,'succeeded');automation[recipientOffset]^=1;
    if(kind===fundKind&&inputs.category==='community'){
      const offset=names.indexOf(String(settled.vaults[5]));
      assert.equal(postBalances[offset],890880);
      preBalances[offset]--;postBalances[offset]--;
      assert.notEqual((await f.reopened.recover(target)).terminalOutcome,'succeeded');
      preBalances[offset]++;postBalances[offset]++;
    }
    postBalances[0]--;assert.notEqual((await f.reopened.recover(target)).terminalOutcome,'succeeded');postBalances[0]++;
    assert.equal((await f.reopened.recover(target)).terminalOutcome,'succeeded');
    assert.equal((await f.service.execute(target)).signature,signature);assert.equal(sends,prior+1);
    const committed=await read();
    if(kind===fundKind){
      assert.equal(committed.fundingEvent.signature,signature);assert.equal(committed.fundingEvent.kind,inputs.category);
      assert.equal((await prepare(kind,inputs)).preparationId,target.preparationId);
    }
    return signature;
  };
  await perform(autoKind,input);
  const automation=accounts.get(String(auto)).data;
  automation[136]^=1;await assert.rejects(prepare(fundKind));automation[136]^=1;
  const communityVault=accounts.get(String(settled.vaults[5]));
  assert.equal(communityVault.lamports,Number(row.allocationPlan.protocol.communityLamports)+890880);
  communityVault.lamports--;await assert.rejects(prepare(fundKind));communityVault.lamports++;
  const community=await perform(fundKind,input);
  const holder=await perform(fundKind,{...input,category:'holder-reward'});
  assert.notEqual(community,holder);assert.equal(sends,3);
  const state=await f.store.read(),id='v3:'+collectionSignature;
  const communityRow=state.v3CommunityFunding[collectionSignature],holderRow=state.v3HolderRewardFunding[collectionSignature];
  assert.equal(communityRow.signature,community);assert.equal(communityRow.status,'finalized');
  assert.equal(holderRow.signature,holder);assert.equal(holderRow.status,'finalized');
  assert.equal(holderRow.amount,row.allocationPlan.creatorDirected.holderLamports);
  assert.equal(communityRow.amount,row.allocationPlan.protocol.communityLamports);
  const ledger=await f.rewardStore.read(),pool=ledger.rewardPools[id];
  assert.equal(pool.fundingSignature,holder);assert.equal(pool.amount,holderRow.amount);assert.equal(pool.status,'available');
  assert.equal(pool.eventId,holderRow.custodyEventId);assert.equal(ledger.programs[mint].asset,'SOL');
  assert.equal(Object.keys(ledger.schedules||{}).length,0);
  assert.equal(Object.keys(ledger.rewardPools).length,1);
  await f.store.update(state=>{delete state.v3CommunityFunding[collectionSignature];});
  assert.deepEqual((await f.keeperRequest('collection-candidates')).data.pendingV3Disbursements.map(e=>e.action).sort(),['community-funding','operations-payout']);
  await f.rewardStore.transaction(state=>{state.rewardPools[id].balanceDeltaVerified=false;});
  assert.deepEqual((await f.keeperRequest('collection-candidates')).data.pendingV3Disbursements.map(e=>e.action).sort(),['community-funding','holder-reward-funding','operations-payout']);
  await f.rewardStore.transaction(state=>{delete state.rewardPools[id];});
  assert.deepEqual((await f.keeperRequest('collection-candidates')).data.pendingV3Disbursements.map(e=>e.action).sort(),['community-funding','holder-reward-funding','operations-payout']);
  const url=new URL('https://richpad.fun/api/keeper/disburse-v3');
  assert.equal(f.runtime.publicPost(url.pathname),false);
  const dispatch=async(input,token='synthetic-collection-keeper')=>{
    const res={setHeader(){}};
    assert.equal(await f.runtime.handle({method:'POST',headers:{authorization:'Bearer '+token},input},res,url),true);
    return res;
  };
  const body={mint,collectionSignature,action:'community-funding'};
  assert.equal((await dispatch(body,'wrong')).status,401);
  assert.equal((await dispatch({...body,amount:'1'})).status,400);
  assert.equal((await dispatch({...body,action:'referral-payout'})).status,409);
  for(const [action,signature] of [['community-funding',community],['holder-reward-funding',holder]]){
    const res=await dispatch({...body,action});
    assert.equal(res.status,200);assert.equal(res.data.signature,signature);assert.equal(res.data.status,'finalized');
    assert.equal(sends,3);
  }
  assert.deepEqual((await f.store.read()).v3CommunityFunding[collectionSignature],communityRow);
  assert.deepEqual((await f.rewardStore.read()).rewardPools[id],pool);
  await f.rewardStore.transaction(state=>{Object.assign(state.rewardPools[id],{status:'assigned',scheduleId:'existing-period'});});
  assert.equal((await dispatch({...body,action:'holder-reward-funding'})).status,200);
  assert.equal((await f.rewardStore.read()).rewardPools[id].status,'assigned');
  await f.store.update(state=>{state.v3CommunityFunding[collectionSignature].amount='1';});
  assert.equal((await dispatch(body)).status,503);
  assert.equal((await f.store.read()).v3CommunityFunding[collectionSignature].amount,'1');
  assert.equal(sends,3);
  assert.equal(accounts.get(String(settled.vaults[7])).lamports,Number(row.allocationPlan.agency.amountLamports)+890880);
  await standardDirectJourney(f,row,settled,dispatch);
}

async function standardDirectJourney(f,row,settled,dispatch){
 const {mint,accounts,clock,connection}=f,programId=row.programId,authority=f.payer;
 const collectionSignature=f.collected.signature,kind='v3-direct-disbursement-sol';
 const rent=connection.getMinimumBalanceForRentExemption;
 connection.getMinimumBalanceForRentExemption=async space=>space===124?1280000:rent(space);
 connection.getFeeForMessage=async message=>({context:{slot:clock.slot+2},value:5000*message.header.numRequiredSignatures});
 const system=lamports=>({owner:SystemProgram.programId,executable:false,data:Buffer.alloc(0),lamports});
 const operations=String(Keypair.fromSeed(new Uint8Array(32).fill(88)).publicKey),creator=Keypair.fromSeed(new Uint8Array(32).fill(31));
 assert.equal((await f.store.read()).launches[mint].creatorWallet,String(creator.publicKey));
 accounts.set(operations,system(890880));accounts.set(String(creator.publicKey),system(10000000));
 const claim=category=>({kind,inputs:{mint,collectionSignature,category}});
 accounts.set(String(f.inviter.publicKey),system(10000000));
 await assert.rejects(f.producer.prepare(claim('referral-2')));
 for(const [category,payee,ledger,signer,owner] of [['operations',operations,'v3OperationsPayout'],
  ['creator-wallet',String(creator.publicKey),'v3CreatorWalletPayout',creator,f.creatorLogin],
  ['referral-1',String(f.inviter.publicKey),'v3ReferralPayouts',f.inviter,f.referral]]){
  const level=category==='referral-1'?1:null,wallet=Boolean(signer),id=level?collectionSignature+':1':collectionSignature;
  const path=level?'referral-payout/'+collectionSignature+'/1':'creator-wallet-payout/'+collectionSignature;
  let review;
  if(wallet){
   assert.equal((await f.claimRequest(path,{})).status,401);
   assert.equal((await f.claimRequest(path,{},level?f.creatorLogin.token:f.referral.token)).status,403);
   assert.equal((await f.claimRequest(path,{recipient:payee},owner.token)).status,400);
   review=await f.claimRequest(level?'referral-claim-batch/1':'creator-wallet-claim-batch',{},owner.token);
   assert.equal(review.status,202);assert.equal(review.data.status,'awaiting-wallet-signature');
   if(!level){
    // Dismiss the first prompt. A transient RPC failure or reaching the last
    // valid height cannot authorize a replacement. Only finalized expiry can.
    const declined=await f.producer.inspectPreparation(claim(category));
    const old={preparationId:declined.preparationId},before=await f.producer.reservationReference(old);
    const next=String(new PublicKey(Buffer.alloc(32,47)));
    let height=declined.lastValidBlockHeight;
    connection.getBlockHeight=async()=>height;
    connection.isBlockhashValid=async hash=>({context:{slot:clock.slot+2},value:hash===next});
    connection.getLatestBlockhashAndContext=async()=>({context:{slot:clock.slot+2},value:{blockhash:next,lastValidBlockHeight:height+120}});
    assert.equal((await f.producer.prepare(claim(category))).preparationId,old.preparationId);
    height++;
    review=await f.claimRequest(path,{},owner.token);
    assert.equal(review.status,202);assert.equal(review.data.status,'awaiting-wallet-signature');
    assert.notEqual(review.data.custodyPreparationId,old.preparationId);
    assert.notEqual(review.data.custodyMessageHash,declined.messageHash);
    assert.equal((await f.producer.inspectPreparation(claim(category))).preparationId,review.data.custodyPreparationId);
    assert.deepEqual(await f.producer.reservationReference(old),before);
    const late=Transaction.from(Buffer.from(declined.unsignedTransactionBase64,'base64'));late.partialSign(signer);
    await assert.rejects(f.producer.submitWallet({...old,walletTransactionBase64:late.serialize({requireAllSignatures:false}).toString('base64')}));
    await assert.rejects(f.producer.resolveForReservation(old));
   }
  }
  const prepared=await f.producer.prepare(claim(category)),target={schemaVersion:1,preparationId:prepared.preparationId};
  const scope=await f.producer.reservationReference({preparationId:target.preparationId});
  const read=()=>f.journal.readOriginal({genesisHash:scope.genesisHash,authority,reservationId:scope.reservationId});
  let calls=0;
  connection.sendRawTransaction=async bytes=>{
   calls++;
   assert.equal((await read()).original.transactionBase64,Buffer.from(bytes).toString('base64'));
   throw Error('lost direct acknowledgment');
  };
  if(wallet){
   assert.equal(review.data.transaction,prepared.unsignedTransactionBase64);
   assert.deepEqual(prepared.walletSigners,[payee]);
   await assert.rejects(f.service.execute(target));assert.equal(await read(),null);
   const tx=Transaction.from(Buffer.from(prepared.unsignedTransactionBase64,'base64'));
   const signed=()=>tx.serialize({requireAllSignatures:false}).toString('base64');
   await assert.rejects(f.service.submitWallet({...target,walletTransactionBase64:signed()}));
   const prior=tx.recentBlockhash;
   tx.recentBlockhash=String(Keypair.generate().publicKey);tx.partialSign(signer);
   await assert.rejects(f.service.submitWallet({...target,walletTransactionBase64:signed()}));
   tx.recentBlockhash=prior;tx.partialSign(signer);
   if(!level){
    await f.service.submitWallet({...target,walletTransactionBase64:signed()});
    const height=connection.getBlockHeight,valid=connection.isBlockhashValid;
    connection.getBlockHeight=async()=>prepared.lastValidBlockHeight+1;
    connection.isBlockhashValid=async()=>({context:{slot:clock.slot+2},value:false});
    const frozen=await f.producer.prepare(claim(category));
    assert.equal(frozen.preparationId,prepared.preparationId);assert.equal(frozen.originalOnly,true);
    connection.getBlockHeight=height;connection.isBlockhashValid=valid;
   }
   const submitted=await f.claimRequest(path,{walletSignedTransaction:signed()},owner.token);
   assert.equal(submitted.status,202);assert.equal(submitted.data.status,'verification-pending');
   await f.service.drain();
   assert.equal(calls,1);
  }
  const pending=await f.service.execute(target);
  assert.equal(pending.transportState,'uncertain');
  assert.equal((await f.reopened.execute(target)).signature,pending.signature);assert.equal(calls,1);
  const saved=await read(),a=saved.quote.nativeSource.v3Direct.descriptor.allocation,original=saved.original;
  const tx=Transaction.from(Buffer.from(original.transactionBase64,'base64')),message=tx.compileMessage(),names=message.accountKeys.map(String);
  assert.equal(a.amount,level?row.allocationPlan.protocol.referralLamports[0]:wallet?row.allocationPlan.creatorDirected.walletLamports:row.allocationPlan.protocol.operationsLamports);
  assert.equal(a.recipient,payee);assert.equal(a.category,level?2:wallet?0:1);assert.equal(a.beneficiary,level?4:wallet?0:3);
  assert.deepEqual(saved.requiredSigners,wallet?[payee,authority]:[authority]);
  const balances=()=>names.map(name=>accounts.get(name)?.lamports||0),preBalances=balances(),fee=wallet?10000:5000;
  accounts.get(names[0]).lamports-=fee;
  const blockTime=row.blockTime+2;
  for(const item of saved.quote.quote.rentItems){
   const approval=item.space===124,data=Buffer.alloc(item.space);
   createHash('sha256').update('account:'+(approval?'MintWithdrawalApprovalV3':'MintWithdrawalV3')).digest().subarray(0,8).copy(data);
   Buffer.from(a.withdrawalId,'hex').copy(data,8);new PublicKey(mint).toBuffer().copy(data,40);data[72]=a.category;
   if(approval){
    data[73]=a.beneficiary;data[114]=1;
    data[115]=PublicKey.findProgramAddressSync([Buffer.from('mint-approval-v3'),new PublicKey(mint).toBuffer(),Buffer.from(a.withdrawalId,'hex')],new PublicKey(programId))[1];
   }
   new PublicKey(payee).toBuffer().copy(data,approval?74:73);data.writeBigUInt64LE(BigInt(a.amount),approval?106:105);
   data.writeBigInt64LE(BigInt(blockTime),item.space-8);
   accounts.set(item.address,{owner:new PublicKey(programId),executable:false,lamports:Number(item.lamports),data});
   accounts.get(authority).lamports-=Number(item.lamports);
  }
  const policy=accounts.get(String(settled.policy.address)).data,index=204+a.category*8;
  policy.writeBigUInt64LE(policy.readBigUInt64LE(index)+BigInt(a.amount),index);
  if(!a.category)policy.writeBigUInt64LE(BigInt(a.amount),280);
  accounts.get(String(settled.vaults[a.category])).lamports-=Number(a.amount);
  accounts.get(a.recipient).lamports+=Number(a.amount);
  const postBalances=balances(),signature=original.signature;
  f.transactions.set(signature,{slot:clock.slot+10,blockTime,transaction:{message,signatures:tx.signatures.map(s=>bs58.encode(s.signature))},
   meta:{err:null,fee,preBalances,postBalances,loadedAddresses:{writable:[],readonly:[]},preTokenBalances:[],postTokenBalances:[]}});
  clock.slot+=100;
  postBalances[names.indexOf(payee)]--;assert.notEqual((await f.reopened.recover(target)).terminalOutcome,'succeeded');postBalances[names.indexOf(payee)]++;
  if(a.category){
   const approval=accounts.get(saved.quote.quote.rentItems[1].address).data;
   approval[114]=0;assert.notEqual((await f.reopened.recover(target)).terminalOutcome,'succeeded');approval[114]=1;
  }
  assert.equal((await f.reopened.recover(target)).terminalOutcome,'succeeded');
  const receipt=(await f.store.read())[ledger][id];
  assert.equal(receipt.signature,signature);assert.equal(receipt.feePayer,names[0]);assert.equal(receipt.recipient,payee);
  assert.equal(receipt.amount,a.amount);assert.equal(receipt.feeLamports,fee);
  await f.store.update(state=>{delete state[ledger][id];});
  if(wallet){
   const replay=await f.claimRequest(path,{},owner.token);
   assert.equal(replay.status,200);assert.equal(replay.data.signature,signature);assert.equal(replay.data.recipient,payee);
   if(level)assert.equal(replay.data.level,level);
  }
  else assert.equal((await dispatch({mint,collectionSignature,action:'operations-payout'})).data.signature,signature);
  assert.deepEqual((await f.store.read())[ledger][id],receipt);assert.equal(calls,1);
 }
 const readHistory=createPaymentHistoryReader({rewardsStore:f.rewardStore,store:f.appStore,connectionFactory:()=>connection,
  cluster:'devnet',officialGenesis:async()=>f.policy.generation.genesisHash});
 const history=await readHistory();
 assert.equal(history.status,'onchain-indexed');
 assert.deepEqual(history.verifiedPayouts.map(p=>p.source).sort(),['v3-creator-wallet','v3-operations','v3-referral']);
 for(const payment of history.verifiedPayouts){
  assert.equal(payment.actualReceivedLamports,Number(payment.amountLamports)-(payment.source==='v3-operations'?0:10000));
 }
}
