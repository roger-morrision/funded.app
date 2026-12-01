import {PublicKey} from '@solana/web3.js';
import {getAssociatedTokenAddressSync,TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID} from '@solana/spl-token';
import {rewardAddresses} from './automatic-reward-chain.mjs';
import {communityAddresses} from './community-claim-chain.mjs';
export const COMMUNITY_RECIPIENT_BANK_DRAIN=Symbol('community recipient bank drain');

// One invocation of recipientProof only. Every account comes from the same
// finalized bank; ProgramData headers/binaries and unrelated reads stay fresh.
export async function createCommunityRecipientBank({connection,programId,authority,record,recipient,recipients=recipient?[recipient]:[]}){
  if(!Array.isArray(recipients)||recipients.length<1||recipients.length>4)throw Error('A community recipient bank wave must contain one to four recipients.');
  const wallets=recipients.map(value=>new PublicKey(value).toBase58());
  if(new Set(wallets).size!==wallets.length)throw Error('Community recipient bank wave has duplicate recipients.');
  const program=new PublicKey(programId),issuer=new PublicKey(authority),mint=new PublicKey(record.mint),tokenProgram=new PublicKey(record.tokenProgram);
  if(![TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID].some(key=>key.equals(tokenProgram)))throw Error('Unsupported community recipient bank token program.');
  const {vault}=rewardAddresses({programId:program,authority:issuer,mint});
  const {drop}=communityAddresses({programId:program,authority:issuer,mint});
  const payments=wallets.map(wallet=>communityAddresses({programId:program,authority:issuer,mint,recipient:wallet}).payment);
  const source=getAssociatedTokenAddressSync(mint,vault,true,tokenProgram),destination=getAssociatedTokenAddressSync(mint,drop,true,tokenProgram);
  const addresses=[...new Map([program,mint,vault,source,drop,destination,...payments].map(key=>[String(key),key])).values()];
  const bank=await connection.getMultipleAccountsInfoAndContext(addresses,{commitment:'finalized'});
  if(!Number.isSafeInteger(bank?.context?.slot)||bank.context.slot<=0)throw Error('Community recipient bank context is invalid.');
  if(!Array.isArray(bank.value)||bank.value.length!==addresses.length
    ||Array.from(bank.value).some(value=>value===undefined))throw Error('Community recipient bank is incomplete.');
  const accounts=new Map(addresses.map((key,index)=>[String(key),bank.value[index]]));
  const inFlight=new Set();
  const track=operation=>{
    const value=operation();if(!value||typeof value.then!=='function')return value;
    const pending=Promise.resolve(value);inFlight.add(pending);
    pending.then(()=>inFlight.delete(pending),()=>inFlight.delete(pending));return pending;
  };
  const finalizedOnly=options=>options==='finalized'||options?.commitment==='finalized'
    &&Object.keys(options).every(key=>key==='commitment');
  return new Proxy(connection,{get(target,name){
    if(name===COMMUNITY_RECIPIENT_BANK_DRAIN)return async()=>{while(inFlight.size)await Promise.allSettled([...inFlight]);};
    const value=Reflect.get(target,name,target);
    if(name==='getAccountInfo')return async(address,options)=>{
      const key=String(address);
      if(finalizedOnly(options)&&accounts.has(key))return accounts.get(key);
      return track(()=>value.call(target,address,options));
    };
    return typeof value==='function'?(...args)=>track(()=>value.apply(target,args)):value;
  }});
}
