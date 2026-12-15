// Read-only native simulation. No role key, wallet approval, service quote,
// generation source, private permit or transport is created by this command.
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {Connection,Keypair,PublicKey,TransactionMessage,VersionedTransaction} from '@solana/web3.js';
import {PUMP_SDK} from '@pump-fun/pump-sdk';
import BN from 'bn.js';
import {captureDevnet} from './chain.mjs';
import {CONFIGURED_DEVNET_PROGRAM as program} from '../../configured-devnet-program.js';
import {agencyProtocolSplit} from '../../agency-mint-router-v3.js';
import {buildLaunchMintRouter} from '../../launch-flow.js';
import {launchReserveInstructions,quoteAtomicReserveBuy} from '../../launch-community-reserve.js';
import {custodyStandardEstimateInstructions} from '../../src/features/launch/custody-standard-estimate.js';
import {DEFAULT_SERVICE_FEES} from '../../service-fees.js';
import {MARKETING_AGENCY_POLICY,newLaunchAgencySelection} from '../../config/marketing-agency.js';
import {devnetLaunchMetadataUri} from '../../devnet-metadata.js';

const endpoint='https://api.devnet.solana.com';
const wallets=JSON.parse(await readFile('.secrets/devnet-qa-wallets-20260930/public.json','utf8'));
const creator=wallets.find(row=>row.role==='creator'&&row.cluster==='devnet')?.address;
assert(creator,'Existing public Devnet creator identity required.');
const roles=JSON.parse(await readFile('.secrets/devnet-candidate-20261215/role-references.json','utf8'));
const captured=await captureDevnet(),payer=new PublicKey(creator),mint=Keypair.generate();
const connection=new Connection(endpoint,{commitment:'finalized',disableRetryOnRateLimit:true,
 fetch:(url,options)=>fetch(url,{...options,signal:AbortSignal.timeout(25000)})});
const reserveTokens=30000000,shares={creatorWalletPercent:40,holderAirdropPercent:40,solClaimPercent:0,xRecipient:''};
const buy=await quoteAtomicReserveBuy({connection,supply:1000000000,decimals:6,reserveTokens});
const agency={version:MARKETING_AGENCY_POLICY.version,configRevision:String(captured.standardAgency.revision),selectedAgents:newLaunchAgencySelection()};
const route=buildLaunchMintRouter({mint:mint.publicKey,payer,v3FeeRouter:{programId:program.programId,initialAuthority:captured.authority,split:agencyProtocolSplit(),agency},feeShares:shares});
const reserve=launchReserveInstructions({mint:mint.publicKey,payer,programId:program.programId,authority:captured.authority,reserveTokens,decimals:6});
const pump=await PUMP_SDK.createV2AndBuyInstructions({global:buy.global,mint:mint.publicKey,name:'Devnet simulation',symbol:'SIMQA',
 uri:devnetLaunchMetadataUri(String(mint.publicKey),'https://funded.vip'),creator:route.router.address,user:payer,amount:new BN(String(reserve.amount)),solAmount:new BN(String(buy.solAmountLamports)),mayhemMode:false,cashback:false,holderReward:false});
const estimate={id:null,estimateOnly:true,payer:creator,cluster:'devnet',amountLamports:DEFAULT_SERVICE_FEES.launchLamports,
 recipient:roles.treasury,expiresAt:new Date(Date.now()+120000).toISOString()};
const table=(await connection.getAddressLookupTable(new PublicKey(captured.reserveTable),{commitment:'finalized'})).value;
assert(table?.isActive());const lifetime=await connection.getLatestBlockhash('finalized');
const transaction=new VersionedTransaction(new TransactionMessage({payerKey:payer,recentBlockhash:lifetime.blockhash,
 instructions:[route.instruction,...pump,...reserve.instructions,...custodyStandardEstimateInstructions({payer,mint:mint.publicKey,estimate})]}).compileToV0Message([table]));
assert.equal(transaction.message.header.numRequiredSignatures,2);assert(transaction.serialize().length<=1232);
assert(transaction.signatures.every(signature=>signature.every(byte=>byte===0)));
const before=await connection.getBalance(payer,'finalized'),fee=await connection.getFeeForMessage(transaction.message,'finalized');
const result=await connection.simulateTransaction(transaction,{sigVerify:false,commitment:'finalized',minContextSlot:captured.baseline.slot,
 accounts:{encoding:'base64',addresses:[creator]},innerInstructions:true});
const after=result.value.accounts?.[0]?.lamports;
const report={schemaVersion:1,kind:'read-only-standard-native-simulation',observedAtUtc:new Date().toISOString(),cluster:'devnet',
 genesisHash:await connection.getGenesisHash(),baselineSlot:captured.baseline.slot,simulationSlot:result.context.slot,
 programId:program.programId,programDataSha256:program.programDataSha256,creator,mint:String(mint.publicKey),
 wireBytes:transaction.serialize().length,requiredSignatures:2,allSignaturesZero:true,
 reserveTokens:String(reserveTokens),reserveExpectedLamports:String(buy.solAmountLamports),reserveMaximumLamports:String(buy.maxSolAmountLamports),
 serviceFeeLamports:estimate.amountLamports,networkFeeLamports:fee.value===null?null:String(fee.value),
 creatorBeforeLamports:String(before),simulatedCreatorAfterLamports:Number.isSafeInteger(after)?String(after):null,
 simulatedCreatorDebitLamports:Number.isSafeInteger(after)?String(before-after):null,
 error:result.value.err,unitsConsumed:result.value.unitsConsumed??null,logs:result.value.logs,
 success:result.value.err===null&&fee.value!==null&&Number.isSafeInteger(after)&&before-after>=fee.value,
 financialAdmission:false,liveAcceptance:false,signed:false,sent:false,serviceQuoteIssued:false};
await writeFile('tmp/devnet-standard-native-simulation-20261215.json',JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify({...report,logs:undefined}));
if(!report.success)process.exitCode=1;
