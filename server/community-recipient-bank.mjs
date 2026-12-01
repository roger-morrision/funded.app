import {PublicKey} from '@solana/web3.js';
import {getAssociatedTokenAddressSync,TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID} from '@solana/spl-token';
import {rewardAddresses} from './automatic-reward-chain.mjs';
import {communityAddresses} from './community-claim-chain.mjs';

// One invocation of recipientProof only. Every account comes from the same
// finalized bank; ProgramData headers/binaries and unrelated reads stay fresh.
export async function createCommunityRecipientBank({connection,programId,authority,record,recipient}){
  const program=new PublicKey(programId),issuer=new PublicKey(authority),mint=new PublicKey(record.mint),tokenProgram=new PublicKey(record.tokenProgram);
  if(![TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID].some(key=>key.equals(tokenProgram)))throw Error('Unsupported community recipient bank token program.');
  const {vault}=rewardAddresses({programId:program,authority:issuer,mint});
  const {drop,payment}=communityAddresses({programId:program,authority:issuer,mint,recipient});
  const source=getAssociatedTokenAddressSync(mint,vault,true,tokenProgram),destination=getAssociatedTokenAddressSync(mint,drop,true,tokenProgram);
  const addresses=[...new Map([program,mint,vault,source,drop,destination,payment].map(key=>[String(key),key])).values()];
  const bank=await connection.getMultipleAccountsInfoAndContext(addresses,{commitment:'finalized'});
  if(!Number.isSafeInteger(bank?.context?.slot)||bank.context.slot<=0)throw Error('Community recipient bank context is invalid.');
  if(!Array.isArray(bank.value)||bank.value.length!==addresses.length
    ||Array.from(bank.value).some(value=>value===undefined))throw Error('Community recipient bank is incomplete.');
  const accounts=new Map(addresses.map((key,index)=>[String(key),bank.value[index]]));
  const finalizedOnly=options=>options==='finalized'||options?.commitment==='finalized'
    &&Object.keys(options).every(key=>key==='commitment');
  return new Proxy(connection,{get(target,name){
    const value=Reflect.get(target,name,target);
    if(name==='getAccountInfo')return async(address,options)=>{
      const key=String(address);
      if(finalizedOnly(options)&&accounts.has(key))return accounts.get(key);
      return value.call(target,address,options);
    };
    return typeof value==='function'?value.bind(target):value;
  }});
}
