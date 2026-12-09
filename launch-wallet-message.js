import {VersionedMessage} from '@solana/web3.js';
import bs58 from 'bs58';

const COMPUTE_BUDGET='ComputeBudget111111111111111111111111111111';
const MAX_UNITS=1_400_000n;
const MAX_PRIORITY_FEE=5_000_000n;
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const equalBytes=(a,b)=>a.length===b.length&&a.every((value,index)=>value===b[index]);
const result=(ok,code,fee=0n)=>({ok,code,
  priorityFeeLamports:fee<=MAX_PRIORITY_FEE?Number(fee):fee.toString(),
  maxPriorityFeeLamports:Number(MAX_PRIORITY_FEE)});

function decode(raw){
  if(!(raw instanceof Uint8Array)&&!Array.isArray(raw))throw Error('Invalid bytes');
  if(Array.from(raw).some(value=>!Number.isInteger(value)||value<0||value>255))throw Error('Invalid bytes');
  const bytes=Uint8Array.from(raw),message=VersionedMessage.deserialize(bytes);
  if(!equalBytes(bytes,message.serialize()))throw Error('Noncanonical message');
  const keys=(message.staticAccountKeys||message.accountKeys).map(key=>key.toBase58());
  const header=message.header;
  if(new Set(keys).size!==keys.length||header.numRequiredSignatures<1
    ||header.numRequiredSignatures>keys.length||header.numReadonlySignedAccounts>=header.numRequiredSignatures
    ||header.numReadonlyUnsignedAccounts>keys.length-header.numRequiredSignatures)throw Error('Invalid header');
  const lookups=(message.addressTableLookups||[]).map(row=>({key:row.accountKey.toBase58(),
    writable:Array.from(row.writableIndexes),readonly:Array.from(row.readonlyIndexes)}));
  const loaded=[...lookups.flatMap(row=>row.writable.map(index=>`w:${row.key}:${index}`)),
    ...lookups.flatMap(row=>row.readonly.map(index=>`r:${row.key}:${index}`))];
  if(keys.length+loaded.length>256)throw Error('Invalid account count');
  const reference=index=>{
    if(!Number.isInteger(index)||index<0||index>=keys.length+loaded.length)throw Error('Invalid account index');
    return{key:index<keys.length?keys[index]:loaded[index-keys.length],
      signer:message.isAccountSigner(index),writable:message.isAccountWritable(index)};
  };
  const instructions=(message.compiledInstructions||message.instructions).map(ix=>({
    program:reference(ix.programIdIndex),
    accounts:Array.from(ix.accountKeyIndexes||ix.accounts).map(reference),
    data:Array.from(typeof ix.data==='string'?bs58.decode(ix.data):ix.data),
  }));
  return{message,keys,header,lookups,instructions,reference};
}

