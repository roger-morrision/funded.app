// Pure construction/validation only. Neither a generation permit nor authority
// signing/send admission can be minted from these caller-supplied JSON objects.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PublicKey,SystemProgram,Transaction,TransactionInstruction,ComputeBudgetProgram} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID,NATIVE_MINT,NATIVE_MINT_2022,ExtensionType,
 getAssociatedTokenAddressSync,createAssociatedTokenAccountIdempotentInstruction,unpackMint,unpackAccount,getExtensionTypes,getAccountLen} from '@solana/spl-token';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {SOLANA_GENESIS} from '../solana-network.js';
import {deriveFeeRouter,FEE_ROUTER_POLICY_HASH_HEX} from '../fee-router.js';
import {deriveAgencyPolicyV3,deriveTokenLedgerV3,deriveTokenAccountsV3,deriveTokenApprovalV3,deriveTokenWithdrawalV3,decodeTokenLedgerV3,
 buildTokenApprovalInstruction,buildTokenDisbursementInstruction} from '../mint-router-v3-token.js';
import {decodeAgencyPolicyV3,agencyCategoryTargets} from '../agency-mint-router-v3.js';
import {deriveMintAutomationV3,buildInitializeMintAutomationV3,verifyMintAutomationV3} from '../mint-automation-v3.js';
import {advanceCeiling,carryInvariantHolds} from '../allocation-remainder.js';
import {pairedXPhase,requirePairedXPreparation,pairedXInstructions} from './paired-x-phases.mjs';

const canonical=v=>typeof v==='bigint'?String(v):Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
export const pairedClaimDigest=v=>createHash('sha256').update(Buffer.isBuffer(v)?v:JSON.stringify(canonical(v))).digest('hex');
export const pairedClaimExact=(v,keys)=>assert(v&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).sort().join(',')===[...keys].sort().join(','),'Unexpected paired claim fields.');
export const pairedClaimUnits=(v,positive=false)=>{assert(typeof v==='string'&&/^(0|[1-9]\d*)$/.test(v));const n=BigInt(v);assert(n<=(1n<<64n)-1n&&(!positive||n>0n));return n;};
const key=v=>{assert(typeof v==='string'&&new PublicKey(v).toBase58()===v,'Canonical paired address required.');return new PublicKey(v);};
const FIELD=(1n<<255n)-19n,SMALL_ORDER_Y=new Set([0n,1n,FIELD-1n,
 2707385501144840649318225287225658788936804267575313519463743609750303402022n,
 55188659117513257062467267217118295137698188065244968500265048394206261417927n]);
