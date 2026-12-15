// Native, read-only preparation. Its returned JSON is never generation/source
// permission, custody access or signing admission.
import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID,NATIVE_MINT,NATIVE_MINT_2022} from '@solana/spl-token';
import {PUMP_SDK,PUMP_PROGRAM_ID,bondingCurvePda} from '@pump-fun/pump-sdk';
import {SOLANA_GENESIS} from '../solana-network.js';
import {deriveMintRouterV3} from '../mint-router-v3.js';
import {deriveAgencyPolicyV3,deriveTokenLedgerV3,deriveTokenClaimV3,decodeTokenLedgerV3,decodeTokenClaimV3} from '../mint-router-v3-token.js';
import {deriveMintAutomationV3,verifyMintAutomationV3} from '../mint-automation-v3.js';
import {deriveFeeRouter} from '../fee-router.js';
import {decodeAgencyPolicyV3} from '../agency-mint-router-v3.js';
import {automationRecipients,pairedAutomationRecipients} from './paired-token-claims.mjs';
import {loadFinalizedPairedBonusSettlement} from './daily-bonus-paired-settlement.mjs';
import {buildPairedClaimIntent,buildPairedClaimTransaction,requirePairedClaimBefore,requirePairedLedgerAccount,requirePairedQuoteAccount,requirePairedRewardVault,pairedClaimPolicyHash,pairedClaimDigest} from './paired-claim-intent.mjs';
import {verifyPairedClaimSourceEvidence} from './paired-claim-native-proof.mjs';

