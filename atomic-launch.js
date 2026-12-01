import {Buffer} from 'buffer';
import {PublicKey,SystemProgram,TransactionInstruction} from '@solana/web3.js';
import {PUMP_PROGRAM_ID} from '@pump-fun/pump-sdk';
import {TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID,ASSOCIATED_TOKEN_PROGRAM_ID} from '@solana/spl-token';
import {agencyDiscriminator} from './agency-mint-router-v3.js';

export const ATOMIC_LAUNCH_VERSION=1;
export const ATOMIC_LAUNCH_DISCRIMINATOR=Buffer.from('2b9047aefe10b934','hex');
export const MAX_ATOMIC_LAUNCH_ACCOUNTS=64;
export const MAX_ATOMIC_LAUNCH_INSTRUCTIONS=20;
const MAX_DATA=2048,U64=0xffffffffffffffffn;
const CREATE='d6904cec5f8b31b4';
const BUYS=new Set(['66063d1201daebea','c2ab1c46684d5b2f','e1f7501ed5b38488','38fc74089ecdcD5f'.toLowerCase(),'b817ee6167c5d33d','07051dc4f5176550']);
const MEMO='MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
const LEGACY_LOCK='EPywNBhXu8QEeukKfwKwo7WPBw6KoSbUGyKgcMFPH9pT';
const fail=()=>{throw Error('Invalid or unsupported atomic launch encoding.');};
const key=value=>value instanceof PublicKey?value:new PublicKey(value);
const meta=row=>({pubkey:key(row.pubkey),isSigner:row.isSigner===true,isWritable:row.isWritable===true});
function varint(value){
  let n=BigInt(value);if(n<0n||n>U64)fail();const bytes=[];
  do{let b=Number(n&127n);n>>=7n;if(n)b|=128;bytes.push(b);}while(n);
  return Buffer.from(bytes);
}
function allowed(ix,index,programId){
  const p=String(ix.programId),data=Buffer.from(ix.data),disc=data.subarray(0,8).toString('hex');
  if(index===0)return p===String(PUMP_PROGRAM_ID)&&disc===CREATE;
  if(p===String(PUMP_PROGRAM_ID))return BUYS.has(disc);
  if(p===String(SystemProgram.programId))return data.length===12&&data.readUInt32LE(0)===2;
  if(p===String(ASSOCIATED_TOKEN_PROGRAM_ID))return data.length===0||data.length===1&&data[0]===1;
  if(p===String(TOKEN_PROGRAM_ID)||p===String(TOKEN_2022_PROGRAM_ID))return data.length===10&&[12,15].includes(data[0]);
  if(p===String(programId)||p===LEGACY_LOCK)return ['7997ce5b503ff839','542f9dcb69f0b6c0'].includes(disc)&&[16,20,24,28].includes(data.length);
  return p===MEMO&&data.length<=256;
}
function encodeData(data,keys){
  const chunks=[];let literals=[];
  const flush=()=>{if(literals.length){chunks.push(Buffer.from([literals.length,...literals]));literals=[];}};
  for(let i=0;i<data.length;){
    const ref=i+32<=data.length?keys.findIndex(k=>data.subarray(i,i+32).equals(k.pubkey.toBuffer())):-1;
    if(ref>=0){flush();chunks.push(Buffer.from([128+ref]));i+=32;}
    else{literals.push(data[i++]);if(literals.length===127)flush();}
  }
  flush();return Buffer.concat(chunks);
}
function initializer(keys,programId,units,mask,revision){
  if(keys.length<8||!keys[1].isSigner||!keys[1].isWritable||!keys[2].isSigner||!keys[5].isWritable||!keys[6].isWritable||!keys[7].pubkey.equals(SystemProgram.programId))fail();
  const rates=Buffer.alloc(12);units.forEach((n,i)=>rates.writeUInt32LE(n,i*4));
  const rev=Buffer.alloc(8);rev.writeBigUInt64LE(revision);
  // Context privileges of the original initializer; CPI may need additional
  // privileges on these same accounts, merged only in the outer instruction.
  const flags=[[false,false],[true,true],[true,false],[false,false],[false,false],[false,true],[false,true],[false,false]];
  return new TransactionInstruction({programId:key(programId),keys:keys.slice(0,8).map((x,i)=>({pubkey:x.pubkey,isSigner:flags[i][0],isWritable:flags[i][1]})),
    data:Buffer.concat([agencyDiscriminator('initialize_agency_mint_v3'),rates,Buffer.from([mask]),rev])});
}
export function buildAtomicLaunchInstruction({initializeInstruction,instructions,intentHash}){
  const init=initializeInstruction,data=Buffer.from(init?.data||[]);
  if(!init||init.keys.length!==8||data.length!==29||!data.subarray(0,8).equals(agencyDiscriminator('initialize_agency_mint_v3'))
    ||!Array.isArray(instructions)||!instructions.length||instructions.length>MAX_ATOMIC_LAUNCH_INSTRUCTIONS||!/^[a-f0-9]{64}$/.test(intentHash||''))fail();
  const units=[0,1,2].map(i=>data.readUInt32LE(8+i*4)),mask=data[20],revision=data.readBigUInt64LE(21);
  if(units.some(n=>n>8000000)||units.reduce((a,b)=>a+b,0)!==8000000||mask>7||revision===0n)fail();
  const keys=init.keys.map(meta),lookup=new Map(keys.map((x,i)=>[String(x.pubkey),i]));
  if(lookup.size!==keys.length)fail();
  const add=row=>{
    const m=meta(row),id=String(m.pubkey);let index=lookup.get(id);
    if(index===undefined){index=keys.length;keys.push(m);lookup.set(id,index);}
    else{keys[index].isSigner||=m.isSigner;keys[index].isWritable||=m.isWritable;}
    if(keys.length>64||m.isSigner&&!m.pubkey.equals(keys[1].pubkey)&&!m.pubkey.equals(keys[2].pubkey))fail();
    return index;
  };
  for(const [index,ix]of instructions.entries()){
    if(!allowed(ix,index,init.programId)||ix.keys.length>64||ix.data.length>MAX_DATA)fail();
    add({pubkey:ix.programId});for(const m of ix.keys)add(m);
  }
  initializer(keys,init.programId,units,mask,revision);
  const rates=Buffer.alloc(9);units.forEach((n,i)=>rates.writeUIntLE(n,i*3,3));
  const chunks=[rates,Buffer.from([mask]),varint(revision),Buffer.from(intentHash,'hex'),Buffer.from([instructions.length])];
  for(const ix of instructions){
    chunks.push(Buffer.from([lookup.get(String(ix.programId)),ix.keys.length,...ix.keys.map(x=>lookup.get(String(x.pubkey))|(x.isWritable?64:0)|(x.isSigner?128:0))]),
      varint(ix.data.length),encodeData(Buffer.from(ix.data),keys));
  }
  const payload=Buffer.concat(chunks);if(payload.length>MAX_DATA)fail();
  const size=Buffer.alloc(4);size.writeUInt32LE(payload.length);
  return new TransactionInstruction({programId:init.programId,keys,data:Buffer.concat([ATOMIC_LAUNCH_DISCRIMINATOR,size,payload])});
}
export function decodeAtomicLaunchInstruction({data:raw,keys:inputKeys,programId}){
  const data=Buffer.from(raw||[]),keys=(inputKeys||[]).map(meta);
  if(data.length<56||data.length>MAX_DATA+12||!data.subarray(0,8).equals(ATOMIC_LAUNCH_DISCRIMINATOR)
    ||data.readUInt32LE(8)!==data.length-12||keys.length<8||keys.length>64||new Set(keys.map(x=>String(x.pubkey))).size!==keys.length
    ||keys.some((x,i)=>x.isSigner&&i!==1&&i!==2))fail();
  let at=12;
  const take=n=>{if(n<0||at+n>data.length)fail();const bytes=data.subarray(at,at+n);at+=n;return bytes;};
  const byte=()=>take(1)[0];
  const readVar=()=>{
    let n=0n;for(let i=0;i<10;i++){const b=byte();if(i===9&&b>1)fail();n|=BigInt(b&127)<<BigInt(i*7);if(!(b&128)){if(i>0&&b===0)fail();return n;}}
    return fail();
  };
  const units=[0,1,2].map(()=>take(3).readUIntLE(0,3)),selectedMask=byte(),revision=readVar(),intentHash=take(32).toString('hex'),count=byte();
  if(units.some(n=>n>8000000)||units.reduce((a,b)=>a+b,0)!==8000000||selectedMask>7||revision===0n||!count||count>20)fail();
  const init=initializer(keys,programId,units,selectedMask,revision),instructions=[];
  for(let i=0;i<count;i++){
    const programIndex=byte(),length=byte();if(programIndex>=keys.length||length>64)fail();
    const metas=Array.from({length},()=>{const b=byte(),index=b&63,outer=keys[index];
      if(!outer||b&128&&!outer.isSigner||b&64&&!outer.isWritable)fail();
      return{pubkey:outer.pubkey,isSigner:Boolean(b&128),isWritable:Boolean(b&64)};
    });
    const size=readVar();if(size>BigInt(MAX_DATA))fail();const chunks=[];let decoded=0;
    while(decoded<Number(size)){
      const tag=byte();let chunk;
      if(tag>=128&&tag<192){if(!keys[tag-128])fail();chunk=keys[tag-128].pubkey.toBuffer();}
      else if(tag>0&&tag<128)chunk=take(tag);else fail();
      decoded+=chunk.length;if(decoded>Number(size))fail();chunks.push(chunk);
    }
    const ix=new TransactionInstruction({programId:keys[programIndex].pubkey,keys:metas,data:Buffer.concat(chunks)});
    if(!allowed(ix,i,programId))fail();instructions.push(ix);
  }
  if(at!==data.length)fail();
  return{version:1,intentHash,directedUnits:units,selectedMask,configRevision:String(revision),initializeInstruction:init,instructions};
}
