// Durable cumulative wallet contributions to an existing original. This library
// has no route, key loading, signing, renewal, release activation or transport.
import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import {requireMainnetLaunchAdmission,mainnetLaunchDigest,exactLaunchObject} from './mainnet-launch-admission.mjs';
import {requireMainnetLaunchPostgres} from './mainnet-launch-postgres.mjs';
import {reconstructPreparedMainnetLaunch} from './mainnet-launch-preparation.mjs';
import {assembleMainnetLaunchSignatures} from './mainnet-launch-signatures.mjs';
import {readMainnetLaunchContext} from './mainnet-launch-context.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';

const plain=v=>JSON.parse(JSON.stringify(v,(_,v)=>typeof v==='bigint'?String(v):v));
const pins=p=>Object.fromEntries(['unsignedTransactionBase64','messageHash','intentHash','proposalHash','requiredSigners'].map(k=>[k,p[k]]));
const hashWire=wire=>mainnetLaunchDigest(Buffer.from(wire,'base64'));
const withoutSlots=c=>({...c,slot:0,assetRevisionContextSlot:0});

function originalRow(row,request,admission){
 assert(row?.version===1&&row.status==='prepared'&&row.transactionBase64===undefined&&!row.finalizedFailure&&!row.finalized,'An exact prepared unarchived original is required; reconcile signed or closed originals.');
 const p=row.proposal;assert(p?.version===1&&p.cluster==='mainnet-beta'&&p.terms.mint===request.mint,'Saved original mint differs.');
 assert.equal(p.intentHash,request.intentHash);assert.equal(p.proposalHash,request.proposalHash);
 const {proposalHash,...body}=p;assert.equal(mainnetLaunchDigest(body),proposalHash,'Saved original proposal hash differs.');
 assert.equal(p.intent.admissionHash,admission.admissionHash,'Saved original admission differs.');
 assert.equal(p.intent.launchPolicyHash,mainnetLaunchDigest(admission.policy));
 assert.equal(p.context.programId,admission.policy.programId);assert.equal(p.context.programDataSha256,admission.policy.programDataSha256);assert.equal(p.context.operator,admission.policy.operator);
 assert.equal(typeof p.initializeVault,'boolean');
 const expected=[p.terms.creator,p.terms.mint,...(p.initializeVault?[p.context.operator]:[])];
 assert.equal(new Set([p.terms.creator,p.terms.mint,p.context.operator]).size,3,'Creator mint and operator roles must be distinct.');
 assert.equal(p.requiredSigners[0],p.terms.creator,'Original fee payer must be the creator.');
 assert.deepEqual([...p.requiredSigners].sort(),expected.sort(),'Original creator/mint/operator signer mapping differs.');
 const unsigned=reconstructPreparedMainnetLaunch(p);
 assert.deepEqual(p.requiredSigners,unsigned.message.staticAccountKeys.slice(0,unsigned.signatures.length).map(String));
 const original=pins(p),saved=row.signatureHandoff;
 if(saved!==undefined){
  exactLaunchObject(saved,['version','revision','transactionBase64','transactionHash','intentHash','proposalHash','messageHash']);
  assert(saved.version===1&&Number.isSafeInteger(saved.revision)&&saved.revision>=1&&saved.revision<=p.requiredSigners.length,'Saved handoff revision differs.');
  for(const key of ['intentHash','proposalHash','messageHash'])assert.equal(saved[key],p[key]);
  const assembled=assembleMainnetLaunchSignatures({original,baseTransactionBase64:saved.transactionBase64});
  assert.equal(assembled.transactionHash,saved.transactionHash,'Saved handoff wire hash differs.');
  assert(p.requiredSigners.length-assembled.missingSigners.length>=saved.revision,'Saved handoff revision exceeds signer contributions.');
 }
 return{p,original,wire:saved?.transactionBase64??p.unsignedTransactionBase64,revision:saved?.revision??0};
}

