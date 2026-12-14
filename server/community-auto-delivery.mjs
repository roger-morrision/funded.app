import {PublicKey,TransactionMessage,VersionedTransaction} from '@solana/web3.js';
import {createAssociatedTokenAccountIdempotentInstruction} from '@solana/spl-token';
import {buildCommunityClaimInstruction,communityAddresses,supportsProgramRecipients} from './community-claim-chain.mjs';
import {executeCommunityJournal} from './community-execution-journal.mjs';
import {verifyCommunityDelivery} from './community-delivery-proof.mjs';
import {isDeepStrictEqual} from 'node:util';
import {ensureSnapshotApproval} from './community-app-owner.mjs';
import {requireGenerationFinancialBoundary,generationBoundaryHash} from './devnet-generation-financial-boundary.mjs';

// One wave, pending requests only. Mutable financial reads are never shared.
export function createCommunityWaveReadConnection(connection){
  const inFlight=new Map();
  return new Proxy(connection,{get(target,name){
    const value=Reflect.get(target,name,target);
    if(typeof value!=='function')return value;
    if(!['getGenesisHash','isBlockhashValid'].includes(name))return value.bind(target);
    return(...args)=>{
      const key=JSON.stringify([name,args]);if(inFlight.has(key))return inFlight.get(key);
      const pending=Promise.resolve().then(()=>value.apply(target,args));inFlight.set(key,pending);
      const clear=()=>{if(inFlight.get(key)===pending)inFlight.delete(key);};pending.then(clear,clear);return pending;
    };
  }});
}