// Only Phantom's bounded network-priority prefix may differ. Business account
// identities and privileges are compared after resolving changed static indices.
// This inspects message bytes only; callers must verify wallet signatures over
// the accepted returned message before adding local signatures or broadcasting.
export function inspectLaunchWalletMessage(originalMessageBytes,returnedMessageBytes){
  try{
    const a=decode(originalMessageBytes),b=decode(returnedMessageBytes);
    if(equalBytes(originalMessageBytes,returnedMessageBytes))return result(true,'exact-message');
    if(a.message.version!==b.message.version)return result(false,'version-changed');
    if(a.message.recentBlockhash!==b.message.recentBlockhash)return result(false,'blockhash-changed');
    if(!same(a.lookups,b.lookups))return result(false,'instructions-changed');
    const added=b.instructions.length-a.instructions.length;
    if(added<1||added>2)return result(false,'instructions-changed');
    const hadCompute=a.keys.includes(COMPUTE_BUDGET),extra=hadCompute?0:1;
    if(b.keys.length!==a.keys.length+extra||!b.keys.includes(COMPUTE_BUDGET)
      ||!same(a.keys,hadCompute?b.keys:b.keys.filter(key=>key!==COMPUTE_BUDGET)))return result(false,'instructions-changed');
    if(b.header.numRequiredSignatures!==a.header.numRequiredSignatures
      ||b.header.numReadonlySignedAccounts!==a.header.numReadonlySignedAccounts
      ||b.header.numReadonlyUnsignedAccounts!==a.header.numReadonlyUnsignedAccounts+extra)return result(false,'instructions-changed');
    if(a.keys.some((key,index)=>!same(a.reference(index),b.reference(b.keys.indexOf(key)))))return result(false,'instructions-changed');
    const compute=b.reference(b.keys.indexOf(COMPUTE_BUDGET));
    if(compute.signer||compute.writable)return result(false,'unsafe-compute-budget');
    if(!same(a.instructions,b.instructions.slice(added)))return result(false,'instructions-changed');
    let units=MAX_UNITS,microLamports=0n;
    const seen=new Set();
    const reviewedBudgets=a.instructions.filter(ix=>ix.program.key===COMPUTE_BUDGET);
    if(reviewedBudgets.length){
      // Atomic launches supply their compute limit. The wallet may prepend only
      // its price, preserving the reviewed limit and every business byte.
      const ix=reviewedBudgets[0],data=Uint8Array.from(ix.data);
      if(reviewedBudgets.length!==1||ix!==a.instructions[0]||added!==1
        ||ix.accounts.length||data.length!==5||data[0]!==2)return result(false,'unsafe-compute-budget');
      units=BigInt(new DataView(data.buffer,data.byteOffset,data.byteLength).getUint32(1,true));
      if(units<1n||units>MAX_UNITS)return result(false,'unsafe-compute-budget');
      seen.add(2);
    }
    for(const ix of b.instructions.slice(0,added)){
      const data=Uint8Array.from(ix.data),type=data[0];
      if(ix.program.key!==COMPUTE_BUDGET||ix.accounts.length||seen.has(type))return result(false,'unsafe-compute-budget');
      seen.add(type);
      const view=new DataView(data.buffer,data.byteOffset,data.byteLength);
      if(type===2&&data.length===5){
        units=BigInt(view.getUint32(1,true));
        if(units<1n||units>MAX_UNITS)return result(false,'unsafe-compute-budget');
      }else if(type===3&&data.length===9)microLamports=view.getBigUint64(1,true);
      else return result(false,'unsafe-compute-budget');
    }
    const fee=(units*microLamports+999_999n)/1_000_000n;
    return fee>MAX_PRIORITY_FEE?result(false,'priority-fee-too-high',fee):result(true,'compute-budget-added',fee);
  }catch{return result(false,'malformed-message');}
}

// Claims independently cap the complete accepted budget, including a budget
// already present in the prepared message. Launch exact-message semantics stay
// unchanged. The shared comparison still freezes every business account/byte.
export function inspectClaimWalletMessage(originalMessageBytes,returnedMessageBytes){
  const comparison=inspectLaunchWalletMessage(originalMessageBytes,returnedMessageBytes);
  if(!comparison.ok)return comparison;
  try{
    let units=MAX_UNITS,microLamports=0n,business=false;
    const seen=new Set();
    for(const ix of decode(returnedMessageBytes).instructions){
      if(ix.program.key!==COMPUTE_BUDGET){business=true;continue;}
      const data=Uint8Array.from(ix.data),type=data[0];
      if(business||ix.program.signer||ix.program.writable||ix.accounts.length||seen.has(type)||seen.size>=2)
        return result(false,'unsafe-compute-budget');
      seen.add(type);
      const view=new DataView(data.buffer,data.byteOffset,data.byteLength);
      if(type===2&&data.length===5){
        units=BigInt(view.getUint32(1,true));
        if(units<1n||units>MAX_UNITS)return result(false,'unsafe-compute-budget');
      }else if(type===3&&data.length===9)microLamports=view.getBigUint64(1,true);
      else return result(false,'unsafe-compute-budget');
    }
    const fee=(units*microLamports+999_999n)/1_000_000n;
    return fee>MAX_PRIORITY_FEE?result(false,'priority-fee-too-high',fee):result(true,comparison.code,fee);
  }catch{return result(false,'malformed-message');}
}