function requireFreshTime(p,started,now){
 const at=now(),created=Date.parse(p.intent.createdAt),expires=Date.parse(p.intent.expiresAt);
 assert(Number.isSafeInteger(at)&&Number.isFinite(created)&&Number.isFinite(expires)&&expires>created&&expires-created<=30000&&at>=created&&at>=started&&at-started<30000&&at<expires,'Original handoff signing lifetime expired; retain original without a new wallet handoff.');
}

async function requireFreshOriginal({connection,store,env,deployment,admission,p,started,now}){
 requireFreshTime(p,started,now);
 assert.equal(requireMainnetLaunchAdmission({deployment,env,operation:'prepare'}).admissionHash,admission.admissionHash);requireMainnetLaunchPostgres(store,admission);
 const context=plain(await readMainnetLaunchContext({connection,store,env,release:admission.release}));
 assert(context.slot>=p.context.slot&&context.assetRevisionContextSlot>=p.context.assetRevisionContextSlot,'Fresh original context is behind the saved proposal.');
 assert.equal(mainnetLaunchDigest(withoutSlots(context)),mainnetLaunchDigest(withoutSlots(p.context)),'Original current program policy assets or custody identity differs.');
 const minimum=Math.max(context.assetRevisionContextSlot,p.lifetime.minContextSlot);
 assert(Number.isSafeInteger(minimum)&&minimum>0&&Number.isSafeInteger(p.lifetime.lastValidBlockHeight));
 const valid=await connection.isBlockhashValid(p.lifetime.blockhash,{commitment:'confirmed',minContextSlot:minimum});
 const height=await connection.getBlockHeight({commitment:'confirmed',minContextSlot:minimum});
 assert(valid?.value===true&&valid.context?.slot>=minimum&&Number.isSafeInteger(height)&&height>=0&&p.lifetime.lastValidBlockHeight-height>=40,'Original blockhash is invalid expired or near expiry.');
 const [state,metadata]=await Promise.all([store.read(),store.readMetadata(p.terms.mint)]);
 assert.equal(mainnetLaunchDigest(metadata),p.metadataHash,'Original metadata changed.');
 assert.equal(mainnetLaunchDigest(state.launchServiceQuotes?.[p.terms.serviceQuoteId]),mainnetLaunchDigest(p.serviceQuote),'Original service quote changed.');
 const at=now(),lease=state.launchSymbolReservations?.['mainnet-beta:'+p.terms.symbol];
 assert(Date.parse(p.serviceQuote.expiresAt)>at+60000&&lease?.mint===p.terms.mint&&lease.creatorWallet===p.terms.creator&&!lease.registered&&lease.expiresAt>at+300000,'Original quote or symbol reservation lifetime expired.');
 requireFreshTime(p,started,now);
 assert.equal(requireMainnetLaunchAdmission({deployment,env,operation:'prepare'}).admissionHash,admission.admissionHash);requireMainnetLaunchPostgres(store,admission);
 return state;
}

// A lost prepare acknowledgement can only return the same still-current
// unsigned original. Reuse the complete handoff checks without minting a permit.
export function verifyFreshUnsignedMainnetLaunch(options){
 return trackProcessOperation('mainnet-launch-unsigned-readback',async()=>{
  const {deployment,env}=options,admission=requireMainnetLaunchAdmission({deployment,env,operation:'prepare'});
  const {store,connection,proposal:p,now}=options;requireMainnetLaunchPostgres(store,admission);
  const state=await requireFreshOriginal({connection,store,env,deployment,admission,p,started:now(),now});
  const mint=p.terms.mint,row=state.mainnetLaunchIntents?.[mint];
  const current=originalRow(row,{mint,intentHash:p.intentHash,proposalHash:p.proposalHash},admission);
  assert(!state.launches?.[mint]&&current.revision===0&&mainnetLaunchDigest(current.p)===mainnetLaunchDigest(p));
 });
}

