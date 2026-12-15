// Fixed native reward costs and exact-original terminal readers. These functions
// return facts only; the owned custody journal owns all grants and reservations.
import {finalizedMessageFee} from './finalized-message-fee.mjs';
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {Transaction} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID,NATIVE_MINT,NATIVE_MINT_2022,getAssociatedTokenAddressSync,unpackMint,getAccountLen,getExtensionTypes,getAccountTypeOfMintType,ExtensionType} from '@solana/spl-token';
import bs58 from 'bs58';
import {SOLANA_GENESIS} from '../solana-network.js';
import {verifyRewardProof} from '../reward-merkle.js';
import {parseProtocolGuard,routerHeaderLength} from '../protocol-guard.js';
import {requireDevnetGenerationSourceIdentity,requireDevnetGenerationAdmission} from './devnet-generation-admission.mjs';
import {requireAutomaticRewardStoreIdentity} from './automatic-reward-store.mjs';
import {verifyBonusSnapshotRevision} from './daily-bonus-reconciliation.mjs';
import {dailyBonusManifest} from './daily-bonus.mjs';
import {rewardDiscriminator,bitmapPaid,MAX_BITMAP_LEAVES} from './reward-rent.mjs';
import {bitmapIntentHash,bitmapAccountSnapshot} from './reward-bitmap-attempt.mjs';
import {finalizedBitmapPayoutAttempt} from './reward-bitmap-proof.mjs';
import {readCommittedRewardContext} from './reward-committed-context.mjs';
import {readRewardExpiryContext} from './reward-expiry-context.mjs';
import {expiryObjectHash as hash,expiryDigest,expiryPlanHash,expirySnapshot,finalizedExpiryAttempt,finalizedRewardProgramContext} from './reward-expiry-attempt.mjs';
import * as payout from './reward-payout-journal.mjs';
import {payoutIntentFields} from './reward-payout-intent-fields.mjs';
import {parseReserve} from './reward-account-codec.mjs';
import {findRewardPayout} from './reward-payout-evidence.mjs';

import {buildCustodyRewardTransaction,deriveCustodyRewardIntent,custodyRewardKey as key,custodyRewardAsset as asset,custodyRewardPda as pda,custodyRewardPhase as phaseOf,custodyRewardAddresses as addresses,custodyRewardExact as exact} from './custody-native-reward-builders.mjs';
export {buildCustodyRewardTransaction,deriveCustodyRewardIntent} from './custody-native-reward-builders.mjs';

const safe=v=>Number.isSafeInteger(v)&&v>=0;
const detached=v=>JSON.parse(JSON.stringify(v));
const snap=a=>a?{owner:String(a.owner),executable:a.executable,lamports:a.lamports,dataBase64:Buffer.from(a.data).toString('base64')}:null;

