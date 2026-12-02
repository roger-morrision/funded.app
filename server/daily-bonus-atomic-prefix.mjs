import {ComputeBudgetProgram,SystemProgram} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID,ASSOCIATED_TOKEN_PROGRAM_ID} from '@solana/spl-token';
import {PUMP_PROGRAM_ID} from '@pump-fun/pump-sdk';
import {PUMP_AMM_PROGRAM_ID} from '@pump-fun/pump-swap-sdk';
import bs58 from 'bs58';
import {atomicLaunchInstructions} from './atomic-launch-receipt.mjs';

const market=new Set([PUMP_PROGRAM_ID,PUMP_AMM_PROGRAM_ID].map(String));
const native=new Set([SystemProgram.programId,TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID,ASSOCIATED_TOKEN_PROGRAM_ID].map(String));
const bytes=ix=>Buffer.from(typeof ix.data==='string'?bs58.decode(ix.data):ix.data||[]);

// Narrow proof for a signed atomic launch whose market CPIs visibly finished
// before later ATA/escrow setup exhausted the validator's log budget. Only the
// top-level atomic frame's commit is inferred from meta.err === null. Every
// market invocation and its non-root ancestors must have observable endings.
export function completeAtomicBonusMarketPrefix(transaction,mint){
  try{
    if(transaction.meta?.err!==null)return null;
    const logs=transaction.meta.logMessages;
    if(logs?.at(-1)!=='Log truncated')return null;
    const message=transaction.transaction.message,top=message.compiledInstructions;
    if(!Array.isArray(top)||!message.getAccountKeys)return null;
    const keys=message.getAccountKeys({accountKeysFromLookups:transaction.meta.loadedAddresses});
    const launches=atomicLaunchInstructions(transaction);
    if(launches.length!==1)return null;
    const launch=launches[0],rootIndex=top.indexOf(launch.outerInstruction);
    if(rootIndex!==top.length-1||rootIndex<0||!launch.initializeInstruction.keys[2]?.pubkey.equals(mint))return null;
    if(top.slice(0,rootIndex).some(ix=>!keys.get(ix.programIdIndex)?.equals(ComputeBudgetProgram.programId)))return null;
    const rootProgram=String(keys.get(top[rootIndex].programIdIndex));
    const groups=transaction.meta.innerInstructions;
    if(!Array.isArray(groups)||groups.length!==1||groups[0].index!==rootIndex||!Array.isArray(groups[0].instructions))return null;
    const inner=groups[0].instructions;
    let depth=1;
    const capable=ix=>market.has(String(keys.get(ix.programIdIndex)))
      ||Array.from(ix.accounts||ix.accountKeyIndexes||[]).some(i=>market.has(String(keys.get(i))));
    for(const ix of inner){
      if(!Number.isInteger(ix.stackHeight)||ix.stackHeight<2||ix.stackHeight>depth+1
        ||!keys.get(ix.programIdIndex)||!Array.isArray(ix.accounts)
        ||ix.accounts.some(i=>!Number.isInteger(i)||i<0||!keys.get(i)))return null;
      depth=ix.stackHeight;
    }
    // The known atomic wrapper creates its two router-owned accounts, then
    // invokes the complete signed payload in exact order, bytes and accounts.
    const direct=inner.filter(ix=>ix.stackHeight===2);
    if(direct.length!==launch.instructions.length+2)return null;
    for(const ix of direct.slice(0,2)){
      const data=bytes(ix);
      if(String(keys.get(ix.programIdIndex))!==String(SystemProgram.programId)||capable(ix)
        ||data.length!==52||data.readUInt32LE(0)!==0||data.subarray(20).toString('hex')!==keys.get(top[rootIndex].programIdIndex).toBuffer().toString('hex'))return null;
    }
    for(const [index,wanted] of launch.instructions.entries()){
      const actual=direct[index+2];
      if(!keys.get(actual.programIdIndex).equals(wanted.programId)||!bytes(actual).equals(wanted.data)
        ||actual.accounts.length!==wanted.keys.length
        ||actual.accounts.some((key,i)=>!keys.get(key).equals(wanted.keys[i].pubkey)))return null;
    }
    const stack=[],events=[];let topCursor=0,innerCursor=0;
    for(let index=0;index<logs.length-1;index++){
      const log=logs[index];if(log.startsWith('Log truncated'))return null;
      const invoke=/^Program ([1-9A-HJ-NP-Za-km-z]+) invoke \[(\d+)\]$/.exec(log);
      if(invoke){
        const height=Number(invoke[2]);if(height!==stack.length+1)return null;
        let ix;
        if(height===1){ix=top[topCursor++];if(!ix||String(keys.get(ix.programIdIndex))!==invoke[1])return null;}
        else{
          if(stack[0].topIndex!==rootIndex)return null;
          ix=inner[innerCursor++];
          if(!ix||ix.stackHeight!==height||String(keys.get(ix.programIdIndex))!==invoke[1])return null;
        }
        const isMarket=market.has(invoke[1]);if(isMarket)for(const ancestor of stack)ancestor.containsMarket=true;
        stack.push({program:invoke[1],topIndex:height===1?topCursor-1:rootIndex,ix,containsMarket:isMarket,events:[]});continue;
      }
      const ended=/^Program ([1-9A-HJ-NP-Za-km-z]+) (success|failed:.*)$/.exec(log);
      if(ended){
        const frame=stack.pop();if(!frame||frame.program!==ended[1])return null;
        if(ended[2]==='success')(stack.at(-1)?.events||events).push(...frame.events);
        continue;
      }
      if(log.startsWith('Program data: ')&&stack.length)stack.at(-1).events.push({log,index,program:stack.at(-1).program});
    }
    if(topCursor!==top.length||!stack.length||stack[0].topIndex!==rootIndex||stack[0].program!==rootProgram)return null;
    // An unfinished intermediate ancestor could still roll a market event
    // back. Unobserved/current suffix calls also must lack market capability.
    if(stack.slice(1).some(frame=>frame.containsMarket||capable(frame.ix)))return null;
    for(const ix of inner.slice(innerCursor)){
      const program=String(keys.get(ix.programIdIndex));
      if(capable(ix)||!native.has(program)&&!(program===rootProgram&&ix.stackHeight===2))return null;
    }
    const observedDirect=inner.slice(0,innerCursor).filter(ix=>ix.stackHeight===2).length;
    if(direct.slice(observedDirect).some(capable))return null;
    return [...events,...stack[0].events];
  }catch{return null;}
}