async function handoffOriginal({connection,store,env=process.env,deployment,request,now=Date.now}){
 const admission=requireMainnetLaunchAdmission({deployment,env,operation:'prepare'});requireMainnetLaunchPostgres(store,admission);
 exactLaunchObject(request,['mint','intentHash','proposalHash','expectedTransactionHash','transactionBase64']);
 assert.equal(new PublicKey(request.mint).toBase58(),request.mint);
 for(const key of ['intentHash','proposalHash','expectedTransactionHash'])assert(typeof request[key]==='string'&&/^[a-f0-9]{64}$/.test(request[key]),'Exact handoff identity and previous wire hash required.');
 const started=now(),snapshot=await store.read(),initial=originalRow(snapshot.mainnetLaunchIntents?.[request.mint],request,admission),{p,original}=initial;
 const contribution=prior=>{
  assert.equal(request.expectedTransactionHash,hashWire(prior.wire),'Stale expected previous handoff hash.');
  const assembled=assembleMainnetLaunchSignatures({original,baseTransactionBase64:prior.wire,fragments:[request.transactionBase64]});
  assert.equal(assembled.transactionBase64,request.transactionBase64,'Wallet handoff removed an existing signature.');
  assert.notEqual(assembled.transactionHash,request.expectedTransactionHash,'A new monotonic signature contribution is required.');
  return assembled;
 };
 const assembled=contribution(initial);
 const options={connection,store,env,deployment,admission,p,started,now};await requireFreshOriginal(options);
 const saved={version:1,revision:initial.revision+1,transactionBase64:assembled.transactionBase64,transactionHash:assembled.transactionHash,intentHash:p.intentHash,proposalHash:p.proposalHash,messageHash:p.messageHash};
 await store.update(state=>{
  requireFreshTime(p,started,now);assert.equal(requireMainnetLaunchAdmission({deployment,env,operation:'prepare'}).admissionHash,admission.admissionHash);requireMainnetLaunchPostgres(store,admission);
  const row=state.mainnetLaunchIntents?.[request.mint],current=originalRow(row,request,admission);
  assert(!state.launches?.[request.mint]&&mainnetLaunchDigest(current.p)===mainnetLaunchDigest(p),'Saved original or launch state changed.');
  contribution(current);assert.equal(current.revision+1,saved.revision,'Concurrent handoff revision changed.');row.signatureHandoff=structuredClone(saved);
 });
 // An acknowledged COMMIT can still outlive its original. Retain the committed
 // contribution on every post-COMMIT failure and grant no wallet/transport permit.
 requireFreshTime(p,started,now);
 const readback=await store.read(),current=originalRow(readback.mainnetLaunchIntents?.[request.mint],request,admission);
 assert.equal(mainnetLaunchDigest(readback.mainnetLaunchIntents[request.mint].signatureHandoff),mainnetLaunchDigest(saved),'Durable cumulative handoff readback differs.');
 assert.equal(mainnetLaunchDigest(current.p),mainnetLaunchDigest(p));
 const finalState=await requireFreshOriginal(options),finalRow=finalState.mainnetLaunchIntents?.[request.mint];
 originalRow(finalRow,request,admission);
 assert(!finalState.launches?.[request.mint]&&mainnetLaunchDigest(finalRow.signatureHandoff)===mainnetLaunchDigest(saved),'Durable cumulative handoff changed during final freshness reads.');
 return{...saved,requiredSigners:[...assembled.requiredSigners],missingSigners:[...assembled.missingSigners],cryptographicallyComplete:assembled.cryptographicallyComplete,handoffAcknowledged:true,lifetimeValidityChecked:true,signingEnabled:false,financialAdmission:false,transportAllowed:false,activationAuthorized:false};
}

export async function handoffMainnetLaunchSignatures({connection,store,env=process.env,deployment,request,now=Date.now}){
 requireMainnetLaunchAdmission({deployment,env,operation:'prepare'});
 return trackProcessOperation('mainnet-launch-handoff',()=>handoffOriginal({connection,store,env,deployment:structuredClone(deployment),request:structuredClone(request),now}));
}