const key=v=>new PublicKey(v),minimum=(a,b)=>a<b?a:b;
const snapshot=a=>a?{owner:String(a.owner),executable:a.executable,lamports:String(a.lamports),dataBase64:Buffer.from(a.data).toString('base64')}:null;
const slot=(v,n)=>assert(Number.isSafeInteger(v)&&v>=n,'Fresh finalized paired account slot required.');
export function requirePairedClaimCurve(account,{programId,mint,quoteMint}){
 assert(account?.owner?.equals(PUMP_PROGRAM_ID)&&account.executable===false,'Paired curve owner differs.');
 const curve=PUMP_SDK.decodeBondingCurve(account);assert(curve?.quoteMint&&curve.creator.equals(deriveMintRouterV3(programId,mint).address),'Paired curve creator route differs.');
 const quote=String(curve.quoteMint);assert(![String(NATIVE_MINT),String(NATIVE_MINT_2022),String(PublicKey.default),mint].includes(quote),'This is not a supported paired-token curve.');
 if(quoteMint!==undefined)assert.equal(quote,quoteMint,'Saved paired quote differs from its native curve.');return quote;
}
async function accountsAt(connection,addresses,minimumSlot){
 const unique=[...new Set(addresses.map(String))],read=await connection.getMultipleAccountsInfoAndContext(unique.map(key),{commitment:'finalized',minContextSlot:minimumSlot});
 slot(read?.context?.slot,minimumSlot);assert(read.value?.length===unique.length,'Complete paired account inventory required.');return{slot:read.context.slot,accounts:new Map(unique.map((a,n)=>[a,read.value[n]]))};
}
export async function readPairedClaimPhaseBefore({connection,intent,phase,minimumSlot=intent.contextSlot}){
 const curve=String(bondingCurvePda(key(intent.mint))),addresses=[intent.wallet,intent.authority,intent.quoteMint,intent.policyAddress,intent.automationAddress,...Object.values(intent.addresses),curve];
 const read=await accountsAt(connection,addresses,Math.max(minimumSlot,intent.contextSlot));
 requirePairedClaimCurve(read.accounts.get(curve),intent);
 const latest=await connection.getLatestBlockhashAndContext({commitment:'finalized',minContextSlot:read.slot});slot(latest?.context?.slot,read.slot);
 assert(typeof latest.value?.blockhash==='string'&&key(latest.value.blockhash).toBase58()===latest.value.blockhash&&Number.isSafeInteger(latest.value.lastValidBlockHeight)&&latest.value.lastValidBlockHeight>0,'Exact native blockhash expiry required.');
 const sizes=[73,121,124,165,170,233],rentExempt=await Promise.all(sizes.map(async space=>{const amount=await connection.getMinimumBalanceForRentExemption(space,'finalized');assert(Number.isSafeInteger(amount)&&amount>0);return{space,lamports:String(amount)};}));
 const before={version:2,slot:read.slot,blockhash:latest.value.blockhash,lastValidBlockHeight:latest.value.lastValidBlockHeight,accounts:Object.fromEntries([...read.accounts].map(([a,v])=>[a,snapshot(v)])),rentExempt,networkFeeLamports:'1',priority:{units:0,microLamports:'0'}};
 const transaction=buildPairedClaimTransaction({intent,phase,before}),fee=await connection.getFeeForMessage(transaction.compileMessage(),'finalized');slot(fee?.context?.slot,read.slot);assert(Number.isSafeInteger(fee.value)&&fee.value>0,'Exact network fee required.');before.networkFeeLamports=String(fee.value);
 requirePairedClaimBefore({intent,phase,before});const evidence=await verifyPairedClaimSourceEvidence({connection,intent,before});
 assert(evidence&&evidence.intentHash===pairedClaimDigest(intent)&&evidence.sourceMembershipHash===pairedClaimDigest(intent.sourceMembership),'Native paired source backing is unavailable.');
 return before;
}
async function discoverSources({connection,programId,mint,quoteMint,authority,ledger,baselineSlot,ceilingSlot}){
 const history=await connection.getSignaturesForAddress(key(ledger),{limit:128},'finalized');assert(Array.isArray(history)&&history.length<=128,'Bounded native paired source history required.');
 const found=new Map();
 for(const entry of history){
  if(entry?.err!==null||entry.confirmationStatus!=='finalized'||!Number.isSafeInteger(entry.slot)||entry.slot<baselineSlot||entry.slot>ceilingSlot)continue;
  let native;try{native=await loadFinalizedPairedBonusSettlement({connection,signature:entry.signature,programId,mint,quoteMint,authority,feePayer:authority,agency:true});}catch{continue;}
  assert(native.slot===entry.slot&&native.slot>=baselineSlot&&native.slot<=ceilingSlot,'Paired source native lifetime differs.');
  const address=deriveTokenClaimV3(programId,mint,quoteMint,Buffer.from(native.claimId,'hex')),read=await connection.getAccountInfoAndContext(address,{commitment:'finalized',minContextSlot:ceilingSlot});slot(read?.context?.slot,ceilingSlot);
  assert(read.value?.owner?.equals(key(programId))&&!read.value.executable&&read.value.data.length===144,'Exact native paired allocation receipt required.');
  const claim=decodeTokenClaimV3(read.value.data);assert.equal(claim.claimId,native.claimId);assert.equal(claim.mint,mint);
  assert(!found.has(claim.claimId),'Duplicate paired source receipt identity.');found.set(claim.claimId,{id:claim.claimId,signature:entry.signature,allocationHash:pairedClaimDigest(Buffer.from(read.value.data)),categories:claim.categoryQuoteRaw});
 }
 return[...found.values()].sort((a,b)=>a.id.localeCompare(b.id));
}
export async function readPairedClaimPreparations({connection,generation:g,launch,state,wallet,kind,xUserId=null,operationsRecipient}){
 assert(g?.cluster==='devnet'&&g.genesisHash===SOLANA_GENESIS.devnet&&Number.isSafeInteger(g.baselineSlot)&&g.baselineSlot>0,'Native Devnet generation identity required.');
 assert(['creator','referral','x'].includes(kind));assert(launch?.onchainVerified===true&&launch.cluster==='devnet'&&launch.pumpFeeRoute?.scope==='per-mint-v3'&&launch.pumpFeeRoute.programId===g.programId,'Eligible launch identity required.');
 assert(typeof wallet==='string'&&key(wallet).toBase58()===wallet&&PublicKey.isOnCurve(key(wallet).toBytes()));
 if(kind==='creator')assert.equal(wallet,launch.creatorWallet,'Only the recorded creator wallet may claim.');
 if(kind==='x')assert(xUserId&&String(launch.xUserId)===String(xUserId),'The recorded X user must select its receiving wallet.');
 assert(await connection.getGenesisHash()===g.genesisHash,'Native paired genesis differs.');const tip=await connection.getSlot('finalized');slot(tip,g.baselineSlot);
 const mint=launch.mint,curveAddress=bondingCurvePda(key(mint)),curve=await connection.getAccountInfoAndContext(curveAddress,{commitment:'finalized',minContextSlot:tip});slot(curve?.context?.slot,tip);
 const quoteMint=requirePairedClaimCurve(curve.value,{programId:g.programId,mint}),policyAddress=String(deriveAgencyPolicyV3(g.programId,mint)),automationAddress=String(deriveMintAutomationV3(g.programId,mint)),ledgerAddress=String(deriveTokenLedgerV3(g.programId,mint,quoteMint));
 const read=await accountsAt(connection,[quoteMint,policyAddress,automationAddress,ledgerAddress,String(deriveFeeRouter(g.programId).address),wallet,g.authority],curve.context.slot),get=a=>read.accounts.get(a);
 const quote=get(quoteMint);assert(quote&&[String(TOKEN_PROGRAM_ID),String(TOKEN_2022_PROGRAM_ID)].includes(String(quote.owner)),'Supported paired token program required.');
 const policy=decodeAgencyPolicyV3(get(policyAddress),{programId:g.programId,mint,creator:launch.creatorWallet,initialAuthority:g.authority});
 const ledgerInfo=get(ledgerAddress);assert(ledgerInfo?.owner?.equals(key(g.programId))&&!ledgerInfo.executable&&[233,353].includes(ledgerInfo.data.length),'Owned paired ledger required.');const ledger=decodeTokenLedgerV3(ledgerInfo.data);
 assert.equal(ledger.mint,mint);assert.equal(ledger.quoteMint,quoteMint);
 const auto=get(automationAddress),recipients=auto?automationRecipients(auto,g.programId):pairedAutomationRecipients(launch,state,{FUNDED_V3_OPERATIONS_RECIPIENT:operationsRecipient});assert(recipients,'Canonical immutable paired recipients required.');
 if(auto)assert(verifyMintAutomationV3(auto,{programId:g.programId,mint,creator:launch.creatorWallet,policy:policyAddress,recipients}),'Paired automation bytes differ.');
 const levels=kind==='referral'?[1,2,3].filter(level=>recipients[level]===wallet):[null];assert(levels.length,'This wallet is not a recorded paired referral.');
 const sources=await discoverSources({connection,programId:g.programId,mint,quoteMint,authority:g.authority,ledger:ledgerAddress,baselineSlot:g.baselineSlot,ceilingSlot:read.slot});
 const result=[];
 for(const level of levels){
  const category=kind==='referral'?level+1:0,sourceMembership=sources.filter(s=>s.categories[category]>0n).map(s=>({id:s.id,signature:s.signature,amountUnits:String(s.categories[category]),allocationHash:s.allocationHash}));
  assert(sourceMembership.length>0,'Native paired source coverage is unavailable.');
  const context={cluster:'devnet',genesisHash:g.genesisHash,programId:g.programId,programDataSha256:g.programDataSha256,authority:g.authority,quoteMint,tokenProgram:String(quote.owner),decimals:quote.data[44],
   policyHash:pairedClaimPolicyHash(get(policyAddress),{programId:g.programId,mint,creator:launch.creatorWallet,authority:g.authority}),automationHash:auto?pairedClaimDigest(Buffer.from(auto.data)):null,recipients,ledger,preparationSlot:read.slot,slot:read.slot,sourceMembership};
  const provisional=buildPairedClaimIntent({generation:{generationId:g.generationId},context,launch,share:{kind,level,claimable:'1'},wallet,xUserId});
  requirePairedQuoteAccount(quote,provisional.intent);const verified=requirePairedLedgerAccount(ledgerInfo,provisional.intent,get(policyAddress));
  const available=verified.ledger.paid[category]-verified.ledger.withdrawn[category],owed=kind==='referral'?available:verified.ceilings[kind==='x'?2:0]-verified.ledger.released[kind==='x'?2:0];
  const nativeBacked=sourceMembership.reduce((n,s)=>n+BigInt(s.amountUnits),0n)-verified.ledger.withdrawn[category];assert(nativeBacked>=0n,'Native paired source coverage is incomplete.');
  const amount=minimum(minimum(available,owed),nativeBacked);if(amount===0n)continue;assert(amount>0n);
  const built=buildPairedClaimIntent({generation:{generationId:g.generationId},context,launch,share:{kind,level,claimable:String(amount)},wallet,xUserId});let phase=!auto?'automation':'funding';
  if(auto&&kind==='x'){
   const vault=await connection.getAccountInfoAndContext(key(built.intent.addresses.rewardVault),{commitment:'finalized',minContextSlot:read.slot});slot(vault?.context?.slot,read.slot);
   if(vault.value)requirePairedRewardVault(vault.value,built.intent);else phase='vault';
  }
  const before=await readPairedClaimPhaseBefore({connection,intent:built.intent,phase,minimumSlot:read.slot});result.push({...built,preparation:{phase,before}});
 }
 return{intents:result,financialAdmission:false};
}
