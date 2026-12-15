// Actual app, private identity, paired resident and isolated PostgreSQL. All
// authorities, wallet signatures and bank receipts are synthetic QA fixtures.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Transaction,Keypair} from '@solana/web3.js';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {custodyPairedWalletFixture} from '../helpers/custody-paired-wallet-fixture.mjs';
import {mountLaunchFixtureAuthority} from '../helpers/custody-source-physical-fixture.mjs';
import {createCustodyResidentService} from '../../server/custody-resident-service.mjs';
import {createAppWalletReferralAuth} from '../../server/app-wallet-referral-auth.mjs';
import {createAppCustodyRuntime} from '../../server/app-custody-runtime.mjs';
import {createPairedTokenClaimRoutes} from '../../server/routes/paired-token-claims.mjs';
import {readJsonBody} from '../../server/request-body.mjs';
import {cookieValue} from '../../server/x-auth.mjs';
import {WALLET_IDENTITY_ORIGIN as origin} from '../../server/wallet-referral-http-data.mjs';

const listen=async server=>{
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 return 'http://127.0.0.1:'+server.address().port+'/';
};
async function login(auth,account){
 const wallet=String(account.publicKey),challenge=await auth.prepareCombined('siws',origin,'devnet',{referralCode:null,referralSource:null}),i=challenge.input;
 const message=[i.domain+' wants you to sign in with your Solana account:',wallet,'',i.statement,'',
  'URI: '+i.uri,'Version: '+i.version,'Chain ID: '+i.chainId,'Nonce: '+i.nonce,'Issued At: '+i.issuedAt,'Expiration Time: '+i.expirationTime].join('\n');
 const signedMessage=Buffer.from(message);
 const result=await auth.verifyCombined({challengeId:challenge.challengeId,kind:'siws',wallet,signatureType:'ed25519',
  signedMessage:signedMessage.toString('base64'),signature:bs58.encode(nacl.sign.detached(signedMessage,account.secretKey))},origin,'devnet');
 assert(result.token);return result.token;
}
async function exercise(t,kind){
 const directory=await mkdtemp(join(tmpdir(),'paired-public-')),tokenFile=join(directory,'custody-token'),identityFile=join(directory,'identity-token');
 await writeFile(tokenFile,'c'.repeat(48),{mode:0o400});await writeFile(identityFile,'i'.repeat(48),{mode:0o400});
 const {keyFile}=await mountLaunchFixtureAuthority(t),calls=[];
 let owner,app,identity,route,publicServer;
 const privateServer=createServer((req,res)=>{if(req.url.startsWith('/custody/'))calls.push(req.url);void owner.handle(req,res);});
 const endpoint=await listen(privateServer);
 const stopApp=async()=>{app?.stop();identity?.stop();await Promise.all([app?.drain(),identity?.drain()]);};
 t.after(async()=>{
  if(publicServer?.listening)await new Promise(resolve=>publicServer.close(resolve));
  await stopApp();owner?.stop();await owner?.drain();
  await new Promise(resolve=>privateServer.close(resolve));await rm(directory,{recursive:true,force:true});
 });
 const f=await custodyPairedWalletFixture(t,{freshKind:kind,keyFile,tokenFile,
  walletIdentityReferences:{FUNDED_WALLET_IDENTITY_URL:endpoint,FUNDED_WALLET_IDENTITY_TOKEN_FILE:identityFile},
  selectedAppReferences:{FUNDED_DEVNET_GENERATION_CUSTODY_API:'true',FUNDED_SIGNER_URL:endpoint,FUNDED_SIGNER_TOKEN_FILE:tokenFile}});
 const {paired,appStore:store,appGeneration:generation,appEnv:env}=f,{intent:i}=paired;
 owner=await createCustodyResidentService({custodyResident:f.custodyOwner});
 const body=req=>readJsonBody(req,{maxBytes:4096,timeoutMs:2000});
 const respond=(res,status,data)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(data));};
 function start(){
  const {walletReferralClient,referralAuth}=createAppWalletReferralAuth({store,generation,policy:f.policy,env});
  identity=walletReferralClient;
  app=createAppCustodyRuntime({store,generation,walletReferralClient,referralAuth,body,respond});
  route=createPairedTokenClaimRoutes({store,body,respond,solanaCluster:'devnet',pairedRecovery:app.pairedRecovery,pairedApp:app.pairedApp,
   referralSession:req=>referralAuth.session(cookieValue(req,'funded_referral_session')),
   env:{...env,CORS_ORIGIN:origin,FUNDED_V3_FEE_ROUTER_PROGRAM_ID:i.programId}});
  return referralAuth;
 }
 const auth=start(),foreign=await login(auth,Keypair.fromSeed(new Uint8Array(32).fill(72)));
 let cookie=await login(auth,paired.keys.wallet);
 publicServer=createServer((req,res)=>{void route(req,res,new URL(req.url,origin)).then(handled=>{
  if(!handled){res.writeHead(404);res.end();}
 }).catch(()=>{res.writeHead(500);res.end('{}');});});
 const endpointApp=await listen(publicServer),publicUrl=endpointApp+'api/tokens/'+i.mint+'/paired-claim/'+kind;
 // Preserve the synthetic bank's data. This RPC shape is also used by the
 // read-only on-chain token budget helper outside the native custody path.
 const contextual=f.connection.getMultipleAccountsInfoAndContext;
 f.connection.getMultipleAccountsInfo=async addresses=>(await contextual(addresses)).value;
 let batches=0;
 f.connection.getMultipleAccountsInfoAndContext=async(addresses,config)=>{
  if(addresses.some(a=>String(a)===i.automationAddress)){
   assert.equal(config.commitment,'finalized');assert.equal(addresses.length,1);batches++;
  }
  return contextual(addresses,config);
 };
 const listing=async extra=>{
  const response=await fetch(endpointApp+'api/paired-claims?wallet='+i.wallet+extra,{headers:{origin,cookie:'funded_referral_session='+cookie}});
  assert.equal(response.status,200);return response.json();
 };
 const first=await listing('');
 assert.equal(first.pairedFundingMode,'paired-private-v1');assert.equal(first.kinds[kind],true);
 assert.equal(first.discovery.incomplete,false);assert.equal(first.discovery.nextCursor,null);assert.equal(batches,1);
 assert.deepEqual(first.pairedDeployment,{authority:i.authority,programId:i.programId});
 const visible=first.claims.find(row=>row.kind===kind&&row.mint===i.mint);
 assert.equal(visible?.claimableUnits,i.amountUnits);assert.equal(visible.quoteMint,i.quoteMint);
 assert.equal(visible.tokenProgram,i.tokenProgram);
 assert.equal(visible.level??null,i.level);assert.equal(visible.decimals,i.decimals);
 const receipts=await listing('&receiptAfter='+'a'.repeat(64));
 assert.deepEqual(receipts.pairedDeployment,first.pairedDeployment);
 assert.equal(receipts.receiptScope,first.receiptScope);assert.deepEqual(receipts.receiptItems,[]);
 assert.equal(receipts.discovery,undefined);assert.equal(receipts.claims,undefined);assert.equal(batches,1);
 assert.deepEqual(calls,['/custody/list-paired-receipts','/custody/list-paired-receipts']);calls.length=0;
 f.connection.getMultipleAccountsInfoAndContext=contextual;
 async function call(input,status=200,session=cookie){
  const response=await fetch(publicUrl,{method:'POST',headers:{origin,'content-type':'application/json',cookie:'funded_referral_session='+session},body:JSON.stringify(input)});
  const data=await response.json();assert.equal(response.status,status);
  if(status!==200)return data;
  assert.equal(response.headers.get('cache-control'),'no-store');
  assert.deepEqual(data.pairedDeployment,first.pairedDeployment);assert.equal(data.receiptScope,first.receiptScope);
  assert.equal(data.mode,'paired-private-v1');assert.equal(data.wallet,i.wallet);assert.equal(data.kind,kind);
  assert.equal(data.mint,i.mint);assert.equal(data.generationId,i.generationId);assert.equal(data.financialAdmission,false);
  assert.equal(data.results.length,1);return data.results[0];
 }
 const rows=async()=>(await f.control.query('SELECT payload FROM funded_private.custody_reservations')).rows.map(v=>v.payload);
 const prepare={schemaVersion:1,action:'prepare'};
 await call({...prepare,amountUnits:'1'},400);await call({...prepare,recoveryOnly:true},400);
 assert.deepEqual(calls,[]);
 const p=await call(prepare);assert.equal(p.status,'awaiting-wallet-signature');assert.equal(p.intendedAmountUnits,i.amountUnits);
 assert.deepEqual(calls,['/custody/paired/inspect','/custody/paired/prepare']);
 const ref={schemaVersion:1,generationId:i.generationId,preparationId:p.preparationId,intentId:p.intentId,messageHash:p.messageHash};
 const recover={...ref,action:'recover'},execute={...ref,action:'execute'};
 await call(recover,503,foreign);await call({...execute,messageHash:'a'.repeat(64)},503);await call(execute,503);
 assert(!calls.includes('/custody/paired/execute'));assert.equal((await rows()).length,0);
 const tx=Transaction.from(Buffer.from(p.unsignedTransactionBase64,'base64'));
 assert.deepEqual(tx.signatures.map(s=>String(s.publicKey)),[i.wallet,i.authority]);tx.partialSign(paired.keys.wallet);
 const walletTransactionBase64=tx.serialize({requireAllSignatures:false}).toString('base64');
 const approve={...ref,action:'submit-wallet',walletTransactionBase64};
 await call(approve,503,foreign);assert(!calls.includes('/custody/paired/submit-wallet'));
 assert.equal((await call(approve)).status,'wallet-archived');assert.equal((await rows()).length,0);
 await stopApp();const restarted=start();const prior=calls.length;
 const restored=await call(prepare);assert.equal(restored.status,'wallet-archived');assert.equal(restored.preparationId,p.preparationId);
 assert.equal(restored.unsignedTransactionBase64,undefined);assert.deepEqual(calls.slice(prior),['/custody/paired/inspect']);
 if(kind==='creator'){
  // The first two opens authenticate inspection at the app and resident.
  // Advance the synthetic clock during the subsequent app-side token read.
  // No paired execute may leave the app with the now-expired wallet login.
  let opens=0,expired=false;const open=fs.openSync,now=Date.now;
  const clock=t.mock.method(Date,'now',()=>now()+(expired?3600001:0));
  const files=t.mock.method(fs,'openSync',function(...args){
   if(args[0]===tokenFile&&++opens===3)expired=true;
   return open.apply(this,args);
  });
  syncBuiltinESMExports();
  try{await call(execute,503);}finally{files.mock.restore();syncBuiltinESMExports();clock.mock.restore();}
  assert(expired);assert(!calls.includes('/custody/paired/execute'));assert.equal((await rows()).length,0);
  cookie=await login(restarted,paired.keys.wallet);
 }
 let sends=0;
 f.connection.sendRawTransaction=async(raw,options)=>{
  assert.equal(++sends,1);assert.equal(options.maxRetries,0);
  const [saved]=await rows();assert.equal(saved.request.transactionBase64,walletTransactionBase64);
  assert.equal(saved.original.transactionBase64,Buffer.from(raw).toString('base64'));
  assert.equal(saved.original.transactionBase64,paired.original.transactionBase64);assert.equal(saved.signerInvocations.length,1);
  const native=paired.native;native.slot=f.clock.slot+10;f.transactions.set(paired.original.signature,native);f.clock.slot=native.slot+50;
  for(const [address,value]of paired.accounts)if(value)f.accounts.set(address,value);
  throw Error('Synthetic bank accepted the exact original, then lost the response.');
 };
 assert.equal((await call(execute)).status,'verification-pending');assert.equal(sends,1);
 await stopApp();start();
 const terminal=await call(recover);assert.equal(terminal.status,'paid');assert.equal(terminal.amountUnits,i.amountUnits);
 assert.equal(terminal.signature,paired.original.signature);assert.equal(terminal.wallet,i.wallet);assert.equal(terminal.quoteMint,i.quoteMint);
 assert.deepEqual(await call(execute),terminal);assert.equal(calls.filter(path=>path==='/custody/paired/execute').length,1);
 const original=await rows();assert.equal(original.length,1);assert.equal(original[0].signerInvocations.length,1);assert.equal(sends,1);
}
test('selected paired creator SIWS claim reaches private wallet-first custody and recovers the same original after app restart',t=>exercise(t,'creator'));
test('selected paired referral SIWS claim reaches private wallet-first custody and recovers the same original after app restart',t=>exercise(t,'referral'));