async function ownedRewardPlan(context,request){
 if(!context.generation||!request.adapter.input.plan)return null;
 const owner=requireDevnetGenerationAdmission(context.generation),store=owner.rewardStore,input=request.adapter.input,phase=phaseOf(request.adapter.kind);requireAutomaticRewardStoreIdentity(store);context.generation.assertStoreBindings({store:context.store,rewardStore:store});
 const ledger=await store.read(),matches=[];
 for(const row of Object.values(ledger.schedules||{}))if(row.mint===input.mint&&row.manifest?.cycleId===input.plan.manifest.cycleId)matches.push({row,snapshotHash:null});
 for(const record of Object.values(ledger.dailyBonusSnapshots||{})){
  if(record.status!=='snapshotted'||!record.snapshot?.sources?.some(s=>s.mint===input.mint))continue;
  for(const source of record.snapshot.sources){const saved=record.payouts?.[source.collectionSignature];if(source.mint!==input.mint||saved?.manifest?.cycleId!==input.plan.manifest.cycleId)continue;
   verifyBonusSnapshotRevision(record);assert(same(dailyBonusManifest(record.snapshot,source),saved.manifest),'Owned Daily payout differs from its immutable evidence allocation.');
   matches.push({row:{cluster:record.snapshot.cluster||'devnet',mint:source.mint,manifest:saved.manifest,cutoffAt:record.snapshot.end,payoutAt:saved.payoutAt??record.snapshot.end,cycle:saved.cycle,receiptMode:saved.receiptMode,kind:'bonus'},snapshotHash:record.snapshot.hash});
  }
 }
 assert.equal(matches.length,1,'Exactly one actual owned saved reward plan is required.');const {row,snapshotHash}=matches[0];
 assert(['holder','creator','community','operations','bonus'].includes(row.kind)&&row.xClaim===undefined&&row.feePayerMode===undefined,'Actual saved X reward wallet policy cannot be relabeled as ordinary authority work.');
 if(input.plan.kind!==undefined)assert.equal(input.plan.kind,row.kind,'Caller reward policy differs from its actual saved kind.');assert(input.plan.xClaim===undefined&&input.plan.feePayerMode===undefined,'Wallet policy requires its dedicated typed adapter.');
 const tuple=p=>{const value=payoutIntentFields(p,null);if(phase==='cycle'){value.cycle=String(addresses(input,request.authority).cycle);value.receiptMode=input.bitmap?'bitmap':'legacy';value.originalAuthority=request.authority;}return value;};
 assert(same(tuple(row),tuple(input.plan))&&same(row.manifest,input.plan.manifest),'Actual owned immutable reward plan differs from caller input.');
 context.generation.assertStoreBindings({store:context.store,rewardStore:store});return hash({intent:tuple(row),manifest:row.manifest,kind:row.kind,snapshotHash});
}
async function readAccounts(connection,names,minimumSlot=1){
 const unique=[...new Set(names.map(String))],read=await connection.getMultipleAccountsInfoAndContext(unique.map(key),{commitment:'finalized',minContextSlot:minimumSlot});
 assert(Number.isSafeInteger(read?.context?.slot)&&read.context.slot>=minimumSlot&&read.value?.length===unique.length,'Coherent native reward accounts required.');
 const accounts=Object.fromEntries(unique.map((name,n)=>[name,read.value[n]?{...read.value[n],data:Buffer.from(read.value[n].data)}:null]));
 for(const value of Object.values(accounts))if(value)assert(safe(value.lamports)&&typeof value.executable==='boolean');
 return{slot:read.context.slot,accounts};
}
function vaultValid(info,input,authority,a){
 assert(info&&String(info.owner)===input.programId&&info.executable===false&&info.data.length===73&&info.data.subarray(0,8).equals(rewardDiscriminator('account','RewardVault'))&&info.data.subarray(8,40).equals(key(authority).toBuffer())&&info.data.subarray(40,72).equals(key(input.mint).toBuffer())&&info.data[72]===a.vaultBump,'Native reward vault namespace differs.');
}
function reserveValid(info,input,a){const parsed=parseReserve(info);assert(info&&String(info.owner)===input.programId&&info.executable===false&&parsed?.vault===String(a.vault)&&parsed.asset===String(asset(input.asset??input.plan.manifest.asset))&&parsed.bump===a.reserveBump,'Native reward reserve namespace differs.');return parsed;}
function leafValid(plan,leaf){assert(leaf&&same(leaf,plan.manifest.leaves[leaf.index])&&leaf.proof.length<=32&&verifyRewardProof({cycleId:plan.manifest.cycleId,asset:plan.manifest.asset,...leaf,root:plan.manifest.root}),'Exact native committed reward leaf required.');}
async function tokenFacts(connection,mint,minimumSlot){
 const read=await readAccounts(connection,[mint],minimumSlot),info=read.accounts[String(mint)];assert(info&&[String(TOKEN_PROGRAM_ID),String(TOKEN_2022_PROGRAM_ID)].includes(String(info.owner))&&info.executable===false,'Supported finalized reward mint required.');
 const parsed=unpackMint(key(mint),info,info.owner),extensions=getExtensionTypes(parsed.tlvData).map(getAccountTypeOfMintType).filter(t=>t!==ExtensionType.Uninitialized);
 if(String(info.owner)===String(TOKEN_2022_PROGRAM_ID))extensions.push(ExtensionType.ImmutableOwner);
 return{...read,tokenProgram:String(info.owner),space:getAccountLen([...new Set(extensions)]),decimals:parsed.decimals};
}
function tokenAccount(info,mint,owner,tokenProgram,minimum=0n){
 assert(info&&String(info.owner)===tokenProgram&&info.executable===false&&info.data.length>=165&&info.data.subarray(0,32).equals(key(mint).toBuffer())&&info.data.subarray(32,64).equals(key(owner).toBuffer())&&info.data[108]===1&&info.data.readBigUInt64LE(64)>=minimum,'Native reward token account mint, owner, state or balance differs.');
 return info.data.readBigUInt64LE(64);
}
async function nativeBefore(context,request){
 const input=request.adapter.input,phase=phaseOf(request.adapter.kind),connection=context.connection,authority=request.authority,a=addresses(input,authority),before={slot:1},rents=[],nativeTransfers=[];
 const addRent=(address,kind,space)=>rents.push({address:String(address),payer:authority,kind,space});
 if(['payout','bitmap-payout','expiry','cleanup'].includes(phase)){
  const options={connection,programId:input.programId,currentAuthority:authority,plan:input.plan,cluster:input.cluster,expectedProgramDataSha256:input.programDataSha256};
  if(phase==='expiry')Object.assign(before,expirySnapshot(await readRewardExpiryContext(options)));
  else if(phase==='cleanup'){
   const c=await readCommittedRewardContext({...options,readOnlyRecovery:true});assert(!c.legacy&&c.record.receiptMode==='legacy'&&c.record.distributedAmount===c.record.totalAmount,'Cleanup needs the exact fully paid legacy cycle.');
   assert(input.leaves.length>0&&input.leaves.length<=4&&new Set(input.leaves.map(l=>l.index)).size===input.leaves.length);
   Object.assign(before,{slot:c.slot,cycle:String(c.cycle),vault:String(c.vault),reserve:String(c.reserve),originalAuthority:String(c.originalAuthority),record:c.record,cycleInfo:snap(c.cycleInfo),vaultInfo:snap(c.vaultInfo),reserveInfo:snap(c.reserveInfo),receipts:[]});
   for(const leaf of input.plan.manifest.leaves){leafValid(input.plan,leaf);const payment=pda(input.programId,Buffer.from('reward-payment-v1'),c.cycle.toBuffer(),key(leaf.recipient).toBuffer())[0],proof=await findRewardPayout(connection,{program:key(input.programId),cycle:c.cycle,vault:c.vault,manifest:input.plan.manifest,leaf,bitmap:false,payment},input.plan.payments?.[leaf.recipient]?.signature);assert(proof.feePayer===authority,'Only exact app-sponsored original receipts may be reclaimed.');}
   for(const leaf of input.leaves){leafValid(input.plan,leaf);const payment=pda(input.programId,Buffer.from('reward-payment-v1'),c.cycle.toBuffer(),key(leaf.recipient).toBuffer())[0],read=await readAccounts(connection,[payment],before.slot),info=read.accounts[String(payment)];before.slot=read.slot;
    assert(info&&String(info.owner)===input.programId&&info.executable===false&&info.data.length===100&&info.data.subarray(0,8).equals(rewardDiscriminator('account','RewardPayment'))&&info.data.subarray(8,40).equals(c.cycle.toBuffer())&&info.data.subarray(40,72).equals(key(leaf.recipient).toBuffer())&&info.data.readBigUInt64LE(72)===BigInt(leaf.amount)&&info.data.readUInt32LE(80)===leaf.index,'Cleanup receipt differs from its immutable native leaf.');before.receipts.push({address:String(payment),leaf:detached(leaf),account:snap(info)});
   }
  }
  else{
   const c=await readCommittedRewardContext({...options,...(phase==='payout'?{recipient:input.leaf.recipient}:{})});
   assert(!c.legacy&&c.record.reserved,'A closed or unreserved cycle cannot receive another original.');
   Object.assign(before,{vault:String(c.vault),reserve:String(c.reserve),payment:c.payment?String(c.payment):null,originalAuthority:String(c.originalAuthority),slot:c.slot,cycleInfo:bitmapAccountSnapshot(c.cycleInfo),reserveInfo:bitmapAccountSnapshot(c.reserveInfo),vaultInfo:bitmapAccountSnapshot(c.vaultInfo),tokenProgram:null});
   if(phase==='payout'){leafValid(input.plan,input.leaf);assert(c.record.receiptMode==='legacy'&&!c.paymentInfo,'Receipt payout needs its exact unpaid commitment.');addRent(c.payment,'payment',100);}
   else{assert(c.record.receiptMode==='bitmap'&&input.leaves.length>0&&input.leaves.length<=4&&new Set(input.leaves.map(l=>l.recipient)).size===input.leaves.length);for(const leaf of input.leaves){leafValid(input.plan,leaf);assert(leaf.recipient!==authority&&!bitmapPaid(c.record.bitmap,leaf.index),'Bitmap leaf already paid or requires the receipt self-payment path.');}}
   if(input.plan.manifest.asset!=='SOL'){
    const token=await tokenFacts(connection,input.plan.manifest.asset,before.slot);before.slot=token.slot;before.tokenProgram=token.tokenProgram;
    const leaves=phase==='payout'?[input.leaf]:input.leaves,destinations=leaves.map(l=>getAssociatedTokenAddressSync(key(input.plan.manifest.asset),key(l.recipient),true,key(token.tokenProgram)));
    const source=getAssociatedTokenAddressSync(key(input.plan.manifest.asset),key(before.vault),true,key(token.tokenProgram)),read=await readAccounts(connection,[source,...destinations],before.slot);before.slot=read.slot;before.tokenAccounts=Object.fromEntries(Object.entries(read.accounts).map(([k,v])=>[k,snap(v)]));tokenAccount(read.accounts[String(source)],input.plan.manifest.asset,before.vault,token.tokenProgram,leaves.reduce((n,l)=>n+BigInt(l.amount),0n));
    for(let n=0;n<destinations.length;n++){const dest=destinations[n],old=read.accounts[String(dest)];if(old)tokenAccount(old,input.plan.manifest.asset,leaves[n].recipient,token.tokenProgram);else addRent(dest,'destination-ata',token.space);}
   }
  }
 }else{
  const names=[a.router,a.vault,...(a.reserve?[a.reserve]:[]),...(a.cycle?[a.cycle]:[])],read=await readAccounts(connection,names);before.slot=read.slot;before.accounts=Object.fromEntries(Object.entries(read.accounts).map(([k,v])=>[k,snap(v)]));
  const router=read.accounts[String(a.router)];assert(router&&String(router.owner)===input.programId&&router.executable===false&&router.data.length===routerHeaderLength(input.cluster)&&router.data.subarray(0,8).toString()==='FUNDFEE1'&&router.data.subarray(41,73).equals(key(authority).toBuffer())&&!parseProtocolGuard(router.data)?.paused,'Current reward router authority differs or is paused.');
  if(phase==='vault'){assert(!read.accounts[String(a.vault)],'Existing reward vault is proof-only; no new initialization original.');addRent(a.vault,'vault',73);}
  else{
   vaultValid(read.accounts[String(a.vault)],input,authority,a);
   if(phase==='reserve'){assert(!read.accounts[String(a.reserve)],'Existing reserve cannot be initialized again.');addRent(a.reserve,'reserve',81);}
   if(phase==='cycle'){
    const liability=reserveValid(read.accounts[String(a.reserve)],input,a),plan=input.plan;assert(!read.accounts[String(a.cycle)]&&!plan.cycleSignature&&!Object.keys(plan.payments||{}).length&&!['paid','expired','distributing'].includes(plan.status),'Existing or possibly committed reward cycle cannot acquire another original.');
    assert(Number.isSafeInteger(plan.cutoffAt)&&plan.cutoffAt>0&&Number.isSafeInteger(plan.payoutAt)&&plan.payoutAt>=plan.cutoffAt&&/^[a-f0-9]{64}$/.test(plan.manifest.cycleId)&&/^[a-f0-9]{64}$/.test(plan.manifest.root)&&/^[1-9]\d*$/.test(plan.manifest.totalAmount)&&BigInt(plan.manifest.totalAmount)<=0xffffffffffffffffn);
    for(const leaf of plan.manifest.leaves)leafValid(plan,leaf);assert.equal(plan.manifest.leaves.reduce((n,l)=>n+BigInt(l.amount),0n),BigInt(plan.manifest.totalAmount));
    assert(!input.bitmap||plan.manifest.leaves.length<=MAX_BITMAP_LEAVES);const size=input.bitmap?178+Math.ceil(plan.manifest.leaves.length/8):174;addRent(a.cycle,'cycle',size);
    if(plan.manifest.asset==='SOL'){const balance=read.accounts[String(a.vault)].lamports;assert(BigInt(balance)>=BigInt(liability.outstanding)+BigInt(plan.manifest.totalAmount),'Reward vault cannot cover its additional liability.');}
   }
   if(phase==='funding-sol')nativeTransfers.push({source:authority,destination:String(a.vault),lamports:input.amount});
   const tokenAsset=phase==='funding-token'?input.asset:phase==='cycle'&&input.plan.manifest.asset!=='SOL'?input.plan.manifest.asset:null;
   if(tokenAsset){const token=await tokenFacts(connection,tokenAsset,before.slot);before.slot=token.slot;before.tokenProgram=token.tokenProgram;
    const destination=getAssociatedTokenAddressSync(key(tokenAsset),a.vault,true,key(token.tokenProgram)),names=[destination,...(phase==='funding-token'?[getAssociatedTokenAddressSync(key(tokenAsset),key(authority),false,key(token.tokenProgram))]:[])],tokens=await readAccounts(connection,names,before.slot);before.slot=tokens.slot;before.tokenAccounts=Object.fromEntries(Object.entries(tokens.accounts).map(([k,v])=>[k,snap(v)]));
    if(phase==='funding-token'){assert.equal(token.decimals,input.decimals);tokenAccount(tokens.accounts[String(names[1])],tokenAsset,authority,token.tokenProgram,BigInt(input.amount));if(!tokens.accounts[String(destination)])addRent(destination,'vault-ata',token.space);else tokenAccount(tokens.accounts[String(destination)],tokenAsset,a.vault,token.tokenProgram);}
    else{const amount=tokenAccount(tokens.accounts[String(destination)],tokenAsset,a.vault,token.tokenProgram);assert(amount>=BigInt(parseReserve(read.accounts[String(a.reserve)]).outstanding)+BigInt(input.plan.manifest.totalAmount),'Token reserve cannot cover the new reward cycle.');}
   }
  }
 }
 for(const item of rents){const value=await connection.getMinimumBalanceForRentExemption(item.space,'finalized');assert(safe(value)&&value>0);item.lamports=String(value);}
 return{before,rents,nativeTransfers};
}
export async function verifyCustodyRewardQuote({context,request,wire}){
 exact(request.adapter,['kind','input']);const input=request.adapter.input,derived=deriveCustodyRewardIntent({request}),phase=derived.phase,authority=request.authority,connection=context.connection;
 if(context.generation&&phase.startsWith('funding'))throw Object.assign(Error('Active reward funding requires its actual owned native V3 allocation producer; an amount or funding label is insufficient.'),{status:503,code:'CUSTODY_REWARD_FUNDING_PROVENANCE_UNSUPPORTED'});
 for(const[name,value]of Object.entries(derived))assert.equal(request[name],value,'Reward custody identity cannot be supplied as a caller label.');
 assert.equal(request.genesisHash,SOLANA_GENESIS[input.cluster]);assert.equal(await connection.getGenesisHash(),request.genesisHash);assert.equal(String(key(authority)),authority);
 assert(request.sources?.length===1&&request.sources[0].kind==='protected-v3-launch'&&request.sources[0].mint===input.mint,'Reward source is its managed mint, never its payout asset.');
 const receiving=['payout','bitmap-payout'].includes(phase)?(phase==='payout'?[input.leaf]:input.leaves).map(l=>l.recipient):[];assert.deepEqual(request.receivingWallets,receiving,'Reward receiving wallets changed.');
 let managed=null;if(context.generation){assert.equal(request.generationId,context.binding.generationId);assert.equal(request.generationIdentityDigest,context.binding.generationIdentityDigest);for(const[name,value]of Object.entries({programId:input.programId,programDataSha256:input.programDataSha256,authority}))assert.equal(context.policy.generation.deployment[name],value);await context.generation.assertReleaseCurrent();managed=await context.generation.inspectSource({source:{kind:'protected-v3-launch',mint:input.mint}});const scope=requireDevnetGenerationSourceIdentity(managed);assert(scope.generation===context.generation&&scope.sourceHash===request.sources[0].sourceHash);}
 const ownedPlanHash=await ownedRewardPlan(context,request),native=await nativeBefore(context,request),before=native.before,expected=buildCustodyRewardTransaction({kind:request.adapter.kind,input,authority,before});
 assert(wire.message.equals(expected.serializeMessage()),'Exact canonical reward message, accounts, flags and compute policy required.');assert.deepEqual(wire.requiredSigners,[authority]);assert(!wire.signatures.some(s=>s.publicKey===authority),'Reward authority signing must follow its durable reservation.');
 assert(Buffer.from(request.transactionBase64,'base64').equals(wire.raw)&&wire.raw.length<=1232);
 const code=await finalizedRewardProgramContext({connection,cluster:input.cluster,programId:input.programId,expectedProgramDataSha256:input.programDataSha256,transactionSlot:before.slot});
 const fee=await finalizedMessageFee(connection,expected.compileMessage(),Math.max(before.slot,code.programDataContextSlot));assert(Number.isSafeInteger(fee?.context?.slot)&&fee.context.slot>=before.slot&&fee.context.slot>=code.programDataContextSlot&&safe(fee.value)&&fee.value>0);
 const [valid,height]=await Promise.all([connection.isBlockhashValid(input.blockhash,{commitment:'finalized',minContextSlot:fee.context.slot}),connection.getBlockHeight({commitment:'finalized',minContextSlot:fee.context.slot})]);assert(valid?.value===true&&Number.isSafeInteger(valid.context?.slot)&&valid.context.slot>=fee.context.slot&&safe(height)&&height<=input.lastValidBlockHeight,'Exact reward original lifetime unavailable.');
 const rent=native.rents.reduce((n,r)=>n+BigInt(r.lamports),0n),principal=native.nativeTransfers.reduce((n,r)=>n+BigInt(r.lamports),0n);
 before.feeLamports=fee.value;before.receiptRentLamports=Number(native.rents.find(r=>r.kind==='payment')?.lamports||0);before.tokenRentLamports=Number(native.rents.find(r=>r.kind==='destination-ata')?.lamports||0);
 const quote={version:1,phase,intentHash:derived.intentHash,beforeHash:hash(before),feePayer:authority,networkFeeLamports:String(fee.value),priorityFeeLamports:'0',walletRentLamports:'0',authorityRentLamports:String(rent),authorityFloorLamports:'3000000000',rentItems:native.rents,maximumWalletDebitLamports:'0',maximumAuthorityDebitLamports:String(BigInt(fee.value)+rent+principal),...(native.nativeTransfers.length?{nativeTransfers:native.nativeTransfers}:{})};
 const paymentAlias=l=>`reward-payment:v1:${input.programId}:${input.plan.cycle}:${l.index}:${l.recipient}:${l.amount}`;
 const a=addresses(input,authority),economicAliases=['payout','bitmap-payout'].includes(phase)?(phase==='payout'?[input.leaf]:input.leaves).map(paymentAlias):phase==='cleanup'?input.leaves.map(l=>`reward-close:v1:${paymentAlias(l)}`):phase==='expiry'?[`reward-expiry:v1:${input.programId}:${input.plan.cycle}`]:['vault','reserve','cycle'].includes(phase)?[`reward-initialize:v1:${input.programId}:${String(a[phase])}`]:[];
 if(context.generation){assert.equal(await ownedRewardPlan(context,request),ownedPlanHash,'Actual saved reward policy changed during native quoting.');await context.generation.assertReleaseCurrent();}
 return{...derived,quote,source:{version:1,financialAdmission:false,managed,ownedPlanHash,programId:input.programId,programDataSha256:input.programDataSha256,rewardBefore:before},minimumSlot:Math.max(valid.context.slot,fee.context.slot,code.programDataContextSlot),policy:{authorityFloorLamports:'3000000000',authorityFloorComparison:'gte',developerRollingCapLamports:null,resourceMode:['payout','bitmap-payout'].includes(phase)?'shared':'exclusive'},resolvedAccountKeys:expected.compileMessage().accountKeys.map(String),economicAliases,...(phase==='cleanup'?{requiredArchiveAliases:input.leaves.map(paymentAlias)}:{})};
}
async function setupTerminal(context,descriptor,before,tx){
 const {request,original}=descriptor,input=request.adapter.input,phase=phaseOf(request.adapter.kind),quote=descriptor.quote.quote,connection=context.connection,a=addresses(input,request.authority);
 assert(buildCustodyRewardTransaction({kind:request.adapter.kind,input,authority:request.authority,before}).serializeMessage().equals(tx.serializeMessage()),'Native reward setup original changed.');
 assert.equal(await connection.getGenesisHash(),request.genesisHash);
 const [statuses,native]=await Promise.all([connection.getSignatureStatuses([original.signature],{searchTransactionHistory:true}),connection.getTransaction(original.signature,{commitment:'finalized',maxSupportedTransactionVersion:1})]),status=statuses?.value?.[0];
 assert(native&&Number.isSafeInteger(native.slot)&&native.slot>=before.slot&&status?.slot===native.slot&&status.confirmationStatus==='finalized'&&status.err===null&&Number.isSafeInteger(statuses.context?.slot)&&statuses.context.slot>=native.slot&&native.meta?.err===null&&same(native.transaction.signatures,[original.signature])&&Buffer.from(native.transaction.message.serialize()).equals(tx.serializeMessage()),'Exact finalized setup original required.');
 const names=tx.compileMessage().accountKeys.map(String),pre=native.meta.preBalances,post=native.meta.postBalances,fee=native.meta.fee;
 assert(pre?.length===names.length&&post?.length===names.length&&pre.every(safe)&&post.every(safe)&&safe(fee)&&String(fee)===quote.networkFeeLamports&&pre.reduce((n,v,i)=>n+BigInt(v)-BigInt(post[i]),0n)===BigInt(fee),'Native setup accounting inventory differs.');
 const changes=new Map(names.map(n=>[n,0n])),add=(name,delta)=>{name=String(name);assert(changes.has(name),'Native reward account missing.');changes.set(name,changes.get(name)+delta);};add(request.authority,-BigInt(fee));
 for(const r of quote.rentItems){const n=names.indexOf(r.address);assert(n>=0);const ata=r.kind==='vault-ata',deposit=ata&&pre[n]>0?0n:BigInt(r.lamports);assert(ata||pre[n]===0,'Setup target existed before this exact original.');if(ata&&pre[n]>0)assert(BigInt(pre[n])>=BigInt(r.lamports),'Existing funding ATA is not rent exempt.');add(r.address,deposit);add(r.payer,-deposit);}
 for(const transfer of quote.nativeTransfers||[]){add(transfer.source,-BigInt(transfer.lamports));add(transfer.destination,BigInt(transfer.lamports));}
 if(phase==='cleanup')for(const receipt of before.receipts){const n=names.indexOf(receipt.address);assert(n>=0&&pre[n]>0&&post[n]===0,'Cleanup must close its exact paid receipt.');add(receipt.address,-BigInt(pre[n]));add(request.authority,BigInt(pre[n]));}
 if(phase==='funding-token'){
  const mint=key(input.asset),source=getAssociatedTokenAddressSync(mint,key(request.authority),false,key(before.tokenProgram)),destination=getAssociatedTokenAddressSync(mint,a.vault,true,key(before.tokenProgram));
  const amount=(rows,address,owner,required)=>{const n=names.indexOf(String(address)),found=(rows||[]).filter(r=>r.accountIndex===n);assert(found.length<=1&&(!required||found.length===1));if(!found.length)return 0n;const row=found[0];assert(row.mint===input.asset&&row.owner===String(owner)&&row.programId===before.tokenProgram&&row.uiTokenAmount?.decimals===input.decimals&&/^(0|[1-9]\d*)$/.test(row.uiTokenAmount.amount));return BigInt(row.uiTokenAmount.amount);};
  const sourceBefore=amount(native.meta.preTokenBalances,source,request.authority,true),sourceAfter=amount(native.meta.postTokenBalances,source,request.authority,true),destBefore=amount(native.meta.preTokenBalances,destination,a.vault,false),destAfter=amount(native.meta.postTokenBalances,destination,a.vault,true),gross=BigInt(input.amount),net=destAfter-destBefore;
  assert(sourceBefore-sourceAfter===gross&&net>0n&&net<=gross,'Token funding lacks exact gross debit and positive bounded net credit.');
  for(const rows of [native.meta.preTokenBalances||[],native.meta.postTokenBalances||[]])for(const row of rows)assert([String(source),String(destination)].includes(names[row.accountIndex]),'Unrelated token movement in funding original.');
  if([String(NATIVE_MINT),String(NATIVE_MINT_2022)].includes(input.asset)){assert(net===gross);add(source,-gross);add(destination,gross);}
 }
 for(let n=0;n<names.length;n++)assert(BigInt(post[n])-BigInt(pre[n])===changes.get(names[n]),'Unrelated native movement or wrong reward expense payer.');
 assert(BigInt(post[names.indexOf(request.authority)])>=3000000000n,'Reward authority floor was consumed.');
 const program=await finalizedRewardProgramContext({connection,cluster:input.cluster,programId:input.programId,expectedProgramDataSha256:input.programDataSha256,transactionSlot:native.slot});
 if(phase==='cleanup'){
  const after=await readCommittedRewardContext({connection,programId:input.programId,currentAuthority:request.authority,plan:input.plan,cluster:input.cluster,expectedProgramDataSha256:input.programDataSha256,readOnlyRecovery:true}),closed=await readAccounts(connection,before.receipts.map(r=>r.address),Math.max(after.slot,program.programDataContextSlot)),expected=Buffer.from(before.cycleInfo.dataBase64,'base64');expected[173]=0;
  assert(!after.record.reserved&&after.record.distributedAmount===after.record.totalAmount&&after.slot>=program.programDataContextSlot&&expected.equals(after.cycleInfo.data)&&Buffer.from(before.vaultInfo.dataBase64,'base64').equals(after.vaultInfo.data)&&Object.values(closed.accounts).every(a=>a===null),'Cleanup must retain its exact closed cycle and retire each selected receipt.');
  return{signature:original.signature,transactionSlot:native.slot,programDataContextSlot:program.programDataContextSlot,accountContextSlot:closed.slot,nativeRewardOriginalVerified:true,feeLamports:String(fee),closed:before.receipts.map(r=>r.address)};
 }
 const after=await readAccounts(connection,[a.vault,...(a.reserve?[a.reserve]:[]),...(a.cycle?[a.cycle]:[])],program.programDataContextSlot);
 vaultValid(after.accounts[String(a.vault)],input,request.authority,a);
 if(phase==='reserve'||phase==='cycle')reserveValid(after.accounts[String(a.reserve)],input,a);
 if(phase==='cycle'){
  const committed=await readCommittedRewardContext({connection,programId:input.programId,currentAuthority:request.authority,plan:input.plan,cluster:input.cluster,expectedProgramDataSha256:input.programDataSha256,readOnlyRecovery:true});assert(committed.slot>=program.programDataContextSlot&&committed.record.receiptMode===(input.bitmap?'bitmap':'legacy'));
 }
 return{signature:original.signature,transactionSlot:native.slot,programDataContextSlot:program.programDataContextSlot,accountContextSlot:after.slot,nativeRewardOriginalVerified:true,feeLamports:String(fee)};
}
export async function verifyCustodyRewardTerminal({context,descriptor}){
 try{
  const request=descriptor.request,input=request.adapter.input,phase=phaseOf(request.adapter.kind),original=descriptor.original,before=descriptor.quote.nativeSource.rewardBefore;
  const derived=deriveCustodyRewardIntent({request});for(const[name,value]of Object.entries(derived))assert.equal(request[name],value);
  const tx=Transaction.from(Buffer.from(original.transactionBase64,'base64'));assert(tx.verifySignatures()&&tx.signatures.length===1&&String(tx.signatures[0].publicKey)===request.authority&&bs58.encode(tx.signature)===original.signature&&expiryDigest(tx.serializeMessage())===descriptor.messageHash&&hash(before)===descriptor.quote.quote.beforeHash);
  // The fixed verifier and expense projection consume one detached native
  // transaction observation. A later RPC payload cannot substitute its balances.
  const observed=await context.connection.getTransaction(original.signature,{commitment:'finalized',maxSupportedTransactionVersion:1});assert(observed&&Buffer.from(observed.transaction.message.serialize()).equals(tx.serializeMessage()));
  const native={...observed,transaction:{...observed.transaction,signatures:[...observed.transaction.signatures],message:tx.compileMessage()},meta:structuredClone(observed.meta)};
  const connection=new Proxy(context.connection,{get(target,name){if(name==='getTransaction')return async signature=>signature===original.signature?native:target.getTransaction(signature,{commitment:'finalized',maxSupportedTransactionVersion:1});const value=Reflect.get(target,name,target);return typeof value==='function'?value.bind(target):value;}});
  const options={connection,programId:input.programId,currentAuthority:request.authority,cluster:input.cluster,expectedProgramDataSha256:input.programDataSha256,plan:input.plan};
  const attempt={version:1,state:'prepared',cluster:input.cluster,genesisHash:request.genesisHash,programId:input.programId,programDataSha256:input.programDataSha256,before,snapshotHash:hash(before),signature:original.signature,transactionBase64:original.transactionBase64,messageHash:descriptor.messageHash,blockhash:input.blockhash,lastValidBlockHeight:input.lastValidBlockHeight};
  let proof;if(phase==='payout'){attempt.intentHash=payout.payoutIntentHash(input.plan,input.leaf);proof=await payout.finalizedPayoutAttempt({...options,leaf:input.leaf,attempt});}
  else if(phase==='bitmap-payout'){Object.assign(attempt,{mode:'bitmap',leaves:input.leaves,intentHash:bitmapIntentHash(input.plan,input.leaves),computeUnits:input.computeUnits});const proofs=await finalizedBitmapPayoutAttempt({...options,attempt});assert(proofs&&input.leaves.every(l=>proofs[l.recipient]));proof=proofs[input.leaves[0].recipient];}
  else if(phase==='expiry'){attempt.planHash=expiryPlanHash(input.plan);proof=await finalizedExpiryAttempt({...options,attempt});}
  else proof=await setupTerminal({...context,connection},descriptor,before,tx);
  assert(proof&&proof.signature===original.signature&&proof.transactionSlot>=before.slot);
  assert(native.meta?.err===null&&native.slot===proof.transactionSlot&&String(native.meta.fee)===descriptor.quote.quote.networkFeeLamports&&same(native.transaction.signatures,[original.signature]));
  const pre=native.meta.preBalances[0],post=native.meta.postBalances[0];assert(safe(pre)&&safe(post)&&BigInt(post)>=3000000000n&&BigInt(Math.max(0,pre-post))<=BigInt(descriptor.quote.quote.maximumAuthorityDebitLamports));
  return{outcome:'succeeded',transactionSlot:proof.transactionSlot,programDataContextSlot:proof.programDataContextSlot,accountContextSlot:proof.accountContextSlot,actualAuthorityDebitLamports:String(Math.max(0,pre-post)),actualWalletDebitLamports:'0',nativeEvidence:detached(proof)};
 }catch{return null;}
}