function signingPoint(bytes){const y=Buffer.from(bytes);y[31]&=127;const n=BigInt('0x'+y.reverse().toString('hex'));assert(n<FIELD&&!SMALL_ORDER_Y.has(n)&&PublicKey.isOnCurve(bytes),'Unsupported paired Ed25519 point.');}
export function verifyPairedClaimSignature(message,signature,publicKey){const scalar=BigInt('0x'+Buffer.from(signature.subarray(32)).reverse().toString('hex'));assert(scalar<(1n<<252n)+27742317777372353535851937790883648493n,'Noncanonical paired Ed25519 scalar.');signingPoint(signature.subarray(0,32));signingPoint(publicKey.toBytes());assert(nacl.sign.detached.verify(message,signature,publicKey.toBytes()),'Invalid paired original signature.');}
const hex=v=>assert(typeof v==='string'&&/^[a-f0-9]{64}$/.test(v),'Canonical paired hash required.');
const addressFields=['global','policy','automation','ledger','sourceOwner','sourceToken','recipientOwner','recipientToken','withdrawal','approval','rewardVault'];
const intentFields=['version','generationId','cluster','genesisHash','programId','programDataSha256','mint','creator','quoteMint','tokenProgram','decimals','kind','level','xUserId','wallet','authority','policyAddress','policyHash','automationAddress','automationHash','recipients','category','beneficiary','amountUnits','withdrawnAnchorUnits','releasedAnchorUnits','withdrawalId','addresses','sourceMembership','preparationSlot','contextSlot','payerMode'];
const rewardVault=i=>PublicKey.findProgramAddressSync([Buffer.from('reward-vault-v1'),key(i.authority).toBuffer(),key(i.mint).toBuffer()],key(i.programId))[0];
function geometry(i){
 const accounts=deriveTokenAccountsV3(i.programId,i.mint,i.quoteMint,i.tokenProgram),owner=i.kind==='x'?rewardVault(i):key(i.wallet);
 return{global:String(deriveFeeRouter(i.programId).address),policy:String(deriveAgencyPolicyV3(i.programId,i.mint)),
  automation:String(deriveMintAutomationV3(i.programId,i.mint)),ledger:String(deriveTokenLedgerV3(i.programId,i.mint,i.quoteMint)),
  sourceOwner:String(accounts.vaults[i.category]),sourceToken:String(accounts.vaultTokens[i.category]),recipientOwner:String(owner),
  recipientToken:String(getAssociatedTokenAddressSync(key(i.quoteMint),owner,true,key(i.tokenProgram))),
  withdrawal:String(deriveTokenWithdrawalV3(i.programId,i.mint,i.quoteMint,Buffer.from(i.withdrawalId,'hex'))),
  approval:String(deriveTokenApprovalV3(i.programId,i.mint,i.quoteMint,Buffer.from(i.withdrawalId,'hex'))),rewardVault:String(rewardVault(i))};
}
export function requirePairedClaimIntent(i){
 pairedClaimExact(i,intentFields);assert(i.version===1&&typeof i.generationId==='string'&&/^[a-zA-Z0-9_-]{1,96}$/.test(i.generationId));
 assert(i.cluster==='devnet'&&i.genesisHash===SOLANA_GENESIS.devnet,'Paired claims require Devnet.');
 for(const f of ['programId','mint','creator','quoteMint','tokenProgram','wallet','authority','policyAddress','automationAddress'])key(i[f]);
 for(const f of ['programDataSha256','policyHash','withdrawalId'])hex(i[f]);if(i.automationHash!==null)hex(i.automationHash);
 assert([String(TOKEN_PROGRAM_ID),String(TOKEN_2022_PROGRAM_ID)].includes(i.tokenProgram)&&![String(NATIVE_MINT),String(NATIVE_MINT_2022),i.mint].includes(i.quoteMint),'Unsupported paired quote.');
 assert(Number.isInteger(i.decimals)&&i.decimals>=0&&i.decimals<=255&&['creator','referral','x'].includes(i.kind));
 assert(i.wallet!==i.authority);signingPoint(key(i.wallet).toBytes());signingPoint(key(i.authority).toBytes());
 assert(Array.isArray(i.recipients)&&i.recipients.length===4);i.recipients.forEach(key);assert(i.recipients[0]!==String(PublicKey.default));
 if(i.kind==='creator')assert(i.level===null&&i.xUserId===null&&i.wallet===i.creator&&i.category===0&&i.beneficiary===0);
 if(i.kind==='x')assert(i.level===null&&typeof i.xUserId==='string'&&/^[1-9]\d{0,23}$/.test(i.xUserId)&&i.category===0&&i.beneficiary===1);
 if(i.kind==='referral')assert([1,2,3].includes(i.level)&&i.xUserId===null&&i.category===i.level+1&&i.beneficiary===i.category+2&&i.wallet===i.recipients[i.level]);
 pairedClaimUnits(i.amountUnits,true);pairedClaimUnits(i.withdrawnAnchorUnits);pairedClaimUnits(i.releasedAnchorUnits);
 assert(BigInt(i.withdrawnAnchorUnits)+BigInt(i.amountUnits)<=(1n<<64n)-1n,'Paired withdrawal overflow.');
 assert.equal(i.withdrawalId,createHash('sha256').update(`funded.paired-claim.v1:${i.mint}:${i.quoteMint}:${i.category}:${i.beneficiary}:${i.withdrawnAnchorUnits}`).digest('hex'));
 pairedClaimExact(i.addresses,addressFields);assert.deepEqual(i.addresses,geometry(i));assert.equal(i.policyAddress,i.addresses.policy);assert.equal(i.automationAddress,i.addresses.automation);
 assert(Array.isArray(i.sourceMembership)&&i.sourceMembership.length>0&&i.sourceMembership.length<=128);const ids=new Set();
 for(const s of i.sourceMembership){pairedClaimExact(s,['id','signature','amountUnits','allocationHash']);hex(s.id);hex(s.allocationHash);assert(!ids.has(s.id)&&(!ids.size||[...ids].at(-1)<s.id),'Source membership must be unique and sorted.');ids.add(s.id);assert(typeof s.signature==='string'&&bs58.decode(s.signature).length===64);pairedClaimUnits(s.amountUnits,true);}
 assert(i.sourceMembership.reduce((n,s)=>n+BigInt(s.amountUnits),0n)>=BigInt(i.amountUnits));
 assert(Number.isSafeInteger(i.preparationSlot)&&i.preparationSlot>0&&Number.isSafeInteger(i.contextSlot)&&i.contextSlot>=i.preparationSlot);
 assert(i.payerMode==='wallet-withdrawal-authority-setup-v1');
 return{intentHash:pairedClaimDigest(i),resourceKey:`paired:v1:${i.generationId}:${i.programId}:${i.mint}:${i.quoteMint}:${i.category}`};
}
export function buildPairedClaimIntent({generation,context:c,launch,share,wallet,xUserId=null}){
 assert(launch?.onchainVerified===true&&launch.cluster==='devnet'&&launch.pumpFeeRoute?.scope==='per-mint-v3'&&launch.pumpFeeRoute.programId===c.programId);
 const kind=share.kind,level=kind==='referral'?share.level:null,category=kind==='referral'?level+1:0,beneficiary=kind==='creator'?0:kind==='x'?1:category+2;
 if(kind==='x')assert(String(launch.xUserId)===String(xUserId));
 const withdrawn=String(c.ledger.withdrawn[category]),released=String(kind==='referral'?0:c.ledger.released[kind==='x'?2:0]);
 const i={version:1,generationId:generation.generationId,cluster:c.cluster,genesisHash:c.genesisHash,programId:c.programId,programDataSha256:c.programDataSha256,
  mint:launch.mint,creator:launch.creatorWallet,quoteMint:c.quoteMint,tokenProgram:c.tokenProgram,decimals:c.decimals,kind,level,xUserId:kind==='x'?String(xUserId):null,
  wallet,authority:c.authority,policyAddress:String(deriveAgencyPolicyV3(c.programId,launch.mint)),policyHash:c.policyHash,
  automationAddress:String(deriveMintAutomationV3(c.programId,launch.mint)),automationHash:c.automationHash??null,recipients:[...c.recipients],category,beneficiary,
  amountUnits:String(share.claimable),withdrawnAnchorUnits:withdrawn,releasedAnchorUnits:released,
  withdrawalId:createHash('sha256').update(`funded.paired-claim.v1:${launch.mint}:${c.quoteMint}:${category}:${beneficiary}:${withdrawn}`).digest('hex'),
  addresses:null,sourceMembership:structuredClone(c.sourceMembership).sort((a,b)=>a.id.localeCompare(b.id)),preparationSlot:c.preparationSlot,contextSlot:c.slot,payerMode:'wallet-withdrawal-authority-setup-v1'};
 i.addresses=geometry(i);return{intent:i,...requirePairedClaimIntent(i)};
}
export function restorePairedAccount(snapshot){
 if(snapshot===null)return null;pairedClaimExact(snapshot,['owner','executable','lamports','dataBase64']);key(snapshot.owner);pairedClaimUnits(snapshot.lamports);
 assert(typeof snapshot.executable==='boolean'&&typeof snapshot.dataBase64==='string'&&snapshot.dataBase64.length<=32768);
 const data=Buffer.from(snapshot.dataBase64,'base64');assert(data.toString('base64')===snapshot.dataBase64);
 assert(BigInt(snapshot.lamports)<=BigInt(Number.MAX_SAFE_INTEGER));return{owner:key(snapshot.owner),executable:snapshot.executable,lamports:Number(snapshot.lamports),data};
}
export function pairedClaimPolicyHash(account,intent){
 const p=decodeAgencyPolicyV3(account,{programId:intent.programId,mint:intent.mint,creator:intent.creator,initialAuthority:intent.authority});
 return pairedClaimDigest(Object.fromEntries(['protocolUnits','directedUnits','selectedMask','promotionRecipient','configRevision','rules'].map(k=>[k,p[k]])));
}
export function requirePairedQuoteAccount(info,i){const mint=unpackMint(key(i.quoteMint),info,key(i.tokenProgram));assert(info.executable===false&&mint.isInitialized&&mint.decimals===i.decimals&&mint.tlvData.length===0,'Unsupported paired mint allocation.');return mint;}
export function requirePairedTokenAccount(info,i,address,owner){
 assert(address===String(getAssociatedTokenAddressSync(key(i.quoteMint),key(owner),true,key(i.tokenProgram))));
 const a=unpackAccount(key(address),info,key(i.tokenProgram)),extensions=getExtensionTypes(a.tlvData);
 assert(info.executable===false&&a.isInitialized&&!a.isFrozen&&!a.isNative&&!a.delegate&&a.delegatedAmount===0n&&!a.closeAuthority&&a.mint.equals(key(i.quoteMint))&&a.owner.equals(key(owner)),'Unsupported paired token account.');
 assert(extensions.length===0&&info.data.length===165||i.tokenProgram===String(TOKEN_2022_PROGRAM_ID)&&extensions.length===1&&extensions[0]===ExtensionType.ImmutableOwner&&info.data.length===getAccountLen([ExtensionType.ImmutableOwner]),'Unsupported paired account extension.');return a;
}
export function requirePairedLedgerAccount(account,i,policy){
 assert(account?.owner.equals(key(i.programId))&&!account.executable&&[233,353].includes(account.data.length),'Paired ledger ownership/allocation differs.');
 const l=decodeTokenLedgerV3(account.data);assert(l.mint===i.mint&&l.quoteMint===i.quoteMint);
 const paid=l.paid.reduce((n,v)=>n+v,0n),dust=l.settled-paid;
 assert(dust>=0n&&l.withdrawn.every((n,k)=>n<=l.paid[k])&&l.released.reduce((n,v)=>n+v,0n)===l.withdrawn[0],'Paired ledger conservation differs.');
 const policyView=decodeAgencyPolicyV3(policy,{programId:i.programId,mint:i.mint,creator:i.creator,initialAuthority:i.authority}),units=policyView.directedUnits;
 let ceilings;
 if(l.carry){assert(carryInvariantHolds(l.settled,[8000000,...policyView.protocolUnits],10000000,l.paid,l.carry.remainder)&&l.carry.remainder.reduce((n,v)=>n+v,0n)===dust*10000000n&&carryInvariantHolds(l.carry.directedPoolBase,units,8000000,l.carry.directedCeiling,l.carry.directedRemainder),'Paired carry ledger differs.');
  ceilings=advanceCeiling(l.paid[0],units,8000000,{poolBase:l.carry.directedPoolBase,ceiling:l.carry.directedCeiling,remainder:l.carry.directedRemainder}).ceiling;
 }else{assert(dust===0n);assert.deepEqual(l.paid,agencyCategoryTargets(l.settled,policyView.protocolUnits));let prefix=0n,previous=0n;ceilings=units.map(n=>{prefix+=BigInt(n);const end=l.paid[0]*prefix/8000000n,amount=end-previous;previous=end;return amount;});}
 assert(l.released.every((n,k)=>n<=ceilings[k]),'Paired directed ceiling exceeded.');return{ledger:l,ceilings};
}
export function requirePairedClaimBefore({intent:i,phase,before:b}){
 requirePairedClaimIntent(i);assert(['automation','vault','funding'].includes(phase)||pairedXPhase(phase),'Unsupported paired phase.');
 if(pairedXPhase(phase))assert(i.kind==='x'&&b?.pairedX,'Paired X phase requires its dedicated typed funding context.');
 pairedClaimExact(b,['version','slot','blockhash','lastValidBlockHeight','accounts','rentExempt','networkFeeLamports','priority',...(pairedXPhase(phase)?['pairedX']:[])]);
 assert((b.version===1||b.version===2)&&Number.isSafeInteger(b.slot)&&b.slot>=i.contextSlot&&Number.isSafeInteger(b.lastValidBlockHeight)&&b.lastValidBlockHeight>0);key(b.blockhash);
 pairedClaimExact(b.priority,['units','microLamports']);pairedClaimUnits(b.priority.microLamports);assert(Number.isInteger(b.priority.units)&&b.priority.units>=0&&b.priority.units<=1400000);
 assert(b.priority.units>0||b.priority.microLamports==='0');assert((BigInt(b.priority.units)*BigInt(b.priority.microLamports)+999999n)/1000000n<=5000000n,'Paired priority exceeds approved policy.');
 pairedClaimUnits(b.networkFeeLamports,true);assert(Array.isArray(b.rentExempt));const sizes=new Set();for(const r of b.rentExempt){pairedClaimExact(r,['space','lamports']);assert(Number.isSafeInteger(r.space)&&r.space>=0&&!sizes.has(r.space));sizes.add(r.space);pairedClaimUnits(r.lamports,true);}
 assert(b.accounts&&Object.getPrototypeOf(b.accounts)===Object.prototype&&Object.keys(b.accounts).length<=64);
 const accounts=new Map(Object.entries(b.accounts).map(([a,v])=>{key(a);return[a,restorePairedAccount(v)];}));
 const get=a=>{assert(accounts.has(a),'Missing paired preparation account.');return accounts.get(a);};
 for(const a of [i.wallet,i.authority]){const account=get(a);assert(account?.owner.equals(SystemProgram.programId)&&!account.executable&&account.data.length===0);}
 const global=get(i.addresses.global),header=Buffer.from(global?.data||[]),router=deriveFeeRouter(i.programId);
 assert(global?.owner.equals(key(i.programId))&&!global.executable&&header.length===74&&header.subarray(0,8).toString()==='FUNDFEE1'&&header[8]===1&&header.subarray(9,41).toString('hex')===FEE_ROUTER_POLICY_HASH_HEX&&header.subarray(41,73).equals(key(i.authority).toBuffer())&&header[73]===router.bump,'Paired router authority/context differs.');
 requirePairedQuoteAccount(get(i.quoteMint),i);assert.equal(pairedClaimPolicyHash(get(i.policyAddress),i),i.policyHash);
 const auto=get(i.automationAddress);if(auto){assert(verifyMintAutomationV3(auto,{programId:i.programId,mint:i.mint,creator:i.creator,policy:i.policyAddress,recipients:i.recipients})&&!auto.executable);if(i.automationHash!==null)assert.equal(pairedClaimDigest(auto.data),i.automationHash);}
 if(pairedXPhase(phase)){assert(auto,'Authenticated paired X automation required.');requirePairedXPreparation({intent:i,phase,before:b,get});}
 if(phase==='automation')assert(!auto,'Automation already exists; authenticate dependency without a new setup.');
 if(phase==='vault')assert(!get(i.addresses.rewardVault),'Reward vault already exists.');
 if(phase==='funding'){
  assert(auto,'Authenticated automation is required.');const {ledger:l,ceilings}=requirePairedLedgerAccount(get(i.addresses.ledger),i,get(i.policyAddress));assert(String(l.withdrawn[i.category])===i.withdrawnAnchorUnits);
  if(i.kind!=='referral')assert.equal(String(l.released[i.kind==='x'?2:0]),i.releasedAnchorUnits);
  assert(l.paid[i.category]-l.withdrawn[i.category]>=BigInt(i.amountUnits),'Paired category budget exceeded.');
  assert(i.sourceMembership.reduce((n,s)=>n+BigInt(s.amountUnits),0n)<=l.paid[i.category],'Paired source budget exceeds its category.');
  if(i.kind!=='referral')assert(ceilings[i.kind==='x'?2:0]-BigInt(i.releasedAnchorUnits)>=BigInt(i.amountUnits),'Paired directed entitlement exceeded.');
  assert(!get(i.addresses.withdrawal)&&!get(i.addresses.approval));
  assert(requirePairedTokenAccount(get(i.addresses.sourceToken),i,i.addresses.sourceToken,i.addresses.sourceOwner).amount>=BigInt(i.amountUnits),'Paired source token funds unavailable.');
  const dest=get(i.addresses.recipientToken);if(dest)requirePairedTokenAccount(dest,i,i.addresses.recipientToken,i.addresses.recipientOwner);
  if(i.kind==='x')requirePairedRewardVault(get(i.addresses.rewardVault),i);
 }
 return{accounts,get};
}
export function requirePairedRewardVault(account,i){const data=Buffer.from(account?.data||[]),[,bump]=PublicKey.findProgramAddressSync([Buffer.from('reward-vault-v1'),key(i.authority).toBuffer(),key(i.mint).toBuffer()],key(i.programId));assert(account?.owner.equals(key(i.programId))&&!account.executable&&data.length===73&&data.subarray(0,8).equals(createHash('sha256').update('account:RewardVault').digest().subarray(0,8))&&data.subarray(8,40).equals(key(i.authority).toBuffer())&&data.subarray(40,72).equals(key(i.mint).toBuffer())&&data[72]===bump,'Paired reward vault differs.');}
export function buildPairedClaimTransaction({intent:i,phase,before,blockhash=before?.blockhash,priority=before?.priority}){
 requirePairedClaimBefore({intent:i,phase,before});assert.equal(blockhash,before.blockhash);assert.deepEqual(priority,before.priority);
 const authority=key(i.authority),programId=key(i.programId),mint=key(i.mint),payer=phase==='funding'?key(i.wallet):authority;
 const tx=new Transaction({feePayer:payer,recentBlockhash:blockhash});
 if(priority.units){tx.add(ComputeBudgetProgram.setComputeUnitLimit({units:priority.units}));if(BigInt(priority.microLamports))tx.add(ComputeBudgetProgram.setComputeUnitPrice({microLamports:BigInt(priority.microLamports)}));}
 if(pairedXPhase(phase))tx.add(...pairedXInstructions({intent:i,phase,before}));
 else if(phase==='automation')tx.add(buildInitializeMintAutomationV3({programId,mint,authority,creator:i.creator,policy:i.policyAddress,recipients:i.recipients,cluster:'devnet'}).instruction);
 else if(phase==='vault')tx.add(new TransactionInstruction({programId,keys:[{pubkey:authority,isSigner:true,isWritable:true},{pubkey:mint,isSigner:false,isWritable:false},{pubkey:key(i.addresses.rewardVault),isSigner:false,isWritable:true},{pubkey:key(i.addresses.global),isSigner:false,isWritable:false},{pubkey:SystemProgram.programId,isSigner:false,isWritable:false}],data:createHash('sha256').update('global:initialize_reward_vault').digest().subarray(0,8)}));
 else{
  const base={programId,mint,quoteMint:i.quoteMint,authority,creator:i.creator,withdrawalId:Buffer.from(i.withdrawalId,'hex'),category:i.category,beneficiary:i.beneficiary,amount:BigInt(i.amountUnits),agency:true,automation:true};
  tx.add(createAssociatedTokenAccountIdempotentInstruction(i.kind==='x'?authority:payer,key(i.addresses.recipientToken),key(i.addresses.recipientOwner),key(i.quoteMint),key(i.tokenProgram)));
  if(i.kind==='referral')tx.add(buildTokenApprovalInstruction({...base,recipient:i.wallet}));
  tx.add(buildTokenDisbursementInstruction({...base,tokenProgram:i.tokenProgram,recipientOwner:i.addresses.recipientOwner,holderAmount:0n}));
 }
 assert(tx.serialize({requireAllSignatures:false,verifySignatures:false}).length<=1232,'Canonical paired transaction exceeds packet size.');return tx;
}
export function requirePairedClaimOriginal({intent,phase,before,original}){
 assert(original&&Object.getPrototypeOf(original)===Object.prototype&&Object.hasOwn(original,'transactionBase64')&&Object.keys(original).every(k=>['transactionBase64','messageHash','wireHash','signature'].includes(k)));
 const encoded=original.transactionBase64;assert(typeof encoded==='string'&&encoded.length<=1644);const raw=Buffer.from(encoded,'base64');assert(raw.length<=1232&&raw.toString('base64')===encoded);
 const transaction=Transaction.from(raw),expected=buildPairedClaimTransaction({intent,phase,before}),message=transaction.serializeMessage();
 assert(Buffer.from(transaction.serialize({requireAllSignatures:false,verifySignatures:false})).equals(raw)&&message.equals(expected.serializeMessage()),'Exact paired original message differs.');
 const required=expected.compileMessage().accountKeys.slice(0,expected.compileMessage().header.numRequiredSignatures).map(String);assert.deepEqual(transaction.signatures.map(s=>String(s.publicKey)),required);
 const missing=[];for(const s of transaction.signatures){if(!s.signature){missing.push(String(s.publicKey));continue;}verifyPairedClaimSignature(message,s.signature,s.publicKey);}
 assert(phase==='funding'?transaction.signatures.find(s=>String(s.publicKey)===intent.wallet)?.signature:missing.length===0,'Original wallet or setup authority signature required.');
 const result={transaction,messageHash:pairedClaimDigest(message),wireHash:pairedClaimDigest(raw),signature:bs58.encode(transaction.signatures[0].signature),cryptographicallyComplete:missing.length===0,requiredSigners:required,missingSigners:missing};
 for(const f of ['messageHash','wireHash','signature'])if(Object.hasOwn(original,f))assert.equal(original[f],result[f]);return result;
}