export function createCommunityAutoDelivery({connection,store,service,authority,programId,approvedHash,appOwner=null,
  execute=executeCommunityJournal,verifyDelivery=verifyCommunityDelivery,now=Date.now,generation}) {
  const payer=authority.publicKey;
  const boundary=(record,action)=>requireGenerationFinancialBoundary({generation,store,mint:record.mint,operation:'community',intentId:`community:${record.mint}:${action}`,intentHash:generationBoundaryHash({mint:record.mint,programId,approvedHash,root:record.manifest.root,snapshotHash:record.manifest.snapshotHash,action}),phase:'acquire'});
  async function quote(rentSizes){
    const reads=[connection.getLatestBlockhash('finalized'),...rentSizes.map(size=>connection.getMinimumBalanceForRentExemption(size,'finalized'))];
    let latest,rents;
    try{[latest,...rents]=await Promise.all(reads);}catch(error){await Promise.allSettled(reads);throw error;}
    if(!Number.isSafeInteger(latest.lastValidBlockHeight)||latest.lastValidBlockHeight<1
      ||rents.some(rent=>!Number.isSafeInteger(rent)||rent<0))throw Error('A bounded fresh community wave quote is required.');
    return{...latest,estimatedRentLamports:String(rents.reduce((a,b)=>a+BigInt(b),0n))};
  }
  function assemble(instructions,quoted){
    return {transaction:new VersionedTransaction(new TransactionMessage({payerKey:payer,
      recentBlockhash:quoted.blockhash,instructions}).compileToV0Message()),
      lastValidBlockHeight:quoted.lastValidBlockHeight,estimatedRentLamports:quoted.estimatedRentLamports};
  }
  async function transaction(instructions,rentSizes){
    return assemble(instructions,await quote(rentSizes));
  }
  function run(record,suffix,{prepare,prove,reconcileOnly=false,deferFreshProof=false,executionConnection=connection}){
    if(record.snapshotBasis!=='pump-migration')throw new Error('Automatic delivery requires a real migration snapshot.');
    if(record.authority!==payer.toBase58()||record.programId!==programId)throw new Error('Community delivery authority differs from the saved manifest.');
    return execute({store,connection:executionConnection,authority,generation,key:`community:${record.mint}:${suffix}`,
      intent:{cluster:'devnet',approvedHash,programId,authority:payer.toBase58(),mint:record.mint,
        root:record.manifest.root,snapshotHash:record.manifest.snapshotHash,action:suffix},prepare,prove,reconcileOnly,deferFreshProof,
      expiresAt:Number(record.manifest.expiresAt),now});
  }
  async function recoverableAttempt(record,action){
    const row=(await store.read()).communityExecutions?.[`community:${record.mint}:${action}`];
    return row?.signature&&(row.status==='verification-pending'
      ||(row.status==='finalized'&&row.reconciledBy==='chain-status'&&!row.proof));
  }
  async function proveOpening(record,row){
    if(record.openingSignature&&record.openingSignature!==row.signature)return null;
    const receipt=await connection.getTransaction(row.signature,{commitment:'finalized',maxSupportedTransactionVersion:1});
    if(!receipt?.meta||receipt.meta.err)return null;
    if(!Number.isSafeInteger(receipt.slot)||receipt.slot<1)throw Error('Finalized community opening slot is unavailable.');
    await service.recordOpening({mint:record.mint,signature:row.signature});
    return {signature:row.signature,finalized:true,balanceDeltaVerified:true,slot:receipt.slot};
  }
  async function reconcileOpening(record){
    if(!await recoverableAttempt(record,'open'))return null;
    return run(record,'open',{reconcileOnly:true,prove:entry=>proveOpening(record,entry)});
  }
  async function open(record){
    record=structuredClone(record);
    if(record.openingSignature){
      try{await reconcileOpening(record);}catch{/* The recorded opening was already verified. */}
      return {status:'opened'};
    }
    await boundary(record,'open');
    // The deadline stops new attempts, but an earlier opening may still need proof.
    const expiresAt=Number(record.manifest?.expiresAt);
    if(Number.isSafeInteger(expiresAt)&&Math.floor(now()/1000)>=expiresAt){
      const result=await reconcileOpening(record);
      return result?.status==='finalized'?result:{status:'expired'};
    }
    const {drop,approval}=communityAddresses({programId,authority:payer,mint:record.mint});
    // Recover earlier operator/worker openings before constructing any new tx.
    if(await connection.getAccountInfo(drop,'finalized')){
      for(const row of await connection.getSignaturesForAddress(drop,{limit:30},'finalized')){
        if(row.err)continue;
        try{await service.recordOpening({mint:record.mint,signature:row.signature});return {status:'opened'};}catch{}
      }
      throw new Error('Existing community drop needs opening-receipt reconciliation.');
    }
    // A separate app-owner wallet approves the snapshot first; the authority then only opens the drop.
    if(appOwner)await ensureSnapshotApproval({connection,store,service,appOwner,mint:record.mint,approval,record,programId,approvedHash,expiresAt,now,generation});
    return run(record,'open',{prepare:async()=>{
      const instructions=[];
      if(!appOwner&&!await connection.getAccountInfo(approval,'finalized'))instructions.push(await service.approvalInstruction({mint:record.mint,appOwner:payer.toBase58()}));
      instructions.push(...(await service.openingInstruction(record.mint)).instructions);
      // Conservative rent bound includes Token-2022 account extensions.
      return transaction(instructions,[512,512,512]);
    },prove:row=>proveOpening(record,row)});
  }
  async function pay(record,leaf){
    record=structuredClone(record);leaf=structuredClone(leaf);
    await boundary(record,leaf.recipient);
    const proof=await service.recipientProof({mint:record.mint,wallet:leaf.recipient,allowRecentProgramProof:false,forAutomaticDelivery:true});
    return payFromProof(record,leaf,proof);
  }
  async function reconcileOriginal(record,leaf){
    const built=buildCommunityClaimInstruction({programId,authority:payer,mint:record.mint,tokenProgram:record.tokenProgram,
      manifest:record.manifest,recipient:leaf.recipient,payer,allowProgramRecipient:supportsProgramRecipients(record)});
    // Receipt-only lookup cannot prepare, quote, sign, or rebroadcast an attempt.
    return run(record,leaf.recipient,{reconcileOnly:true,
      prove:row=>verifyDelivery({connection,signature:row.signature,built,programId,recipient:leaf.recipient,index:leaf.index})});
  }
  async function payFromProof(record,leaf,proof,quoted,{deferFreshProof=false,executionConnection=connection}={}){
    record=structuredClone(record);leaf=structuredClone(leaf);proof=structuredClone(proof);
    const reconcileOnly=proof.status==='claimed'||proof.status==='expired';
    if(!reconcileOnly)await boundary(record,leaf.recipient);
    if(proof.status!=='claimable'){
      if(!reconcileOnly||!await recoverableAttempt(record,leaf.recipient)){
        if(proof.status==='claimed')return {status:'already-paid',payment:proof.payment};
        return {status:proof.status,reason:proof.reason};
      }
    }
    const built=buildCommunityClaimInstruction({programId,authority:payer,mint:record.mint,tokenProgram:record.tokenProgram,
      manifest:record.manifest,recipient:leaf.recipient,payer,allowProgramRecipient:supportsProgramRecipients(record)});
    return run(record,leaf.recipient,{reconcileOnly,deferFreshProof,executionConnection,prepare:async()=>{
      const ata=createAssociatedTokenAccountIdempotentInstruction(payer,new PublicKey(built.recipientToken),
        new PublicKey(leaf.recipient),new PublicKey(record.mint),new PublicKey(record.tokenProgram));
      return quoted?assemble([ata,built.instruction],quoted):transaction([ata,built.instruction],[512,92]);
    },prove:row=>verifyDelivery({connection,signature:row.signature,built,programId,recipient:leaf.recipient,index:leaf.index})});
  }
  async function prepareWave(record,leaves){
    if(!Array.isArray(leaves)||leaves.length<1||leaves.length>4||new Set(leaves.map(leaf=>leaf.recipient)).size!==leaves.length)
      throw Error('A bounded community wave requires one to four unique leaves.');
    const bound=structuredClone(record),selected=structuredClone(leaves);
    await boundary(bound,'wave');
    if(bound.snapshotBasis!=='pump-migration'||bound.authority!==String(payer)||bound.programId!==programId
      ||!Number.isSafeInteger(bound.manifest?.expiresAt))throw Error('Community wave record identity or deadline differs.');
    for(const leaf of selected)if(!isDeepStrictEqual(leaf,bound.manifest.leaves.find(row=>row.recipient===leaf.recipient)))
      throw Error('Community wave leaf differs from its immutable allocation.');
    const rows=(await store.read()).communityExecutions||{},saved=new Set(selected.filter(leaf=>rows[`community:${bound.mint}:${leaf.recipient}`]?.signature).map(leaf=>leaf.recipient));
    const fresh=selected.filter(leaf=>!saved.has(leaf.recipient)),expired=()=>Math.floor(now()/1000)>=bound.manifest.expiresAt;
    const proofs=fresh.length&&!expired()?await service.automaticRecipientProofWave({record:bound,leaves:fresh}):new Map();
    if(!(proofs instanceof Map)||fresh.some(leaf=>!expired()&&!proofs.has(leaf.recipient)))throw Error('Community wave common proof is incomplete.');
    for(const leaf of fresh){
      const proof=proofs.get(leaf.recipient);
      if(proof?.status==='claimable'&&(proof.mint!==bound.mint||proof.recipient!==leaf.recipient||proof.amount!==leaf.amount
        ||proof.index!==leaf.index||proof.root!==bound.manifest.root||proof.snapshotHash!==bound.manifest.snapshotHash
        ||proof.drop!==bound.manifest.drop||proof.expiresAt!==bound.manifest.expiresAt))throw Error('Community wave proof differs from its immutable allocation.');
    }
    const quoted=!expired()&&fresh.some(leaf=>proofs.get(leaf.recipient)?.status==='claimable')?await quote([512,92]):null;
    const waveConnection=createCommunityWaveReadConnection(connection);
    const consumed=new Set();
    // Only this closure can use the proof and quote. No externally supplied
    // proof/context is accepted, and no data escapes for reuse by another wave.
    return async leaf=>{
      const actual=selected.find(row=>row.recipient===leaf.recipient);
      if(!actual||!isDeepStrictEqual(actual,leaf)||consumed.has(leaf.recipient))throw Error('Community wave leaf is invalid or already consumed.');
      consumed.add(leaf.recipient);
      if(saved.has(leaf.recipient))return pay(bound,actual);
      if(expired())return{status:'expired'};
      return payFromProof(bound,actual,proofs.get(leaf.recipient),quoted,{deferFreshProof:true,executionConnection:waveConnection});
    };
  }
  return {open,pay,prepareWave,reconcileOriginal};
}
