// Pure fixed reward identity and canonical messages. No grants or callbacks.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {PublicKey,SystemProgram,Transaction,TransactionInstruction} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID,getAssociatedTokenAddressSync,createAssociatedTokenAccountIdempotentInstruction,createTransferCheckedInstruction} from '@solana/spl-token';
import {SOLANA_GENESIS} from '../solana-network.js';
import {SOL_ASSET_MINT} from '../reward-merkle.js';
import {deriveRouterHeader} from '../protocol-guard.js';
import {rewardDiscriminator} from './reward-rent.mjs';
import {rewardBatchTransaction} from './reward-batch.mjs';
import {bitmapCanonicalRows} from './reward-bitmap-attempt.mjs';
import {expiryObjectHash as hash} from './reward-expiry-attempt.mjs';
import * as payout from './reward-payout-journal.mjs';
import {payoutIntentFields} from './reward-payout-intent-fields.mjs';

const key=v=>new PublicKey(v),asset=v=>key(v==='SOL'?SOL_ASSET_MINT:v),u64=n=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(BigInt(n));return b;},u32=n=>{const b=Buffer.alloc(4);b.writeUInt32LE(n);return b;},i64=n=>{const b=Buffer.alloc(8);b.writeBigInt64LE(BigInt(n));return b;};
const kinds=['payout','bitmap-payout','expiry','cleanup','vault','reserve','cycle','funding-sol','funding-token'];
const phaseOf=kind=>{const match=/^reward-(.+)-v1$/.exec(kind);assert(match&&kinds.includes(match[1]),'Unsupported fixed reward custody adapter.');return match[1];};
const exact=(v,fields)=>assert(v&&typeof v==='object'&&!Array.isArray(v)&&same(Object.keys(v).sort(),fields.slice().sort()),'Exact fixed reward input required.');
const pda=(program,...seeds)=>PublicKey.findProgramAddressSync(seeds,key(program));
function addresses(input,authority){
 const [vault,vaultBump]=pda(input.programId,Buffer.from('reward-vault-v1'),key(authority).toBuffer(),key(input.mint).toBuffer());
 const out={vault,vaultBump,router:deriveRouterHeader(input.programId)};
 if(input.asset!==undefined||input.plan){const coin=input.asset??input.plan.manifest.asset;[out.reserve,out.reserveBump]=pda(input.programId,Buffer.from('reward-reserve-v1'),vault.toBuffer(),asset(coin).toBuffer());}
 if(input.plan)[out.cycle,out.cycleBump]=pda(input.programId,Buffer.from('reward-cycle-v1'),vault.toBuffer(),Buffer.from(input.plan.manifest.cycleId,'hex'));
 return out;
}
function validatedInput(kind,input){
 const phase=phaseOf(kind),extra={payout:['plan','leaf'],'bitmap-payout':['plan','leaves','computeUnits'],expiry:['plan'],cleanup:['plan','leaves'],vault:[],reserve:['asset'],cycle:['plan','bitmap'],'funding-sol':['amount'],'funding-token':['asset','amount','decimals']}[phase];
 exact(input,['cluster','programId','programDataSha256','mint','blockhash','lastValidBlockHeight',...extra]);
 assert(input.cluster==='devnet','Reward custody adapters are Devnet only until independently admitted.');
 for(const field of ['programId','mint','blockhash'])assert.equal(String(key(input[field])),input[field]);
 assert(/^[a-f0-9]{64}$/.test(input.programDataSha256)&&Number.isSafeInteger(input.lastValidBlockHeight)&&input.lastValidBlockHeight>0);
 if(input.plan){const plan=input.plan;assert(plan.kind!=='x','Generic X reward originals remain unavailable; use the dedicated typed wallet flow.');assert.equal(plan.mint,input.mint);assert.equal(plan.cluster,input.cluster);if(plan.genesisHash!==undefined)assert.equal(plan.genesisHash,SOLANA_GENESIS[input.cluster]);assert(Array.isArray(plan.manifest?.leaves)&&plan.manifest.leaves.length>0);if(plan.asset!==undefined)assert.equal(plan.asset,plan.manifest.asset);assert.equal(new Set(plan.manifest.leaves.map(l=>l.recipient)).size,plan.manifest.leaves.length,'Reward manifests retain one leaf per recipient.');}
 if(phase==='cycle')assert(typeof input.bitmap==='boolean');
 if(phase.startsWith('funding'))assert(/^[1-9]\d*$/.test(input.amount)&&BigInt(input.amount)<=0xffffffffffffffffn);
 if(phase==='funding-sol')assert(BigInt(input.amount)<=BigInt(Number.MAX_SAFE_INTEGER));
 if(phase==='funding-token')assert(Number.isInteger(input.decimals)&&input.decimals>=0&&input.decimals<=255);
 return phase;
}
function identityBody(request){
 const {kind,input}=request.adapter,phase=validatedInput(kind,input),base={version:1,phase,cluster:input.cluster,genesisHash:SOLANA_GENESIS[input.cluster],programId:input.programId,programDataSha256:input.programDataSha256,authority:request.authority,mint:input.mint};
 if(input.plan){
  base.plan={...payoutIntentFields(input.plan,null)};delete base.plan.leaf;
  if(phase==='payout')base.leaves=[input.leaf];
  if(phase==='bitmap-payout'||phase==='cleanup')base.leaves=input.leaves;
  if(phase==='cycle'){base.bitmap=input.bitmap;base.manifest=input.plan.manifest;}
 }else for(const name of ['asset','amount','decimals'])if(input[name]!==undefined)base[name]=input[name];
 return{phase,base};
}
export function deriveCustodyRewardIntent({request}){
 const {phase,base}=identityBody(request),intentHash=hash(base),input=request.adapter.input,a=addresses(input,request.authority);
 if(phase==='cycle'){if(input.plan.cycle!==undefined)assert.equal(input.plan.cycle,String(a.cycle),'Reward cycle identity must derive from its actual namespace.');if(input.plan.originalAuthority!==undefined)assert.equal(input.plan.originalAuthority,request.authority,'Historical migration requires its separate fixed adapter.');}
 const cycle=input.plan?.cycle||String(a.cycle||''),outflow=['payout','bitmap-payout','expiry','cleanup'].includes(phase);
 const resourceKey=outflow?`reward-cycle-outflow:v1:${request.generationId}:${input.programId}:${cycle}`:
  `reward-${phase.startsWith('funding')?'funding':phase}:v1:${request.generationId}:${input.programId}:${String(a.vault)}:${phase==='cycle'?cycle:input.asset||'SOL'}`;
 return{family:'reward',intentId:`reward:${phase}:${intentHash}`,intentHash,phase,resourceKey};
}
// Pure message construction; no quote, authority, reservation or signing grant.
export function buildCustodyRewardTransaction({kind,input,authority,before={}}){
 const phase=validatedInput(kind,input),a=addresses(input,authority),operator=key(authority),program=key(input.programId),tx=new Transaction({feePayer:operator,recentBlockhash:input.blockhash});
 const meta=(pubkey,isWritable=false,isSigner=false)=>({pubkey:key(pubkey),isWritable,isSigner});
 const ix=(name,keys,data=Buffer.alloc(0))=>new TransactionInstruction({programId:program,keys,data:Buffer.concat([rewardDiscriminator('global',name),data])});
 if(phase==='payout'){
  assert(typeof payout.buildCanonicalRewardPayoutTransaction==='function','Maintained pure receipt payout canonicalizer unavailable.');
  return payout.buildCanonicalRewardPayoutTransaction({plan:input.plan,leaf:input.leaf,programId:program,currentAuthority:operator,cluster:input.cluster,attempt:{before,blockhash:input.blockhash}});
 }
 if(phase==='bitmap-payout')return rewardBatchTransaction(bitmapCanonicalRows({plan:input.plan,leaves:input.leaves,programId:program,currentAuthority:operator,before}),operator,input.blockhash,input.computeUnits);
 if(phase==='expiry')return tx.add(ix(before.record.receiptMode==='bitmap'?'expire_bitmap_cycle':'expire_reward_cycle',[meta(operator,false,true),meta(before.vault),meta(before.reserve,true),meta(before.cycle,true),meta(a.router)]));
 if(phase==='cleanup'){
  if(before.record.reserved)tx.add(ix('complete_reward_cycle',[meta(operator,false,true),meta(before.vault),meta(before.cycle,true),meta(a.router)]));
  for(const receipt of before.receipts)tx.add(ix('close_reward_payment',[meta(operator,true,true),meta(before.vault),meta(before.cycle),meta(receipt.address,true),meta(a.router)]));return tx;
 }
 if(phase==='vault')return tx.add(ix('initialize_reward_vault',[meta(operator,true,true),meta(input.mint),meta(a.vault,true),meta(a.router),meta(SystemProgram.programId)]));
 if(phase==='reserve')return tx.add(ix('initialize_reward_reserve',[meta(operator,true,true),meta(a.vault),meta(a.reserve,true),meta(a.router),meta(SystemProgram.programId)],asset(input.asset).toBuffer()));
 if(phase==='funding-sol')return tx.add(SystemProgram.transfer({fromPubkey:operator,toPubkey:a.vault,lamports:Number(input.amount)}));
 const token=before.tokenProgram?key(before.tokenProgram):null,mint=asset(input.asset??input.plan?.manifest.asset);
 if(phase==='funding-token'){
  const source=getAssociatedTokenAddressSync(mint,operator,false,token),destination=getAssociatedTokenAddressSync(mint,a.vault,true,token);
  return tx.add(createAssociatedTokenAccountIdempotentInstruction(operator,destination,a.vault,mint,token),createTransferCheckedInstruction(source,mint,destination,operator,BigInt(input.amount),input.decimals,[],token));
 }
 const plan=input.plan,sol=plan.manifest.asset==='SOL',keys=[meta(operator,true,true),meta(a.vault),meta(a.reserve,true),meta(a.cycle,true)];
 if(!sol)keys.push(meta(mint),meta(getAssociatedTokenAddressSync(mint,a.vault,true,token)));
 keys.push(meta(a.router),meta(SystemProgram.programId));
 return tx.add(ix(input.bitmap?(sol?'create_bitmap_cycle':'create_bitmap_cycle_token'):(sol?'create_reward_cycle':'create_reward_cycle_token'),keys,
  Buffer.concat([Buffer.from(plan.manifest.cycleId,'hex'),Buffer.from(plan.manifest.root,'hex'),asset(plan.manifest.asset).toBuffer(),u64(plan.manifest.totalAmount),i64(plan.cutoffAt),i64(plan.payoutAt),u32(plan.manifest.leaves.length)])));
}

export {key as custodyRewardKey,asset as custodyRewardAsset,pda as custodyRewardPda,phaseOf as custodyRewardPhase,addresses as custodyRewardAddresses,exact as custodyRewardExact};
