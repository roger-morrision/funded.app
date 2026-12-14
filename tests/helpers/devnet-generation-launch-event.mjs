import {Keypair,PublicKey,TransactionMessage,VersionedTransaction} from '@solana/web3.js';
import {MintLayout,TOKEN_PROGRAM_ID} from '@solana/spl-token';
import {PUMP_SDK,PUMP_PROGRAM_ID,pumpIdl,bondingCurvePda} from '@pump-fun/pump-sdk';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {metadataStatement,devnetMetadataUri,DEVNET_METADATA_ORIGIN} from '../../devnet-metadata.js';
import {metadataStatementHash} from '../../atomic-launch-authorization.js';
import {createGenerationMintIntent} from '../../src/features/shared/devnet-generation-intent.js';
import {deriveMintRouterV3,deriveMintPolicyV3,protocolGrossUnits,directedGrossUnits} from '../../mint-router-v3.js';
import {FEE_ROUTER_POLICY_HASH_HEX} from '../../fee-router.js';
import {PROTOCOL_FEE_SPLIT} from '../../config/protocol-fee-split.js';
import {buildFeeDistributionPolicy} from '../../distribution-policy.js';
import {launchPolicyStatement} from '../../launch-policy-auth.js';
const BN=createRequire(import.meta.url)('bn.js');
export async function launchPreparationRequest(f,{kind='protected-v3-launch',mintSeed=22,creatorSeed=31,atomic=false}={}){
 const mint=Keypair.fromSeed(new Uint8Array(32).fill(mintSeed)),creator=Keypair.fromSeed(new Uint8Array(32).fill(creatorSeed));
 const record={mint:String(mint.publicKey),creatorWallet:String(creator.publicKey),name:'Generation Coin',symbol:'GEN',description:'',tagline:'',roadmap:'',website:'',x:'',telegram:'',discord:'',imageSha256:''};
 const raw={...record,imageBase64:'',...(atomic?{authorization:{kind:'mint-launch-v1',signature:Buffer.from(nacl.sign.detached(new TextEncoder().encode(metadataStatement(record)),mint.secretKey)).toString('base64')}}:{signature:bs58.encode(nacl.sign.detached(new TextEncoder().encode(metadataStatement(record)),creator.secretKey))})};
 const hash=await metadataStatementHash(record),intent=await createGenerationMintIntent({descriptor:f.generation.publicDescriptor(),mint:record.mint,creator:record.creatorWallet,kind,metadataStatementHash:hash,signGenerationIntent:bytes=>nacl.sign.detached(bytes,mint.secretKey)});
 return {mint,creator,record,raw,intent,request:{mint:record.mint,creator:record.creatorWallet,kind,metadataStatementHash:hash,mintIntentSignature:intent.signature,creatorAuthorization:raw}};
}
export async function addManagedLaunchEvent(f,input,{slot=532839000,quoteMint=PublicKey.default}={}){
 const program=new PublicKey(f.policy.generation.deployment.programId),authority=new PublicKey(f.policy.generation.deployment.authority),router=deriveMintRouterV3(program,input.mint.publicKey),policy=deriveMintPolicyV3(program,input.mint.publicKey),uri=devnetMetadataUri(String(input.mint.publicKey),DEVNET_METADATA_ORIGIN),at=1800000000;
 const metadata={...input.record,metadataOrigin:DEVNET_METADATA_ORIGIN};await f.store.writeMetadata(metadata,null,null);
 const nativeCreator=input.request.kind==='plain-pair-launch'?input.creator.publicKey:router.address;
 const instruction=await PUMP_SDK.createInstruction({mint:input.mint.publicKey,name:metadata.name,symbol:metadata.symbol,uri,creator:nativeCreator,user:input.creator.publicKey});
 const tx=new VersionedTransaction(new TransactionMessage({payerKey:input.creator.publicKey,recentBlockhash:String(Keypair.fromSeed(new Uint8Array(32).fill(50)).publicKey),instructions:[instruction]}).compileToV0Message());tx.sign([input.creator,input.mint]);const signature=bs58.encode(tx.signatures[0]);
 const event={name:metadata.name,symbol:metadata.symbol,uri,mint:input.mint.publicKey,bondingCurve:bondingCurvePda(input.mint.publicKey),user:input.creator.publicKey,creator:nativeCreator,timestamp:new BN(at),virtualTokenReserves:new BN('1073000000000000'),virtualSolReserves:new BN('30000000000'),realTokenReserves:new BN('793100000000000'),tokenTotalSupply:new BN('1000000000000000'),tokenProgram:TOKEN_PROGRAM_ID,isMayhemMode:false,isCashbackEnabled:false,quoteMint,virtualQuoteReserves:new BN('30000000000'),creatorFeeBps:new BN(0),isHolderReward:false,depth:0};
 const layout=PUMP_SDK.offlinePumpProgram.coder.events.layouts.get('createEvent'),buffer=Buffer.alloc(2048),length=layout.layout.encode(event,buffer),encoded=Buffer.concat([Buffer.from(pumpIdl.events.find(row=>row.name==='CreateEvent').discriminator),buffer.subarray(0,length)]).toString('base64');
 const transaction={slot,blockTime:at,transaction:{signatures:tx.signatures.map(bytes=>bs58.encode(bytes)),message:tx.message},meta:{err:null,logMessages:[`Program ${PUMP_PROGRAM_ID} invoke [1]`,`Program data: ${encoded}`,`Program ${PUMP_PROGRAM_ID} success`],loadedAddresses:{writable:[],readonly:[]}}};f.transactions.set(signature,transaction);
 const mint=Buffer.alloc(MintLayout.span);MintLayout.encode({mintAuthorityOption:0,mintAuthority:PublicKey.default,supply:1000000000000000n,decimals:6,isInitialized:true,freezeAuthorityOption:0,freezeAuthority:PublicKey.default},mint);f.accounts.set(String(input.mint.publicKey),{owner:TOKEN_PROGRAM_ID,executable:false,data:mint,lamports:2000000});
 const curve={virtualTokenReserves:new BN('1073000000000000'),virtualQuoteReserves:new BN('30000000000'),realTokenReserves:new BN('793100000000000'),realQuoteReserves:new BN(0),tokenTotalSupply:new BN('1000000000000000'),complete:false,creator:nativeCreator,isMayhemMode:false,isCashbackCoin:false,quoteMint,creatorFeeBps:new BN(0),canEditCreatorFee:false,isHolderReward:false,creatorFee:new BN(0),protocolFees:new BN(0),depth:0,initialVirtualQuoteReserves:new BN('30000000000'),postCompleteBaseOut:new BN(0),postCompleteQuoteIn:new BN(0)};
 f.accounts.set(String(bondingCurvePda(input.mint.publicKey)),{owner:PUMP_PROGRAM_ID,executable:false,data:await PUMP_SDK.offlinePumpProgram.coder.accounts.encode('bondingCurve',curve),lamports:2000000});
 const routerBytes=Buffer.alloc(106);Buffer.from('FUNDMNT3').copy(routerBytes);routerBytes[8]=3;Buffer.from(FEE_ROUTER_POLICY_HASH_HEX,'hex').copy(routerBytes,9);authority.toBuffer().copy(routerBytes,41);input.mint.publicKey.toBuffer().copy(routerBytes,73);routerBytes[105]=router.bump;f.accounts.set(String(router.address),{owner:program,executable:false,data:routerBytes,lamports:2000000});
 const policyBytes=Buffer.alloc(421);createHash('sha256').update('account:MintFeePolicyV3').digest().subarray(0,8).copy(policyBytes);input.mint.publicKey.toBuffer().copy(policyBytes,8);input.creator.publicKey.toBuffer().copy(policyBytes,40);authority.toBuffer().copy(policyBytes,72);protocolGrossUnits(PROTOCOL_FEE_SPLIT).forEach((value,index)=>policyBytes.writeUInt32LE(value,104+index*4));policyBytes[248]=policy.bump;Buffer.from('FNDPROT1').copy(policyBytes,321);directedGrossUnits({creatorWalletPercent:40,holderAirdropPercent:40,solClaimPercent:0}).forEach((value,index)=>policyBytes.writeUInt32LE(value,329+index*4));f.accounts.set(String(policy.address),{owner:program,executable:false,data:policyBytes,lamports:4000000});
 const record={chain:'solana',cluster:'devnet',mint:String(input.mint.publicKey),signature,creatorWallet:String(input.creator.publicKey),creator:String(router.address),communityAllocation:3,metadataUri:uri,feeDistribution:buildFeeDistributionPolicy({creatorWalletPercent:40,holderAirdropPercent:40,solClaimPercent:0,xRecipient:'',feeRouterAddress:String(router.address)},{fundedSplit:PROTOCOL_FEE_SPLIT}),pumpFeeRoute:{scope:'per-mint-v3',programId:String(program),initialAuthority:String(authority),router:String(router.address),protocolSplit:PROTOCOL_FEE_SPLIT,transaction:signature}};record.policyStatement=launchPolicyStatement(record);record.policySignature=bs58.encode(nacl.sign.detached(new TextEncoder().encode(record.policyStatement),input.creator.secretKey));f.clock.slot=slot+100;return {signature,transaction,record};
}
