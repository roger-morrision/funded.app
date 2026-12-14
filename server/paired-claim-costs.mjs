import assert from 'node:assert/strict';
import {TOKEN_2022_PROGRAM_ID,ExtensionType,getAccountLen} from '@solana/spl-token';
import {pairedClaimDigest,pairedClaimUnits,requirePairedClaimIntent,requirePairedClaimBefore} from './paired-claim-intent.mjs';
import {pairedXPhase} from './paired-x-phases.mjs';

export function quotePairedClaimCosts({intent,phase,before}){
 const {intentHash}=requirePairedClaimIntent(intent),{get}=requirePairedClaimBefore({intent,phase,before});
 const rentItems=[],rent=space=>{const matches=before.rentExempt.filter(r=>r.space===space);assert(matches.length===1,'Actual paired rent quote required.');return matches[0].lamports;};
 const item=(address,payer,kind,space)=>rentItems.push({address,payer,kind,space,lamports:rent(space)});
 if(phase==='automation')item(intent.automationAddress,intent.authority,'automation',233);
 else if(phase==='vault')item(intent.addresses.rewardVault,intent.authority,'vault',73);
 else if(pairedXPhase(phase)){
  const c=before.pairedX.context;
  if(phase==='reserve')item(c.addresses.reserve,intent.authority,'reserve',81);
  else if(phase==='cycle')item(c.addresses.cycle,intent.authority,'cycle',174);
  else{item(c.addresses.payment,intent.authority,'payment',100);if(!get(c.addresses.destination))item(c.addresses.destination,intent.authority,'destination-ata',intent.tokenProgram===String(TOKEN_2022_PROGRAM_ID)?getAccountLen([ExtensionType.ImmutableOwner]):165);}
 }
 else{
  item(intent.addresses.withdrawal,intent.authority,'withdrawal',121);
  if(intent.kind==='referral')item(intent.addresses.approval,intent.authority,'referral-approval',124);
  if(!get(intent.addresses.recipientToken))item(intent.addresses.recipientToken,intent.kind==='x'?intent.authority:intent.wallet,'destination-ata',
   intent.tokenProgram===String(TOKEN_2022_PROGRAM_ID)?getAccountLen([ExtensionType.ImmutableOwner]):165);
 }
 const priority=(BigInt(before.priority.units)*BigInt(before.priority.microLamports)+999999n)/1000000n;
 assert(pairedClaimUnits(before.networkFeeLamports,true)>priority,'Network quote must include its base and permitted priority fee.');
 const feePayer=phase==='funding'?intent.wallet:intent.authority;
 const total=payer=>rentItems.filter(r=>r.payer===payer).reduce((n,r)=>n+BigInt(r.lamports),0n);
 const walletRent=total(intent.wallet),authorityRent=total(intent.authority),fee=BigInt(before.networkFeeLamports);
 const walletDebit=walletRent+(feePayer===intent.wallet?fee:0n),authorityDebit=authorityRent+(feePayer===intent.authority?fee:0n);
 assert(BigInt(get(intent.authority).lamports)-authorityDebit>=3000000000n,'Protected paired authority reserve unavailable.');
 assert(BigInt(get(intent.wallet).lamports)>=walletDebit,'Paired wallet cannot cover its own fee/rent.');
 return{version:1,phase,intentHash,beforeHash:pairedClaimDigest(before),feePayer,networkFeeLamports:before.networkFeeLamports,priorityFeeLamports:String(priority),
  walletRentLamports:String(walletRent),authorityRentLamports:String(authorityRent),authorityFloorLamports:'3000000000',rentItems,
  maximumWalletDebitLamports:String(walletDebit),maximumAuthorityDebitLamports:String(authorityDebit)};
}
export function requirePairedClaimCostQuote(quote,options){const wanted=quotePairedClaimCosts(options);assert.deepEqual(quote,wanted,'Exact paired cost reservation differs.');return structuredClone(wanted);}

// Native pre/post balances belong to the exact transaction. No current/global
// wallet balance difference is used to attribute a fee, rent or payment.
export function verifyPairedClaimNativeCosts({intent,phase,before,transaction,meta}){
 const quote=quotePairedClaimCosts({intent,phase,before}),keys=transaction.compileMessage().accountKeys.map(String);
 const safe=v=>{assert(Number.isSafeInteger(v)&&v>=0,'Unsafe native balance.');return BigInt(v);};
 assert(meta.preBalances?.length===keys.length&&meta.postBalances?.length===keys.length&&safe(meta.fee)===BigInt(quote.networkFeeLamports),'Original paired fee/account inventory differs.');
 const expected=new Map(),add=(address,delta)=>expected.set(address,(expected.get(address)||0n)+delta);
 add(quote.feePayer,-BigInt(quote.networkFeeLamports));const actualItems=[];
 for(const item of quote.rentItems){const n=keys.indexOf(item.address);assert(n>=0);const pre=safe(meta.preBalances[n]),post=safe(meta.postBalances[n]);
  const amount=pre===0n?BigInt(item.lamports):0n;
  assert(item.kind==='destination-ata'||pre===0n,'A pre-existing setup cannot be attributed as newly created.');
  assert(amount===0n?post===pre:post===amount,'Paired created-account rent differs.');
  add(item.address,amount);add(item.payer,-amount);actualItems.push({...item,lamports:String(amount)});
 }
 for(let n=0;n<keys.length;n++)assert(safe(meta.postBalances[n])-safe(meta.preBalances[n])===(expected.get(keys[n])||0n),'Unrelated native movement or wrong paired rent payer.');
 assert(safe(meta.postBalances[keys.indexOf(intent.authority)])>=3000000000n,'Paired authority floor was consumed.');
 const total=payer=>actualItems.filter(r=>r.payer===payer).reduce((n,r)=>n+BigInt(r.lamports),0n);
 return{...quote,rentItems:actualItems,walletRentLamports:String(total(intent.wallet)),authorityRentLamports:String(total(intent.authority))};
}
