// Fixed Devnet quote and finalized receipt protocol. No arbitrary transaction,
// recipient or referral chain can enter through the public request.
import assert from 'node:assert/strict';
import {timingSafeEqual} from 'node:crypto';
import {lstatSync,realpathSync} from 'node:fs';
import {PublicKey,Transaction} from '@solana/web3.js';
import {NATIVE_MINT} from '@solana/spl-token';
import {tradeReferralClaimInstructions} from './app-trade-referral-claims.mjs';
import {prepareWalletPaidClaim} from './wallet-paid-claim.mjs';
import bs58 from 'bs58';
import {custodyHash} from './custody-native-costs.mjs';
import {privateTradeClaim} from './custody-trade-claim.mjs';
import {createTradeReferralPolicy,allocateTradeReferralFee} from '../app-trade-referrals.js';
import {serviceFeeSnapshot} from './service-fees.mjs';
import {devnetGenerationDigest,validateDevnetGenerationCustodyAPISelection} from './devnet-generation-policy.mjs';
import {requireDevnetGenerationAdmission} from './devnet-generation-admission.mjs';
import {requireDevnetGenerationCustodyResident} from './devnet-generation-custody.mjs';
import {bindCustodyResidentRole,requireCustodyResidentRole} from './custody-resident-role.mjs';
import {requirePostgresStoreIsolation} from './postgres-store.mjs';
import {readCustodyResidentToken} from './custody-resident-token.mjs';
import {readJsonBody} from './request-body.mjs';
import {createAppTradeReferralService} from './app-trade-referral-service.mjs';
import {identityData as exact} from './wallet-referral-http-data.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';

