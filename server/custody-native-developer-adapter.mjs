// Fixed developer release facts. No supplied callbacks or capability grants.
import {finalizedMessageFee} from './finalized-message-fee.mjs';
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {PublicKey,TransactionMessage,VersionedTransaction} from '@solana/web3.js';
import {TOKEN_2022_PROGRAM_ID,unpackAccount,unpackMint,getExtensionTypes,getAccountTypeOfMintType,getAccountLen,ExtensionType} from '@solana/spl-token';
import {developerLockProgramId,developerLockAddresses,decodeDeveloperTokenLock,developerReleaseInstructions} from '../developer-token-lock.js';
import {verifyDeveloperRelease} from '../developer-token-release.js';
import {requireDevnetGenerationAdmission} from './devnet-generation-admission.mjs';
import {inspectStandardDeveloperRelease} from './custody-developer-release.mjs';
import {pairedClaimExact as exact,pairedClaimDigest as hash} from './paired-claim-intent.mjs';
import {finalizedRewardProgramContext} from './reward-expiry-attempt.mjs';
const key=v=>new PublicKey(v),safe=n=>Number.isSafeInteger(n)&&n>=0;
const snapshot=a=>a?{owner:String(a.owner),executable:a.executable,lamports:String(a.lamports),dataBase64:Buffer.from(a.data).toString('base64')}:null;
function validate(input){
 exact(input,['intent','blockhash','lastValidBlockHeight']);const i=input.intent;exact(i,['cluster','programId','mint','creator','payer','amount','unlockAt','approvedHash']);
 assert(i.cluster==='devnet'&&developerLockProgramId(i.programId)===i.programId&&/^[a-f0-9]{64}$/.test(i.approvedHash)&&/^[1-9]\d*$/.test(i.amount)&&BigInt(i.amount)<=0xffffffffffffffffn&&Number.isSafeInteger(i.unlockAt)&&i.unlockAt>0);
 for(const f of ['programId','mint','creator','payer'])assert.equal(String(key(i[f])),i[f]);assert.equal(String(key(input.blockhash)),input.blockhash);assert(Number.isSafeInteger(input.lastValidBlockHeight)&&input.lastValidBlockHeight>0);return i;
}
export function deriveCustodyDeveloperIntent({request}){const i=validate(request.adapter.input);return{family:'developer',intentId:`${i.programId}:${i.mint}`,intentHash:hash(i),phase:'release',resourceKey:`developer-release:v1:${i.programId}:${i.mint}`};}
export function buildCustodyDeveloperTransaction(input){const i=validate(input);return new VersionedTransaction(new TransactionMessage({payerKey:key(i.payer),recentBlockhash:input.blockhash,instructions:developerReleaseInstructions({mint:i.mint,creator:i.creator,payer:i.payer,programId:i.programId})}).compileToV0Message());}
function token(address,info,mint,owner){
 assert(info&&!info.executable&&safe(info.lamports),'Actual developer token account required.');const account=unpackAccount(address,info,TOKEN_2022_PROGRAM_ID);
 assert(account.isInitialized&&!account.isFrozen&&account.mint.equals(key(mint))&&account.owner.equals(key(owner))&&!account.delegate&&!account.closeAuthority&&!account.isNative,'Developer escrow token custody differs.');
 assert(getExtensionTypes(account.tlvData).every(t=>t===ExtensionType.ImmutableOwner),'Unknown developer token account extension.');return account;
}
export async function verifyCustodyDeveloperQuote({context,request,wire}){
 exact(request.adapter,['kind','input']);assert.equal(request.adapter.kind,'developer-release-v1');const input=request.adapter.input,i=validate(input),derived=deriveCustodyDeveloperIntent({request});for(const[k,v]of Object.entries(derived))assert.equal(request[k],v,'Fixed developer economic identity differs.');
 assert.equal(request.authority,i.payer);assert.equal(request.genesisHash,'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG');assert.equal(await context.connection.getGenesisHash(),request.genesisHash);assert.deepEqual(request.receivingWallets,[i.creator]);assert(request.sources?.length===1&&request.sources[0].kind==='protected-v3-launch'&&request.sources[0].mint===i.mint);
 const expected=buildCustodyDeveloperTransaction(input);assert(wire.message.equals(Buffer.from(expected.message.serialize()))&&same(wire.requiredSigners,[i.payer])&&wire.signatures.length===0,'Exact unsigned developer release message required.');
 let managed=null;
 if(context.generation){
  for(const f of ['generationId','generationIdentityDigest'])assert.equal(request[f],context.binding[f]);
  for(const[k,v]of Object.entries({programId:i.programId,programDataSha256:i.approvedHash,authority:i.payer}))assert.equal(context.policy.generation.deployment[k],v);
  managed=await inspectStandardDeveloperRelease({store:context.store,generation:context.generation,mint:i.mint});
  assert(managed.sourceHash===request.sources[0].sourceHash&&same(managed.intent,i),'Developer native creator/source differs.');
 }
 const c=context.connection,a=developerLockAddresses({mint:i.mint,creator:i.creator,programId:i.programId}),addresses=[a.lock,a.vault,key(i.mint),a.source],read=await c.getMultipleAccountsInfoAndContext(addresses,{commitment:'finalized',...(managed?{minContextSlot:managed.nativeSlot}:{})});assert(Number.isSafeInteger(read.context?.slot)&&read.context.slot>=(managed?.nativeSlot??1)&&read.value?.length===4);
 const [lockInfo,vaultInfo,mintInfo,sourceInfo]=read.value;assert(lockInfo&&!lockInfo.executable);const lock=decodeDeveloperTokenLock(lockInfo,i);assert.equal(lock.amount,i.amount);assert.equal(lock.unlockAt,i.unlockAt);assert.equal(lock.releasedAt,0,'Native escrow already released; recover original.');
 if(managed)assert(lock.lockedAt===managed.lock.lockedAt&&lock.lockSeconds===managed.lock.lockSeconds,'Original developer lock duration differs.');
 const vault=token(a.vault,vaultInfo,i.mint,a.lock);assert(vault.amount>=BigInt(i.amount),'Developer escrow allocation unavailable.');
 assert(mintInfo&&!mintInfo.executable);const mint=unpackMint(key(i.mint),mintInfo,TOKEN_2022_PROGRAM_ID);assert(mint.isInitialized&&mint.decimals===6&&getExtensionTypes(mint.tlvData).every(t=>[ExtensionType.MetadataPointer,ExtensionType.TokenMetadata].includes(t)),'Unknown developer mint transfer semantics.');if(sourceInfo)token(a.source,sourceInfo,i.mint,i.creator);
 const time=await c.getBlockTime(read.context.slot);assert(Number.isSafeInteger(time)&&time>=i.unlockAt,'Native escrow remains locked.');
 const code=await finalizedRewardProgramContext({connection:c,cluster:i.cluster,programId:i.programId,expectedProgramDataSha256:i.approvedHash,transactionSlot:read.context.slot}),fee=await finalizedMessageFee(c,expected.message,Math.max(read.context.slot,code.programDataContextSlot));assert(Number.isSafeInteger(fee.context?.slot)&&fee.context.slot>=Math.max(read.context.slot,code.programDataContextSlot)&&safe(fee.value)&&fee.value<=100000,'Developer fee cap unavailable.');
 // The creator can close an empty ATA after our finalized read. Every release
 // includes an authority-paid idempotent create, so always reserve its full rent.
 const extensions=getExtensionTypes(mint.tlvData).map(getAccountTypeOfMintType).filter(t=>t!==ExtensionType.Uninitialized);
 const space=getAccountLen([...new Set([...extensions,ExtensionType.ImmutableOwner])]);
 const rent=await c.getMinimumBalanceForRentExemption(space,'finalized');
 assert(safe(rent)&&rent>0&&rent<=10000000,'Developer destination rent cap unavailable.');
 const [valid,height]=await Promise.all([c.isBlockhashValid(input.blockhash,{commitment:'finalized',minContextSlot:fee.context.slot}),c.getBlockHeight({commitment:'finalized',minContextSlot:fee.context.slot})]);assert(valid?.value===true&&Number.isSafeInteger(valid.context?.slot)&&valid.context.slot>=fee.context.slot&&safe(height)&&height<=input.lastValidBlockHeight,'Exact developer lifetime unavailable.');
 const before={version:1,slot:read.context.slot,lock,decimals:mint.decimals,accounts:Object.fromEntries(addresses.map((p,n)=>[String(p),snapshot(read.value[n])]))},rentItems=[{address:String(a.source),payer:i.payer,kind:'destination-ata',space,lamports:String(rent)}];
 return{...derived,quote:{version:1,phase:'release',intentHash:derived.intentHash,beforeHash:hash(before),feePayer:i.payer,networkFeeLamports:String(fee.value),priorityFeeLamports:'0',walletRentLamports:'0',authorityRentLamports:String(rent),authorityFloorLamports:'3000000000',rentItems,maximumAuthorityDebitLamports:String(fee.value+rent),maximumWalletDebitLamports:'0'},source:{programId:i.programId,programDataSha256:i.approvedHash,developerBefore:before,...(managed?{standardDeveloper:managed}:{})},minimumSlot:Math.max(valid.context.slot,fee.context.slot,code.programDataContextSlot),policy:{authorityFloorLamports:'3000000000',authorityFloorComparison:'gt',developerRollingCapLamports:'20000000',resourceMode:'exclusive'},resolvedAccountKeys:expected.message.staticAccountKeys.map(String),economicAliases:[`developer-release:v1:${i.programId}:${String(a.lock)}`]};
}
export async function verifyCustodyDeveloperTerminal({context,descriptor}){
 const d=descriptor,input=d.request.adapter.input,i=validate(input),before=d.quote.nativeSource.developerBefore;assert.equal(hash(before),d.quote.quote.beforeHash);const c=context.connection,tx=await c.getTransaction(d.original.signature,{commitment:'finalized',maxSupportedTransactionVersion:1});assert(tx?.meta?.err===null);
 const proof=await verifyDeveloperRelease({connection:c,mint:i.mint,creator:i.creator,receipt:{signature:d.original.signature,...i}});assert(proof.status==='finalized'&&proof.slot===tx.slot&&proof.amount===i.amount);
 const a=developerLockAddresses({mint:i.mint,creator:i.creator,programId:i.programId}),read=await c.getMultipleAccountsInfoAndContext([a.lock,a.vault],{commitment:'finalized',minContextSlot:tx.slot});assert(Number.isSafeInteger(read.context?.slot)&&read.context.slot>=tx.slot&&read.value?.length===2);
 const lock=decodeDeveloperTokenLock(read.value[0],i);assert(lock.amount===i.amount&&lock.unlockAt===i.unlockAt&&lock.releasedAt>=i.unlockAt
  &&same({...lock,releasedAt:0},before.lock),'Developer terminal differs from original escrow and lock duration.');token(a.vault,read.value[1],i.mint,a.lock);
 // The creator may move, delegate, or close the destination before recovery.
 // Its historical owner and exact credit come from the finalized receipt.
 const code=await finalizedRewardProgramContext({connection:c,cluster:i.cluster,programId:i.programId,expectedProgramDataSha256:i.approvedHash,transactionSlot:tx.slot}),keys=tx.transaction.message.staticAccountKeys||tx.transaction.message.accountKeys,source=keys.findIndex(k=>String(k)===String(a.source)),vault=keys.findIndex(k=>String(k)===String(a.vault));assert(source>=0&&vault>=0);
 const expectedOwner=index=>index===source?i.creator:index===vault?String(a.lock):null,balances=rows=>{const values=new Map();for(const row of rows||[]){const owner=expectedOwner(row.accountIndex);assert(owner&&row.mint===i.mint&&row.owner===owner&&row.programId===String(TOKEN_2022_PROGRAM_ID)&&row.uiTokenAmount?.decimals===before.decimals&&/^(0|[1-9]\d*)$/.test(row.uiTokenAmount.amount)&&!values.has(row.accountIndex),'Exact developer token metadata required.');values.set(row.accountIndex,BigInt(row.uiTokenAmount.amount));}return values;},pre=balances(tx.meta.preTokenBalances),post=balances(tx.meta.postTokenBalances);assert(pre.has(vault)&&post.has(vault)&&post.has(source)&&(pre.get(vault)-post.get(vault))===BigInt(i.amount)&&(post.get(source)-(pre.get(source)||0n))===BigInt(i.amount));
 assert(safe(tx.meta.fee)&&String(tx.meta.fee)===d.quote.quote.networkFeeLamports&&String(keys[0])===i.payer
  &&tx.meta.preBalances.length===keys.length&&tx.meta.postBalances.length===keys.length
  &&tx.meta.preBalances.every(safe)&&tx.meta.postBalances.every(safe),'Developer native payer or balances differ.');
 const fee=BigInt(tx.meta.fee),rent=BigInt(tx.meta.postBalances[source])-BigInt(tx.meta.preBalances[source]);assert(rent>=0n&&rent<=BigInt(d.quote.quote.authorityRentLamports));for(let n=0;n<keys.length;n++)assert(BigInt(tx.meta.postBalances[n])-BigInt(tx.meta.preBalances[n])===(n===0?-fee-rent:n===source?rent:0n),'Developer native rent/fee attribution differs.');
 return{outcome:'succeeded',transactionSlot:tx.slot,programDataContextSlot:code.programDataContextSlot,accountContextSlot:read.context.slot,actualAuthorityDebitLamports:String(fee+rent),actualWalletDebitLamports:'0',nativeEvidence:{...proof,lock,feeLamports:String(fee),rentLamports:String(rent)}};
}

export const developerReleaseKind='developer-release-v1';
export async function prepareCustodyDeveloperRequest({store,generation,mint}){
 const {context}=requireDevnetGenerationAdmission(generation),g=context.policy.generation;
 const {sourceHash,nativeSlot,intent}=await inspectStandardDeveloperRelease({store,generation,mint});
 const latest=await context.connection.getLatestBlockhashAndContext({commitment:'finalized',minContextSlot:nativeSlot});
 assert(Number.isSafeInteger(latest?.context?.slot)&&latest.context.slot>=nativeSlot,'Current developer lifetime required.');
 const {blockhash,lastValidBlockHeight}=latest.value,input={intent,blockhash,lastValidBlockHeight};
 const request={version:1,generationId:g.generationId,generationIdentityDigest:generation.publicDescriptor().generationIdentityDigest,
  genesisHash:g.genesisHash,authority:g.deployment.authority,sources:[{kind:'protected-v3-launch',mint,sourceHash}],
  receivingWallets:[intent.creator],adapter:{kind:developerReleaseKind,input}};
 Object.assign(request,deriveCustodyDeveloperIntent({request}));
 request.transactionBase64=Buffer.from(buildCustodyDeveloperTransaction(input).serialize()).toString('base64');
 return request;
}
