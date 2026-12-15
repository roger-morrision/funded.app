// Fixed community native facts. Only the privately owned custody journal can
// turn these facts into reservations; this module cannot grant signing or send.
import {finalizedMessageFee} from './finalized-message-fee.mjs';
import assert from 'node:assert/strict';
import {isAbsolute} from 'node:path';
import {configuredDevnetProgram} from '../configured-devnet-program.js';
import {isDeepStrictEqual as same} from 'node:util';
import {PublicKey,Transaction} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID,NATIVE_MINT,NATIVE_MINT_2022,getAssociatedTokenAddressSync,createAssociatedTokenAccountIdempotentInstruction,unpackMint,getExtensionTypes} from '@solana/spl-token';
import bs58 from 'bs58';
import {SOLANA_GENESIS} from '../solana-network.js';
import {buildCommunityManifest,verifyCommunityProof} from '../community-merkle.js';
import {communityAddresses,buildCommunitySnapshotApprovalInstruction,buildCommunityInitializeInstruction,buildCommunityClaimInstruction} from './community-claim-chain.mjs';
import {communityCloseRecordIdentity,readCommunityCloseState,communityCloseIntent,closeInstructions,verifyCommunityClose} from './community-close-proof.mjs';
import {verifySnapshotApprovalAccount} from './community-approval-journal.mjs';
import {verifyCommunityDelivery} from './community-delivery-proof.mjs';
import {readCommunityReserveStatus} from './community-reserve-status.mjs';
import {decodeCommunityDrop} from './community-close-instruction.mjs';
import {createCommunitySnapshotArchive} from './community-snapshot-archive.mjs';
import {rewardAddresses} from './automatic-reward-chain.mjs';
import {requireAutomaticRewardStoreIdentity} from './automatic-reward-store.mjs';
import {requireDevnetGenerationAdmission,requireDevnetGenerationSourceIdentity} from './devnet-generation-admission.mjs';
import {communityMintBudget} from './community-mint-budget.mjs';
import {boundedCommunityDebit} from './community-payer-reservations.mjs';
import {expiryObjectHash as hash,expiryDigest,finalizedRewardProgramContext} from './reward-expiry-attempt.mjs';
const key=v=>new PublicKey(v),safe=v=>Number.isSafeInteger(v)&&v>=0;
const detached=v=>JSON.parse(JSON.stringify(v));
const exact=(v,fields)=>assert(v&&Object.getPrototypeOf(v)===Object.prototype&&same(Object.keys(v).sort(),[...fields].sort()),'Exact community adapter fields required.');
const phases=Object.freeze({'community-approval-v1':'approve','community-open-v1':'open','community-delivery-v1':'deliver','community-close-v1':'close'});
export const isCustodyCommunityKind=kind=>typeof kind==='string'&&Object.hasOwn(phases,kind);
const phaseOf=kind=>{assert(isCustodyCommunityKind(kind),'Unsupported community custody kind.');return phases[kind];};
// The resident still verifies the actual key, signer policy and authority.
// A public reference alone cannot grant an approval or reserve a debit.
export function requireCommunityCustodyPolicy({env,deployment,kind}){
 const phase=phaseOf(kind),reviewed=configuredDevnetProgram('devnet',deployment.programId);
 assert(reviewed&&reviewed.programDataSha256===deployment.programDataSha256
   &&reviewed.communityAccountSetup==='app','Reviewed community deployment required.');
 assert(env.FUNDED_COMMUNITY_AUTO_DELIVERY_ENABLED==='true','Community automatic delivery is disabled.');
 const owner=reviewed.upgradeAuthority;
 assert(owner!==deployment.authority&&owner!==deployment.keeper,'Distinct community owner required.');
 if(phase==='approve'){
  assert(env.FUNDED_COMMUNITY_APP_OWNER_APPROVAL_ENABLED==='true','Community owner approval disabled.');
  const reference=env.FUNDED_COMMUNITY_APP_OWNER_KEYPAIR_FILE;
  assert(typeof reference==='string'&&isAbsolute(reference)&&!reference.includes('\0'),'Distinct pinned community owner reference required.');
 }
 return owner;
}
const snapshot=info=>info?{owner:String(info.owner),executable:info.executable,lamports:info.lamports,dataBase64:Buffer.from(info.data).toString('base64')}:null;
export function communityCustodyRole({generation,phase}){
 const owner=configuredDevnetProgram('devnet',generation.deployment.programId)?.upgradeAuthority;
 if(phase==='approve'){
  assert(owner&&![generation.deployment.authority,generation.deployment.keeper,generation.appTradeFees.referralVault].includes(owner),
    'Distinct reviewed community owner required.');
  return {role:'community-app-owner',signer:owner};
 }
 assert(['open','deliver','close'].includes(phase),'Fixed community custody phase required.');
 return {role:'authority',signer:generation.deployment.authority};
}
export function requireCommunityInspection({request,quote,fresh,signer}){
 const {phase,input}=validateInput(request),source=request.sources[0],saved=quote.nativeSource,current=fresh.nativeSource;
 assert(request.family==='community'&&request.phase===phase&&source.kind==='protected-v3-launch'&&request.sources.length===1
   &&source.mint===input.mint&&saved.managed?.sourceHash===source.sourceHash&&same(saved.managed,current.managed)
   &&saved.savedIdentity===communityCloseRecordIdentity(input.record)&&current.savedIdentity===saved.savedIdentity,
   'Retained community source or archived allocation changed.');
 assert(fresh.activeGeneration&&quote.activeGeneration&&same(fresh.requiredSigners,[signer])&&same(quote.requiredSigners,[signer])
   &&fresh.quote.feePayer===signer&&quote.quote.feePayer===signer&&fresh.maximumWalletDebitLamports==='0'
   &&quote.maximumWalletDebitLamports==='0'&&fresh.quote.networkFeeLamports===quote.quote.networkFeeLamports
   &&same(fresh.quote.rentItems,quote.quote.rentItems)&&same(fresh.additionalCustodyPayers,quote.additionalCustodyPayers)
   &&same(fresh.economicAliases,quote.economicAliases),'Community role, allocation or native expense changed.');
 if(phase==='approve')assert(signer===input.appOwner&&fresh.maximumAuthorityDebitLamports==='0'
   &&fresh.additionalCustodyPayers?.length===1&&fresh.additionalCustodyPayers[0].payer===signer
   &&fresh.additionalCustodyPayers[0].role==='community-app-owner');
 else assert(signer===request.authority&&!fresh.additionalCustodyPayers);
}
function validateInput(request){
 exact(request.adapter,['kind','input']);const input=request.adapter.input,phase=phaseOf(request.adapter.kind),record=input.record;
 exact(input,['cluster','programId','programDataSha256','mint','blockhash','lastValidBlockHeight','record',...(phase==='approve'?['appOwner']:[]),...(phase==='deliver'?['leaf']:[])]);
 assert(input.cluster==='devnet'&&record?.cluster==='devnet'&&record.snapshotBasis==='pump-migration'&&record.automaticDeliveryVersion===2,'Only genuine migration community v2 records are supported.');
 for(const field of ['mint','programId'])assert.equal(input[field],record[field]);assert.equal(request.authority,record.authority);for(const field of ['mint','programId','authority','creator','eligibilityMint','tokenProgram'])assert.equal(String(key(record[field])),record[field]);
 assert(/^[a-f0-9]{64}$/.test(input.programDataSha256)&&String(key(input.blockhash))===input.blockhash&&Number.isSafeInteger(input.lastValidBlockHeight)&&input.lastValidBlockHeight>0);
 assert(record.mint!==String(NATIVE_MINT)&&record.mint!==String(NATIVE_MINT_2022),'Wrapped native assets are not supported community launch mints.');
 assert(record.snapshot?.finalized&&record.snapshot.slot===record.manifest.migrationSlot&&record.snapshot.blockTime===record.manifest.migrationBlockTime&&record.migrationSignature===record.manifest.migrationSignature);
 const {vault}=rewardAddresses({programId:input.programId,authority:request.authority,mint:input.mint}),{drop}=communityAddresses({programId:input.programId,authority:request.authority,mint:input.mint});
 const rebuilt=buildCommunityManifest({drop:String(drop),launchMint:input.mint,eligibilityMint:record.eligibilityMint,migrationSignature:record.migrationSignature,migrationSlot:record.snapshot.slot,migrationBlockTime:record.snapshot.blockTime,snapshot:record.snapshot,amountBaseUnits:record.reservedBaseUnits,excludedWallets:[request.authority,String(vault),String(drop)]});
 const {claimWindowSeconds,expiresAt,...published}=record.manifest;assert(same(published,rebuilt)&&Number.isSafeInteger(claimWindowSeconds)&&claimWindowSeconds>0&&expiresAt===record.snapshot.blockTime+claimWindowSeconds,'Community manifest differs from its immutable snapshot or deadline.');
 if(phase==='deliver'){assert(same(input.leaf,record.manifest.leaves.find(l=>l.recipient===input.leaf?.recipient))&&verifyCommunityProof({drop:String(drop),root:record.manifest.root,...input.leaf}),'Exact published community leaf required.');assert(input.leaf.recipient!==request.authority,'Authority self-delivery requires a separately reviewed native expense adapter.');}
 if(phase==='approve')assert.equal(String(key(input.appOwner)),input.appOwner);
 return {input,record,phase,drop,vault};
}
export function deriveCustodyCommunityIntent({request}){
 const {input,record,phase,drop}=validateInput(request),leaf=phase==='deliver'?input.leaf:null;
 const identity={version:1,family:'community',generationId:request.generationId,programId:input.programId,programDataSha256:input.programDataSha256,authority:request.authority,mint:input.mint,phase,recordIdentity:communityCloseRecordIdentity(record),...(leaf?{leaf}:{}),...(phase==='approve'?{appOwner:input.appOwner}:{})};
 const intentHash=hash(identity);return{family:'community',intentId:`community:v1:${intentHash}`,intentHash,phase,resourceKey:`community:v1:${request.generationId}:${input.programId}:${String(drop)}`};
}
export function buildCustodyCommunityTransaction({request,before}){
 const {input,record,phase}=validateInput(request),payer=key(phase==='approve'?input.appOwner:request.authority);let instructions;
 if(phase==='approve')instructions=[buildCommunitySnapshotApprovalInstruction({programId:input.programId,appOwner:payer,programData:before.programData,authority:request.authority,creator:record.creator,mint:input.mint,eligibilityMint:record.eligibilityMint,manifest:record.manifest})];
 else if(phase==='open')instructions=buildCommunityInitializeInstruction({programId:input.programId,authority:request.authority,creator:record.creator,mint:input.mint,eligibilityMint:record.eligibilityMint,tokenProgram:record.tokenProgram,manifest:record.manifest,sourceVaultBalance:record.reservedBaseUnits,accountSetup:'app'}).instructions;
 else if(phase==='deliver'){const built=buildCommunityClaimInstruction({programId:input.programId,authority:request.authority,mint:input.mint,tokenProgram:record.tokenProgram,manifest:record.manifest,recipient:input.leaf.recipient,payer,allowProgramRecipient:true});instructions=[createAssociatedTokenAccountIdempotentInstruction(payer,key(built.recipientToken),key(input.leaf.recipient),key(input.mint),key(record.tokenProgram)),built.instruction];}
 else {assert(before.closeIntent,'Native immutable close state required.');instructions=closeInstructions(before.closeIntent);}
 return new Transaction({feePayer:payer,recentBlockhash:input.blockhash}).add(...instructions);
}
async function readAccounts(connection,names,minimumSlot){
 const unique=[...new Set(names.map(String))],result=await connection.getMultipleAccountsInfoAndContext(unique.map(key),{commitment:'finalized',minContextSlot:minimumSlot});
 assert(Number.isSafeInteger(result?.context?.slot)&&result.context.slot>=minimumSlot&&Array.isArray(result.value)&&result.value.length===unique.length,'Coherent finalized community accounts required.');
 const accounts=Object.fromEntries(unique.map((a,i)=>[a,result.value[i]?{...result.value[i],data:Buffer.from(result.value[i].data)}:null]));for(const info of Object.values(accounts))if(info)assert(safe(info.lamports)&&typeof info.executable==='boolean');return{slot:result.context.slot,accounts};
}
function tokenAmount(info,mint,owner,program){assert(info&&String(info.owner)===program&&!info.executable&&info.data.length>=165&&info.data.subarray(0,32).equals(key(mint).toBuffer())&&info.data.subarray(32,64).equals(key(owner).toBuffer())&&info.data[108]===1,'Native community token identity differs.');return info.data.readBigUInt64LE(64);}
function validDrop(info,record,{closed=false}={}){
 assert(info&&String(info.owner)===record.programId&&!info.executable&&info.data.length===350,'Native community drop account differs.');const b=info.data,d=decodeCommunityDrop(b);
 for(const[o,v]of[[8,record.authority],[40,record.creator],[104,record.mint],[136,record.eligibilityMint]])assert(b.subarray(o,o+32).equals(key(v).toBuffer()));
 assert(d.appOwner.toBase58()!==record.authority&&(!record.appOwner||String(d.appOwner)===record.appOwner)&&(!record.remainderOwner||String(d.appOwner)===record.remainderOwner));
 assert.equal(b.subarray(168,200).toString('hex'),record.manifest.root);assert.equal(b.subarray(200,232).toString('hex'),record.manifest.snapshotHash);assert(b.subarray(232,296).equals(Buffer.from(bs58.decode(record.migrationSignature))));
 assert(b.readBigUInt64LE(296)===BigInt(record.snapshot.slot)&&b.readBigUInt64LE(304)===BigInt(record.snapshot.slot)&&d.totalAmount===BigInt(record.reservedBaseUnits)&&d.claimedAmount<=d.totalAmount&&Number(b.readBigInt64LE(328))===record.snapshot.blockTime&&d.expiresAt===record.manifest.expiresAt&&b.readUInt32LE(344)===record.manifest.leaves.length&&b[348]===(closed?1:0),'Native community drop allocation or lifetime differs.');return d;
}
const archiveContext=(r,input)=>({cluster:'devnet',genesisHash:r.genesisHash||SOLANA_GENESIS.devnet,commitment:'finalized',programId:r.programId,authority:r.authority,launchMint:r.mint,eligibilityMint:r.eligibilityMint,migrationSignature:r.migrationSignature,creator:r.creator,fundingSignature:r.fundingSignature,snapshotBasis:r.snapshotBasis,automaticDeliveryVersion:r.automaticDeliveryVersion,expectedProgramDataSha256:r.snapshotEvidence?.expectedProgramDataSha256||input.programDataSha256,reservedBaseUnits:r.reservedBaseUnits,manifestRoot:r.manifest.root,snapshotHash:r.manifest.snapshotHash,claimWindowSeconds:r.manifest.claimWindowSeconds,expiresAt:r.manifest.expiresAt});
export async function readCustodyCommunityArchive({directory,record,programDataSha256}){
 assert(directory&&record?.snapshotEvidence,'Actual original community snapshot archive is required.');
 assert(record.cluster==='devnet'&&record.snapshotBasis==='pump-migration'&&record.automaticDeliveryVersion===2
   &&(!Object.hasOwn(record,'genesisHash')||record.genesisHash===SOLANA_GENESIS.devnet),'Original Devnet community migration required.');
 assert.equal(record.snapshotEvidence.expectedProgramDataSha256,programDataSha256,'Archived community program differs from the reviewed deployment.');
 return createCommunitySnapshotArchive({directory}).read(record.snapshotEvidence,{context:archiveContext(record,{programDataSha256}),snapshot:record.snapshot});
}
async function ownedRecord(context,request){
 if(!context.generation)return null;const owned=requireDevnetGenerationAdmission(context.generation),store=owned.rewardStore,{input,record}=validateInput(request);requireAutomaticRewardStoreIdentity(store);context.generation.assertStoreBindings({store:context.store,rewardStore:store});
 if(owned.context.custodyBootstrap)requireCommunityCustodyPolicy({env:owned.context.env,deployment:owned.policy.generation.deployment,kind:request.adapter.kind});
 const saved=(await store.read()).communityDrops?.[input.mint];assert(saved&&communityCloseRecordIdentity(saved)===communityCloseRecordIdentity(record),'Actual owned immutable community record differs.');
 const directory=owned.context.env.FUNDED_COMMUNITY_SNAPSHOT_ARCHIVE_DIR;
 await readCustodyCommunityArchive({directory,record:saved,programDataSha256:input.programDataSha256});context.generation.assertStoreBindings({store:context.store,rewardStore:store});return communityCloseRecordIdentity(saved);
}
async function budget(context,request){
 if(!context.store)return null;const {input,phase}=validateInput(request),state=await context.store.read();
 assert(!Object.entries(state.communityExecutions||{}).some(([name,row])=>name.startsWith(`community:${input.mint}:`)&&row),'Legacy community attempts require retained global custody association before new originals.');
 if(phase==='approve')return null;const config=communityMintBudget(state,{kind:'community-custody-v1',action:phase,cluster:'devnet',mint:input.mint,authority:request.authority,programId:input.programId,approvedHash:input.programDataSha256});
 return config?{mint:config.mint,authority:config.authority,programId:config.programId,approvedHash:config.approvedHash,limitLamports:String(config.limitLamports),configurationHash:hash(config)}:null;
}
async function nativeBefore(context,request){
 const {input,record,phase,drop,vault}=validateInput(request),connection=context.connection;
 const code=await finalizedRewardProgramContext({connection,cluster:'devnet',programId:input.programId,expectedProgramDataSha256:input.programDataSha256,transactionSlot:Math.max(1,record.snapshot.slot)}),loader=key('BPFLoaderUpgradeab1e11111111111111111111111'),programData=PublicKey.findProgramAddressSync([key(input.programId).toBuffer()],loader)[0];
 const pd=await connection.getAccountInfoAndContext(programData,{commitment:'finalized',minContextSlot:code.programDataContextSlot});assert(pd.context.slot>=code.programDataContextSlot&&expiryDigest(pd.value.data)===input.programDataSha256&&pd.value.data[12]===1,'Current native program upgrade owner required.');const appOwner=String(key(pd.value.data.subarray(13,45)));assert(appOwner!==request.authority,'Community app owner must differ from protected protocol authority.');
 if(phase==='approve')assert.equal(input.appOwner,appOwner,'Caller app owner differs from native ProgramData upgrade authority.');
 for(const name of ['appOwner','remainderOwner'])if(record[name]!==undefined)assert.equal(record[name],appOwner,'Saved community owner differs from native approval owner.');
 const mintRead=await readAccounts(connection,[input.mint],pd.context.slot),mintInfo=mintRead.accounts[input.mint];assert(mintInfo&&String(mintInfo.owner)===record.tokenProgram&&[String(TOKEN_PROGRAM_ID),String(TOKEN_2022_PROGRAM_ID)].includes(record.tokenProgram)&&!mintInfo.executable);const mint=unpackMint(key(input.mint),mintInfo,mintInfo.owner);assert(mint.isInitialized&&getExtensionTypes(mint.tlvData).length===0,'Community custody currently requires an extension-free mint.');assert(BigInt(record.reservedTokens)*10n**BigInt(mint.decimals)===BigInt(record.reservedBaseUnits));
 const approval=communityAddresses({programId:input.programId,authority:request.authority,mint:input.mint}).approval,payment=phase==='deliver'?communityAddresses({programId:input.programId,authority:request.authority,mint:input.mint,recipient:input.leaf.recipient}).payment:null;
 const source=getAssociatedTokenAddressSync(key(input.mint),vault,true,key(record.tokenProgram)),dropToken=getAssociatedTokenAddressSync(key(input.mint),drop,true,key(record.tokenProgram)),destination=phase==='deliver'?getAssociatedTokenAddressSync(key(input.mint),key(input.leaf.recipient),true,key(record.tokenProgram)):null;
 let closeIntent=null;if(phase==='close'){const current=await readCommunityCloseState({connection,record,programId:input.programId,authority:request.authority});closeIntent=communityCloseIntent({record,programId:input.programId,approvedHash:input.programDataSha256,authority:request.authority,...current});}
 const names=[drop,approval,source,dropToken,...(payment?[payment,destination]:[]),...(closeIntent?[closeIntent.remainderToken]:[])],read=await readAccounts(connection,names,mintRead.slot),accounts=read.accounts,rents=[],space=record.tokenProgram===String(TOKEN_2022_PROGRAM_ID)?170:165,payer=phase==='approve'?appOwner:request.authority;
 const add=(address,kind,size)=>{if(!accounts[String(address)])rents.push({address:String(address),payer,kind,space:size});};
 if(phase==='approve'||phase==='open'){
  assert(!record.openingSignature&&!accounts[String(drop)],'Existing opened drop is recovery-only.');assert(Math.floor(Date.now()/1000)<record.manifest.expiresAt,'Expired community window cannot receive another original.');
  const reserve=await readCommunityReserveStatus({connection,programId:input.programId,authority:request.authority,fundingAuthority:record.creator,mint:input.mint,reservedTokens:record.reservedTokens,fundingSignature:record.fundingSignature,expectedEligibilityMint:record.eligibilityMint});assert(reserve.status==='funded'&&reserve.verified===true,'Exact native community reserve funding required.');assert.equal(tokenAmount(accounts[String(source)],input.mint,String(vault),record.tokenProgram),BigInt(record.reservedBaseUnits));
  if(phase==='approve'){assert(!accounts[String(approval)],'Existing snapshot approval is proof-only.');add(approval,'snapshot-approval',325);}
  else {verifySnapshotApprovalAccount({info:accounts[String(approval)],record,appOwner,approval});assert(accounts[String(approval)],'Native app-owner approval required before opening.');add(drop,'community-drop',350);if(accounts[String(dropToken)])assert.equal(tokenAmount(accounts[String(dropToken)],input.mint,String(drop),record.tokenProgram),0n);else add(dropToken,'drop-ata',space);}
 }else{
  assert(record.openingSignature,'Saved verified opening identity required.');const decoded=validDrop(accounts[String(drop)],record),available=tokenAmount(accounts[String(dropToken)],input.mint,String(drop),record.tokenProgram);assert.equal(available+decoded.claimedAmount,decoded.totalAmount);
  assert.equal(String(decoded.appOwner),appOwner,'Native drop owner differs from reviewed ProgramData owner.');
  if(closeIntent)assert(closeIntent.remainderOwner===appOwner&&BigInt(closeIntent.unclaimedBaseUnits)===available,'Native close owner or remaining amount changed during preparation.');
  const reserve=await readCommunityReserveStatus({connection,programId:input.programId,authority:request.authority,fundingAuthority:record.creator,mint:input.mint,reservedTokens:record.reservedTokens,fundingSignature:record.fundingSignature,expectedEligibilityMint:record.eligibilityMint,dropOpeningSignature:record.openingSignature});assert(reserve.status==='drop-active'&&reserve.verified,'Exact native opening receipt required.');
  if(phase==='deliver'){assert(Math.floor(Date.now()/1000)<decoded.expiresAt&&!accounts[String(payment)]&&available>=BigInt(input.leaf.amount),'Paid, closed, expired or unfunded delivery cannot receive another original.');add(payment,'community-payment',92);if(accounts[String(destination)])tokenAmount(accounts[String(destination)],input.mint,input.leaf.recipient,record.tokenProgram);else add(destination,'recipient-ata',space);}
  else {assert(Math.floor(Date.now()/1000)>=decoded.expiresAt&&!decoded.closed,'Only native expired open drops may close.');if(accounts[closeIntent.remainderToken])tokenAmount(accounts[closeIntent.remainderToken],input.mint,closeIntent.remainderOwner,record.tokenProgram);else add(closeIntent.remainderToken,'remainder-ata',space);}
 }
 for(const row of rents){const lamports=await connection.getMinimumBalanceForRentExemption(row.space,'finalized');assert(safe(lamports)&&lamports>0);row.lamports=String(lamports);}
 return{slot:read.slot,programDataContextSlot:pd.context.slot,programData:String(programData),appOwner,accounts:Object.fromEntries(Object.entries(accounts).map(([k,v])=>[k,snapshot(v)])),rents,closeIntent,tokenProgram:record.tokenProgram};
}
// This is an unsigned preview, never reservation or signer authority. The
// quote independently re-reads this state before each custody transition.
export async function previewCommunityWire({connection,request,appOwner}){
 const before=await nativeBefore({connection},request);
 assert.equal(before.appOwner,appOwner,'Reviewed native community owner required.');
 const transaction=buildCustodyCommunityTransaction({request,before});
 return transaction.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64');
}
export async function verifyCustodyCommunityQuote({context,request,wire}){
 const derived=deriveCustodyCommunityIntent({request}),{input,record,phase,drop}=validateInput(request),connection=context.connection;for(const[name,value]of Object.entries(derived))assert.equal(request[name],value,'Community custody identity is derived, never a caller grant.');
 assert.equal(request.genesisHash,SOLANA_GENESIS.devnet);assert.equal(await connection.getGenesisHash(),request.genesisHash);assert(request.sources?.length===1&&request.sources[0].kind==='protected-v3-launch'&&request.sources[0].mint===input.mint,'Community economic source differs from its payout or eligibility asset.');
 if(phase!=='close')assert.deepEqual(request.receivingWallets,phase==='deliver'?[input.leaf.recipient]:[],'Community receiving wallets differ.');
 let managed=null;if(context.generation){assert.equal(request.generationId,context.binding.generationId);assert.equal(request.generationIdentityDigest,context.binding.generationIdentityDigest);for(const[name,value]of Object.entries({programId:input.programId,programDataSha256:input.programDataSha256,authority:request.authority}))assert.equal(context.policy.generation.deployment[name],value);await context.generation.assertReleaseCurrent();managed=await context.generation.inspectSource({source:{kind:'protected-v3-launch',mint:input.mint}});const scope=requireDevnetGenerationSourceIdentity(managed);assert(scope.generation===context.generation&&scope.sourceHash===request.sources[0].sourceHash&&same(scope.source,{kind:'protected-v3-launch',mint:input.mint}));assert.equal(managed.creator,record.creator,'Actual managed creator differs from community funding owner.');assert(safe(scope.nativeSlot)&&safe(managed.native?.blockTime)&&safe(record.snapshot?.slot)&&safe(record.snapshot?.blockTime)&&record.snapshot.slot>=scope.nativeSlot&&record.snapshot.blockTime>=managed.native.blockTime,'Community snapshot predates actual managed launch.');}
 const savedIdentity=await ownedRecord(context,request),mintBudget=await budget(context,request),before=await nativeBefore(context,request),expected=buildCustodyCommunityTransaction({request,before}),payer=phase==='approve'?before.appOwner:request.authority;
 // Capture need not duplicate the native owner. Never use a missing ledger
 // field (or a caller address) as the close beneficiary.
 if(phase==='close')assert.deepEqual(request.receivingWallets,[before.closeIntent.remainderOwner],'Community receiving wallets differ.');
 assert(wire.message.equals(expected.serializeMessage()),'Exact canonical community message, all accounts and flags required.');assert.deepEqual(wire.requiredSigners,[payer]);assert(wire.signatures.length===0,'Community signing must follow durable pre-sign reservation.');assert(Buffer.from(request.transactionBase64,'base64').equals(wire.raw)&&wire.raw.length<=1232);
 const fee=await finalizedMessageFee(connection,expected.compileMessage(),before.slot);assert(Number.isSafeInteger(fee?.context?.slot)&&fee.context.slot>=before.slot&&safe(fee.value)&&fee.value>0);const totalRent=before.rents.reduce((n,r)=>n+BigInt(r.lamports),0n),bounded=boundedCommunityDebit(fee.value,String(totalRent)),total=BigInt(bounded.totalLamports);if(phase==='approve')assert(total<=2000000n,'Community app-owner approval exceeds its existing exact two million lamport cap.');
 const [valid,height]=await Promise.all([connection.isBlockhashValid(input.blockhash,{commitment:'finalized',minContextSlot:fee.context.slot}),connection.getBlockHeight({commitment:'finalized',minContextSlot:fee.context.slot})]);assert(valid?.value===true&&valid.context.slot>=fee.context.slot&&safe(height)&&height<=input.lastValidBlockHeight,'Exact community original lifetime unavailable.');
 const quote={version:1,phase,intentHash:derived.intentHash,beforeHash:hash(before),feePayer:payer,networkFeeLamports:String(fee.value),priorityFeeLamports:'0',walletRentLamports:'0',authorityRentLamports:phase==='approve'?'0':String(totalRent),authorityFloorLamports:'3000000000',rentItems:before.rents,maximumWalletDebitLamports:'0',maximumAuthorityDebitLamports:phase==='approve'?'0':String(total)};
 if(context.generation){assert.equal(await ownedRecord(context,request),savedIdentity);assert(same(await budget(context,request),mintBudget),'Actual community budget changed during quoting.');await context.generation.assertReleaseCurrent();}
 return{...derived,quote,source:{version:1,financialAdmission:false,managed,savedIdentity,communityBefore:before,programId:input.programId,programDataSha256:input.programDataSha256},minimumSlot:Math.max(fee.context.slot,valid.context.slot,before.programDataContextSlot),policy:{authorityFloorLamports:'3000000000',authorityFloorComparison:'gte',developerRollingCapLamports:null,resourceMode:phase==='deliver'?'shared':'exclusive',...(mintBudget?{communityMintBudget:mintBudget}:{})},resolvedAccountKeys:expected.compileMessage().accountKeys.map(String),economicAliases:[phase==='deliver'?`community-payment:v1:${input.programId}:${String(drop)}:${input.leaf.index}:${input.leaf.recipient}:${input.leaf.amount}`:`community-${phase}:v1:${input.programId}:${String(drop)}`],...(phase==='approve'?{additionalCustodyPayers:[{role:'community-app-owner',payer,maximumDebitLamports:String(total)}]}:{})};
}
function tokenDelta(native,names,address,owner,record){
 const index=names.indexOf(String(address));assert(index>=0);const read=(rows,optional)=>{assert(Array.isArray(rows));const matches=rows.filter(r=>r.accountIndex===index);assert(matches.length<2);if(!matches.length&&optional)return 0n;const row=matches[0];assert(row&&row.mint===record.mint&&row.owner===String(owner)&&row.programId===record.tokenProgram&&/^(0|[1-9]\d*)$/.test(row.uiTokenAmount?.amount));return BigInt(row.uiTokenAmount.amount);};return read(native.meta.postTokenBalances,false)-read(native.meta.preTokenBalances,true);
}
export async function verifyCustodyCommunityTerminal({context,descriptor}){
 try{
  const request=descriptor.request,{input,record,phase,drop,vault}=validateInput(request),before=descriptor.quote.nativeSource.communityBefore,quote=descriptor.quote.quote,original=descriptor.original,derived=deriveCustodyCommunityIntent({request});for(const[name,value]of Object.entries(derived))assert.equal(request[name],value);assert.equal(hash(before),quote.beforeHash);assert.equal(await context.connection.getGenesisHash(),request.genesisHash);
  const tx=Transaction.from(Buffer.from(original.transactionBase64,'base64')),expected=buildCustodyCommunityTransaction({request,before}),payer=phase==='approve'?before.appOwner:request.authority;assert(tx.verifySignatures()&&tx.signatures.length===1&&String(tx.signatures[0].publicKey)===payer&&bs58.encode(tx.signature)===original.signature&&tx.serializeMessage().equals(expected.serializeMessage())&&expiryDigest(tx.serializeMessage())===descriptor.messageHash);
  const observed=await context.connection.getTransaction(original.signature,{commitment:'finalized',maxSupportedTransactionVersion:1});assert(observed&&Buffer.from(observed.transaction.message.serialize()).equals(tx.serializeMessage()));const native={...observed,transaction:{message:tx.compileMessage(),signatures:[...observed.transaction.signatures]},meta:structuredClone(observed.meta)},names=native.transaction.message.accountKeys.map(String),status=await context.connection.getSignatureStatuses([original.signature],{searchTransactionHistory:true}),s=status?.value?.[0];assert(s?.confirmationStatus==='finalized'&&s.err===null&&s.slot===native.slot&&status.context.slot>=native.slot&&Number.isSafeInteger(native.slot)&&native.slot>=before.slot&&native.meta.err===null&&same(native.transaction.signatures,[original.signature])&&String(native.meta.fee)===quote.networkFeeLamports);
  assert(Number.isSafeInteger(native.blockTime)&&native.blockTime>0&&(phase==='close'?native.blockTime>=record.manifest.expiresAt:native.blockTime<record.manifest.expiresAt));
  const code=await finalizedRewardProgramContext({connection:context.connection,cluster:'devnet',programId:input.programId,expectedProgramDataSha256:input.programDataSha256,transactionSlot:native.slot}),after=await readAccounts(context.connection,names,code.programDataContextSlot),pre=native.meta.preBalances,post=native.meta.postBalances;assert(pre?.length===names.length&&post?.length===names.length&&pre.every(safe)&&post.every(safe));
  const changes=new Map([[payer,-BigInt(native.meta.fee)]]),add=(a,n)=>changes.set(a,(changes.get(a)||0n)+n);let actualRent=0n;
  for(const r of quote.rentItems){const index=names.indexOf(r.address);assert(index>=0);const info=after.accounts[r.address];assert(info&&info.data.length===r.space);if(pre[index]===0){assert(post[index]>0&&BigInt(post[index])===BigInt(info.lamports)&&BigInt(post[index])<=BigInt(r.lamports));actualRent+=BigInt(post[index]);add(r.address,BigInt(post[index]));add(payer,-BigInt(post[index]));}else assert(post[index]===pre[index]);}
  names.forEach((name,i)=>assert.equal(BigInt(post[i])-BigInt(pre[i]),changes.get(name)||0n,'Unrelated native movement in community original.'));
  const debit=BigInt(pre[0])-BigInt(post[0]),maximum=phase==='approve'?BigInt(descriptor.quote.additionalCustodyPayers[0].maximumDebitLamports):BigInt(quote.maximumAuthorityDebitLamports);assert(debit===BigInt(native.meta.fee)+actualRent&&debit<=maximum&&BigInt(post[0])>=(phase==='approve'?500000000n:3000000000n));boundedCommunityDebit(native.meta.fee,String(actualRent));if(phase==='approve')assert(debit<=2000000n);
  const connection=new Proxy(context.connection,{get(target,name){if(name==='getTransaction')return async signature=>signature===original.signature?native:target.getTransaction(signature,{commitment:'finalized',maxSupportedTransactionVersion:1});const value=Reflect.get(target,name,target);return typeof value==='function'?value.bind(target):value;}}),approval=communityAddresses({programId:input.programId,authority:request.authority,mint:input.mint}).approval;let proof;
  if(phase==='approve'){verifySnapshotApprovalAccount({info:after.accounts[String(approval)],record,appOwner:before.appOwner,approval});assert(!(native.meta.preTokenBalances?.length||native.meta.postTokenBalances?.length));proof={approval:String(approval)};}
  else{
   const decoded=validDrop(after.accounts[String(drop)],record,{closed:phase==='close'}),source=getAssociatedTokenAddressSync(key(input.mint),phase==='open'?vault:drop,true,key(record.tokenProgram)),destination=phase==='open'?getAssociatedTokenAddressSync(key(input.mint),drop,true,key(record.tokenProgram)):phase==='deliver'?getAssociatedTokenAddressSync(key(input.mint),key(input.leaf.recipient),true,key(record.tokenProgram)):key(before.closeIntent.remainderToken),owner=phase==='open'?String(drop):phase==='deliver'?input.leaf.recipient:before.closeIntent.remainderOwner,amount=BigInt(phase==='open'?record.reservedBaseUnits:phase==='deliver'?input.leaf.amount:before.closeIntent.unclaimedBaseUnits);
   assert.equal(String(decoded.appOwner),before.appOwner,'Native terminal drop owner differs from the reviewed owner.');
   assert.equal(tokenDelta(native,names,source,phase==='open'?String(vault):String(drop),record),-amount);assert.equal(tokenDelta(native,names,destination,owner,record),amount);for(const row of [...native.meta.preTokenBalances,...native.meta.postTokenBalances])assert([String(source),String(destination)].includes(names[row.accountIndex]),'Unrelated token account in community original.');tokenAmount(after.accounts[String(source)],input.mint,phase==='open'?String(vault):String(drop),record.tokenProgram);tokenAmount(after.accounts[String(destination)],input.mint,owner,record.tokenProgram);
   if(phase==='open'){assert(decoded.claimedAmount===0n&&decoded.totalAmount===amount&&tokenAmount(after.accounts[String(destination)],input.mint,String(drop),record.tokenProgram)===amount);proof={drop:String(drop),totalBaseUnits:String(amount)};}
   else if(phase==='deliver'){const built=buildCommunityClaimInstruction({programId:input.programId,authority:request.authority,mint:input.mint,tokenProgram:record.tokenProgram,manifest:record.manifest,recipient:input.leaf.recipient,payer:key(request.authority),allowProgramRecipient:true});proof=await verifyCommunityDelivery({connection,signature:original.signature,built,programId:input.programId,recipient:input.leaf.recipient,index:input.leaf.index});assert(proof);}
   else {proof=await verifyCommunityClose({connection,signature:original.signature,intent:before.closeIntent,record});assert(proof);}
  }
  return{outcome:'succeeded',transactionSlot:native.slot,programDataContextSlot:code.programDataContextSlot,accountContextSlot:after.slot,actualAuthorityDebitLamports:phase==='approve'?'0':String(debit),actualWalletDebitLamports:'0',...(phase==='approve'?{actualCustodyPayerDebits:[{payer,lamports:String(debit)}]}:{}),nativeEvidence:detached({signature:original.signature,phase,messageHash:descriptor.messageHash,feeLamports:String(native.meta.fee),rentLamports:String(actualRent),...proof})};
 }catch{return null;}
}