const prefix='/custody/trade-referrals/',actions=['config','quote','record','claims','claim'];
const id=value=>typeof value==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value);
const key=value=>typeof value==='string'&&String(new PublicKey(value))===value&&value!==String(PublicKey.default);
const quoteFields=['trader','mint','side','quoteMint','quoteDecimals','quoteAmountRaw','feeRaw'];
export function tradeReferralInput(action,value){
 if(action==='config'||action==='claims')return exact(value,[]);
 if(action==='claim'){
  const input=exact(value,['quoteId','level','walletSignedTransaction','resumeSignature'],['quoteId','level']);
  assert(id(input.quoteId)&&[1,2,3].includes(input.level));
  if(Object.hasOwn(input,'resumeSignature'))assert(!Object.hasOwn(input,'walletSignedTransaction')&&typeof input.resumeSignature==='string'
   &&input.resumeSignature.length<=88&&bs58.decode(input.resumeSignature).length===64);
  if(Object.hasOwn(input,'walletSignedTransaction'))assert(typeof input.walletSignedTransaction==='string'&&input.walletSignedTransaction.length>0&&input.walletSignedTransaction.length<=1644);
  return input;
 }
 if(action==='record'){
  const input=exact(value,['quoteId','signature']);
  assert(id(input.quoteId)&&typeof input.signature==='string'&&input.signature.length<=88&&bs58.decode(input.signature).length===64);
  return input;
 }
 assert.equal(action,'quote');
 const input=exact(value,[...quoteFields,'poolAddress'],quoteFields);
 assert(['buy','sell'].includes(input.side)&&key(input.trader)&&key(input.mint)&&key(input.quoteMint)
  &&(!Object.hasOwn(input,'poolAddress')||key(input.poolAddress))&&Number.isSafeInteger(input.quoteDecimals)&&input.quoteDecimals>=0&&input.quoteDecimals<=12);
 for(const amount of [input.quoteAmountRaw,input.feeRaw])assert(typeof amount==='string'&&/^[1-9]\d{0,19}$/.test(amount)&&BigInt(amount)<=18446744073709551615n);
 return input;
}
function verifyPolicy(policy,pin){
 assert.equal(devnetGenerationDigest({policy,policyRevision:pin.policyRevision,tradeBps:pin.tradeBps}),pin.policyHash);
 return {enabled:true,ready:true,claimsEnabled:true,cluster:'devnet',policy,policyRevision:pin.policyRevision,referralVault:pin.referralVault,treasury:pin.treasury};
}
function validateQuote(quote,input,pin){
 assert(id(quote.id)&&quote.cluster==='devnet'&&quote.policyRevision===pin.policyRevision&&quote.tradeBps===pin.tradeBps
  &&quote.treasury===pin.treasury&&quote.referralVault===pin.referralVault&&quote.poolAddress===input.poolAddress);
 for(const field of quoteFields)assert.equal(quote[field],input[field]);
 verifyPolicy(quote.policy,pin);
 assert.equal(String((BigInt(input.quoteAmountRaw)*BigInt(pin.tradeBps)+9999n)/10000n),input.feeRaw);
 const allocation=allocateTradeReferralFee({trader:input.trader,feeRaw:input.feeRaw,policy:quote.policy,upline:quote.upline});
 for(const [name,value]of Object.entries(allocation))assert.deepEqual(quote[name],value);
 assert(Date.parse(quote.expiresAt)===Date.parse(quote.createdAt)+300000&&Date.parse(quote.expiresAt)>Date.now());
 return {id:quote.id,cluster:'devnet',...input,tradeBps:pin.tradeBps,treasury:pin.treasury,referralVault:pin.referralVault,...allocation,
  upline:quote.upline,policy:quote.policy,policyRevision:pin.policyRevision,createdAt:quote.createdAt,expiresAt:quote.expiresAt};
}
export function selectedTradeReferralPolicy(owner){
 const {policy,context:{env}}=owner,pin=policy.generation.appTradeFees;
 assert(env.FUNDED_APP_TRADE_REFERRALS_ENABLED==='true'&&env.FUNDED_TRADE_FEE_OWNER===pin.treasury
  &&env.FUNDED_WALLET_IDENTITY_URL&&env.FUNDED_WALLET_IDENTITY_TOKEN_FILE,'Selected trade referrals are not active.');
 return pin;
}
export async function assertPrivateTradeReferralRole(custodyResident,pin){
 const binding=await bindCustodyResidentRole({resident:custodyResident,signerPublicKey:pin.referralVault});
 const role=requireCustodyResidentRole(binding,{resident:custodyResident,role:'referral',publicKey:pin.referralVault});
 const file=lstatSync(role.keyFile);
 assert(file.isFile()&&file.uid===0&&(file.mode&0o077)===0&&file.size>=64&&file.size<=4096&&realpathSync(role.keyFile)===role.keyFile);
}
async function produce(custodyResident,action,envelope){
 const actual=requireDevnetGenerationCustodyResident(custodyResident),{generation,store}=actual;
 const owner=requireDevnetGenerationAdmission(generation),pin=selectedTradeReferralPolicy(owner);
 const {generationAdmission,trader,input:body}=exact(envelope,['generationAdmission','trader','input']);
 assert.deepEqual(generationAdmission,generation.publicDescriptor());
 const input=tradeReferralInput(action,body);
 assert(action==='config'?trader===null:key(trader));
 await custodyResident.assertCurrent();
 if(action==='claims'||action==='claim')return privateTradeClaim({custodyResident,wallet:trader,action,input});
 if(action==='record'){
  const quote=(await store.read()).appTradeReferralQuotes?.[input.quoteId];
  if(!quote||quote.trader!==trader)throw Object.assign(Error('Trading wallet differs.'),{status:403});
  const service=createAppTradeReferralService({store,generation,cluster:'devnet',connection:owner.context.connection});
  const receipt=await service.record(input);
  assert(receipt.trader===trader&&receipt.finalized&&receipt.balanceDeltaVerified&&receipt.signature===input.signature);
  return {status:'finalized',finalized:true,signature:receipt.signature,quote:{id:input.quoteId}};
 }
 await assertPrivateTradeReferralRole(custodyResident,pin);
 if(action==='config'){
  const state=await store.read(),published=state.adminSettings?.protocolFeePolicy;
  assert(published?.revision===pin.policyRevision&&serviceFeeSnapshot(state).policy.tradeBps===pin.tradeBps);
  return verifyPolicy(createTradeReferralPolicy(published.split),pin);
 }
 assert.equal(input.trader,trader);
 const quote=await generation.prepareTradeFeeQuote(input);
 assert(/^[a-f0-9]{64}$/.test(quote.referralSnapshotHash)&&quote.generationBinding.generationIdentityDigest===generationAdmission.generationIdentityDigest);
 return validateQuote(quote,input,pin);
}
export async function handlePrivateTradeReferral(req,res,custodyResident){
 if(!req.url?.startsWith(prefix))return false;
 const send=(status,value)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(value));return true;};
 const action=req.url.slice(prefix.length);
 if(req.method!=='POST'||!actions.includes(action))return send(404,{error:'Not found.'});
 const {generation}=requireDevnetGenerationCustodyResident(custodyResident);
 const {env}=requireDevnetGenerationAdmission(generation).context;
 const supplied=Buffer.from(req.headers.authorization||''),expected=Buffer.from('Bearer '+readCustodyResidentToken(env));
 if(supplied.length!==expected.length||!timingSafeEqual(supplied,expected))return send(401,{error:'Unauthorized.'});
 try{
  const request=await readJsonBody(req,{maxBytes:4096,timeoutMs:5000});
  const data=await produce(custodyResident,action,request);
  await custodyResident.assertCurrent();
  return send(200,{generationAdmission:generation.publicDescriptor(),data});
 }catch(error){return send([403,429].includes(error.status)?error.status:503,{error:'Private trade evidence unavailable.'});}
}
export function privateTradeReferral({generation,store,action,trader=null,input={}}){
 return trackProcessOperation('selected-trade-referral',async()=>{
  assert(actions.includes(action));
  const owner=requireDevnetGenerationAdmission(generation),{context}=owner,pin=selectedTradeReferralPolicy(owner);
  assert(!context.custodyBootstrap&&!context.priceBootstrap&&!context.residentBootstrap&&requirePostgresStoreIsolation(store).component==='app'&&validateDevnetGenerationCustodyAPISelection(context.env));
  generation.assertStoreBindings({store});await generation.assertReleaseCurrent();
  const generationAdmission=generation.publicDescriptor();
  const response=await fetch(new URL(prefix+action,context.env.FUNDED_SIGNER_URL),{method:'POST',redirect:'error',signal:AbortSignal.timeout(['claim','claims'].includes(action)?45000:action==='record'?14000:10000),
   headers:{authorization:'Bearer '+readCustodyResidentToken(context.env),'content-type':'application/json'},body:JSON.stringify({generationAdmission,trader,input:tradeReferralInput(action,input)})});
  if(!response.ok){await response.body?.cancel();throw Object.assign(Error('Private trade receipt unavailable.'),{status:[403,429].includes(response.status)?response.status:503});}
  const chunks=[];let size=0;
  for await(const chunk of response.body){size+=chunk.byteLength;assert(size<=(action==='claims'?1024*1024:8192));chunks.push(Buffer.from(chunk));}
  const result=exact(JSON.parse(Buffer.concat(chunks).toString('utf8')),['generationAdmission','data']);
  generation.assertStoreBindings({store});await generation.assertReleaseCurrent();assert.deepEqual(result.generationAdmission,generationAdmission);
  const {data}=result;
  if(action==='claims'||action==='claim'){
   const claims=action==='claims'?exact(data,['wallet','claims']).claims:[data];
   assert((action!=='claims'||data.wallet===trader)&&Array.isArray(claims));
   for(const claim of claims){
    const fields=['quoteId','level','wallet','recipient','source','asset','mint','trader','feeRaw','amountRaw',...(claim.quoteMint===String(NATIVE_MINT)?['amountLamports']:[]),'quoteMint','quoteDecimals','status'];
    exact(claim,[...fields,'signature','payoutSignature','finalized','balanceDeltaVerified','transaction','lastValidBlockHeight','cluster','custodyPreparationId','custodyMessageHash'],fields);
    assert(claim.wallet===trader&&claim.recipient===trader&&claim.source==='app-trade-fee'&&(claim.quoteMint===String(NATIVE_MINT)
     ?claim.asset==='SOL'&&claim.quoteDecimals===9&&claim.amountRaw===claim.amountLamports
     :key(claim.quoteMint)&&claim.asset===claim.quoteMint&&Number.isInteger(claim.quoteDecimals)&&claim.quoteDecimals>=0&&claim.quoteDecimals<=12)&&/^[1-9]\d*$/.test(claim.amountRaw)&&[1,2,3].includes(claim.level)&&id(claim.quoteId)
     &&(action==='claims'||claim.quoteId===input.quoteId&&claim.level===input.level));
    if(claim.status==='awaiting-wallet-signature'){
     assert(action==='claim'&&!input.walletSignedTransaction&&!input.resumeSignature&&Number.isSafeInteger(claim.lastValidBlockHeight)&&claim.lastValidBlockHeight>0);
     const tx=Transaction.from(Buffer.from(claim.transaction,'base64'));
     assert.equal(claim.cluster,'devnet');
     assert.equal(claim.custodyPreparationId,custodyHash({generationIdentityDigest:generationAdmission.generationIdentityDigest,wallet:trader,quoteId:claim.quoteId,level:claim.level}));
     assert.equal(claim.custodyMessageHash,custodyHash(tx.serializeMessage()));
     const {instructions}=await tradeReferralClaimInstructions(context.connection,{...claim,id:claim.quoteId,referralVault:pin.referralVault},claim,{publicKey:new PublicKey(pin.referralVault)},trader,{selected:true});
     assert.equal(prepareWalletPaidClaim({instructions,wallet:trader,blockhash:tx.recentBlockhash}),claim.transaction);
    }else{
     assert(!claim.transaction&&['finalized','verification-pending','failed',...(action==='claims'?['claimable','paid','resume-ready']:[])].includes(claim.status));
     if(claim.status!=='claimable')assert(typeof claim.signature==='string'&&bs58.decode(claim.signature).length===64&&claim.payoutSignature===claim.signature);
     if(claim.status==='resume-ready')assert(claim.finalized===false);
     if(input.resumeSignature)assert.equal(claim.signature,input.resumeSignature);
     if(['finalized','paid'].includes(claim.status))assert(claim.finalized===true&&claim.balanceDeltaVerified===true);
    }
   }
   return data;
  }
  if(action==='config'){assert.deepEqual(data,verifyPolicy(data.policy,pin));return data;}
  if(action==='quote'){assert.equal(trader,input.trader);return validateQuote(data,input,pin);}
  assert.deepEqual(data,{status:'finalized',finalized:true,signature:input.signature,quote:{id:input.quoteId}});return data;
 });
}
