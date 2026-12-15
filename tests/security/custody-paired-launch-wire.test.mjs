import test from 'node:test';
import assert from 'node:assert/strict';
import {AddressLookupTableAccount,PublicKey,SystemInstruction,TransactionMessage,VersionedTransaction} from '@solana/web3.js';
import {getAssociatedTokenAddressSync,TOKEN_2022_PROGRAM_ID,decodeTransferCheckedInstruction} from '@solana/spl-token';
import {PUMP_SDK,PUMP_PROGRAM_ID,pumpIdl,QUOTE_CONTROL_PDA,bondingCurvePda,userVolumeAccumulatorPda} from '@pump-fun/pump-sdk';
import {pairedLaunchFixture,point,setTable,sha} from '../helpers/paired-launch-wire-fixture.mjs';
import {launchReserveAddresses} from '../../launch-community-reserve.js';
import {launchServiceMemo} from '../../launch-service-fee.js';

const build=async capture=>(await import('../../server/custody-paired-launch-wire.mjs')).buildUnsignedPairedLaunch(capture);
const bytes=account=>Buffer.from(account.dataBase64,'base64');
function change(account,fn){
 const b=bytes(account);
 fn(b);
 account.dataBase64=b.toString('base64');
}
function inspect(f,result){
 const {capture:{terms:t,deployment:d,native:n,service},args,router}=f;
 const data=Buffer.from(result.unsignedTransactionBase64,'base64');
 assert.equal(data.length,result.packetBytes);assert(data.length<=1232);
 const tx=VersionedTransaction.deserialize(data),m=tx.message;
 assert.equal(m.version,0);assert.equal(m.recentBlockhash,n.blockhash);
 assert.equal(sha(m.serialize()),result.messageHash);
 assert.equal(m.header.numRequiredSignatures,2);
 assert.deepEqual(m.staticAccountKeys.slice(0,2).map(String),[t.payer,t.mint]);
 assert.deepEqual(tx.signatures,[new Uint8Array(64),new Uint8Array(64)]);
 assert.equal(m.addressTableLookups.length,1);
 const table=new AddressLookupTableAccount({key:new PublicKey(d.lookupTable),state:AddressLookupTableAccount.deserialize(bytes(n.lookupTable))});
 const {instructions:ix}=TransactionMessage.decompile(m,{addressLookupTableAccounts:[table]});
 assert.equal(ix.length,8);
 const [init,create,ata,buy,vault,transfer,fee,memo]=ix;
 assert(init.programId.equals(new PublicKey(d.programId)));
 assert.deepEqual(init.data,router.instruction.data);
 assert.deepEqual(init.keys.map(k=>String(k.pubkey)),router.instruction.keys.map(k=>String(k.pubkey)));
 assert(create.programId.equals(PUMP_PROGRAM_ID)&&buy.programId.equals(PUMP_PROGRAM_ID));
 const decoded=PUMP_SDK.offlinePumpProgram.coder.instruction.decode(create.data);
 assert.equal(decoded.name,'createV2');assert(decoded.data.creator.equals(router.router.address));
 assert(!decoded.data.creator.equals(args.user));assert.equal(decoded.data.uri,args.uri);
 assert.equal(decoded.data.isMayhemMode,false);assert.equal(decoded.data.isHolderReward[0],false);
 const quoteAta=owner=>getAssociatedTokenAddressSync(args.quoteMint,owner,true,args.quoteTokenProgram);
 assert.deepEqual(create.keys.slice(16).map(k=>String(k.pubkey)),
  [t.quoteMint,String(quoteAta(bondingCurvePda(args.mint))),t.tokenProgram,String(QUOTE_CONTROL_PDA)]);
 assert.equal(String(ata.keys[1].pubkey),String(getAssociatedTokenAddressSync(args.mint,args.user,false,TOKEN_2022_PROGRAM_ID)));
 const def=pumpIdl.instructions.find(i=>i.name==='buy_v2'),key=name=>buy.keys[def.accounts.findIndex(a=>a.name===name)].pubkey;
 assert.equal(buy.keys.length,def.accounts.length);
 assert.deepEqual([...buy.data.subarray(0,8)],def.discriminator);
 assert.equal(buy.data.readBigUInt64LE(8),BigInt(t.communityAllocation)*10_000_000_000_000n);
 assert.equal(buy.data.readBigUInt64LE(16),BigInt(t.maximumQuoteUnits));
 assert.equal(buy.data[24],0);
 assert.equal(String(key('fee_recipient')),t.feeRecipient);assert.equal(String(key('buyback_fee_recipient')),t.buybackFeeRecipient);
 for(const [owner,account] of [['fee_recipient','associated_quote_fee_recipient'],['buyback_fee_recipient','associated_quote_buyback_fee_recipient'],
  ['user','associated_quote_user'],['creator_vault','associated_creator_vault'],['bonding_curve','associated_quote_bonding_curve']])
  assert(key(account).equals(quoteAta(key(owner))));
 const reserve=launchReserveAddresses({payer:t.payer,mint:t.mint,programId:d.programId,authority:d.authority});
 assert(vault.keys[1].pubkey.equals(reserve.destination));
 const {keys,data:checked}=decodeTransferCheckedInstruction(transfer,TOKEN_2022_PROGRAM_ID);
 assert(keys.source.pubkey.equals(reserve.source)&&keys.destination.pubkey.equals(reserve.destination));
 assert.equal(checked.amount,buy.data.readBigUInt64LE(8));assert.equal(checked.decimals,6);
 const payment=SystemInstruction.decodeTransfer(fee);
 assert.equal(String(payment.toPubkey),d.serviceRecipient);assert.equal(String(payment.fromPubkey),t.payer);
 assert.equal(payment.lamports,BigInt(service.amountLamports));
 assert.equal(memo.data.toString(),launchServiceMemo(t.mint,service.id));
 for(const field of ['financialAdmission','signingAllowed','transportAllowed','sourceAdmission'])assert.equal(result[field],false);
 assert.equal(result.maximumQuoteUnits,t.maximumQuoteUnits);assert.equal(result.quotedQuoteUnits,t.quotedQuoteUnits);
}
test('paired unsigned SPL reserve preserves one supplied cap despite SDK default padding and binds protected routing',async()=>{
 const f=await pairedLaunchFixture();
 const old=await PUMP_SDK.createV2AndBuyV2Instructions(f.args);
 assert(old[2].data.readBigUInt64LE(16)>BigInt(f.capture.terms.maximumQuoteUnits));
 inspect(f,await build(f.capture));
});

test('paired unsigned Token-2022 quote uses initialized immutable wallet account and listed Global reserve price',async()=>{
 const f=await pairedLaunchFixture({token2022:true,listed:'global',allocation:50});
 inspect(f,await build(f.capture));
});
test('paired unsigned construction snapshots all plain inputs before SDK work and never reads caller accessors',async()=>{
 const {buildUnsignedPairedLaunch:construct}=await import('../../server/custody-paired-launch-wire.mjs');
 const f=await pairedLaunchFixture(),expected=await construct(f.capture),input=structuredClone(f.capture);
 const pending=construct(input);
 input.terms.maximumQuoteUnits='1';input.terms.feeRecipient=String(point('other'));
 input.deployment.agency.revision='2';input.native.lookupTable=null;input.service.amountLamports='500000';
 assert.deepEqual(await pending,expected);
 let called=false;
 Object.defineProperty(input.terms,'payer',{enumerable:true,get(){called=true;return f.capture.terms.payer;}});
 await assert.rejects(construct(input),/plain|descriptor/);assert.equal(called,false);
 const proxy=new Proxy(f.capture,{ownKeys(){called=true;return [];}});
 await assert.rejects(construct(proxy),/plain/);assert.equal(called,false);
});
async function refuses(f,mutations){
 for(const [label,mutate] of Object.entries(mutations)){
  const copy=structuredClone(f.capture);
  mutate(copy);
  await assert.rejects(build(copy),e=>e.code!=='ERR_MODULE_NOT_FOUND',label);
 }
}
test('paired unsigned wire refuses absent or unfinalized pricing, unlisted quotes, fee redirection and wallet shortfall',async()=>{
 const f=await pairedLaunchFixture();
 await refuses(f,{
  noOracle:c=>delete c.native.quoteControl,
  noFee:c=>delete c.native.fees,
  commitment:c=>c.native.commitment='confirmed',
  stale:c=>c.native.minContextSlot=c.native.slot+1,
  expired:c=>c.native.blockHeight=c.native.lastValidBlockHeight,
  mintOwner:c=>c.native.mint.owner=c.terms.payer,
  mintExtension:c=>c.native.mint.dataBase64=Buffer.concat([bytes(c.native.mint),Buffer.alloc(90)]).toString('base64'),
  decimals:c=>c.terms.decimals++,
  unlisted:c=>change(c.native.quoteControl,b=>b.fill(0,108,140)),
  feeOwner:c=>c.native.fees.owner=c.native.global.owner,
  wrongGlobal:c=>c.native.global.address=c.native.fees.address,
  unsupportedTax:c=>change(c.native.global,b=>b.writeBigUInt64LE(500n,1096)),
  wrongFee:c=>c.terms.feeRecipient=c.terms.payer,
  wrongBuyback:c=>c.terms.buybackFeeRecipient=c.terms.payer,
  wrongBalance:c=>change(c.native.walletQuote,b=>b.writeBigUInt64LE(BigInt(c.terms.maximumQuoteUnits)-1n,64)),
  incorrectPrice:c=>c.terms.quotedQuoteUnits=String(BigInt(c.terms.quotedQuoteUnits)+1n),
  belowQuote:c=>c.terms.maximumQuoteUnits=String(BigInt(c.terms.quotedQuoteUnits)-1n),
  excessive:c=>{c.terms.maximumQuoteUnits='9999999999';change(c.native.walletQuote,b=>b.writeBigUInt64LE(9999999999n,64));},
  wrongQuoteAta:c=>c.native.walletQuote.address=c.terms.payer,
  wrongQuoteMint:c=>change(c.native.walletQuote,b=>b.fill(0,0,32))
 });
});
test('paired unsigned wire binds service payment, deployment, agency terms and rejects other launch categories',async()=>{
 const f=await pairedLaunchFixture();
 await refuses(f,{
  missingDeployment:c=>delete c.deployment,
  otherNetwork:c=>c.deployment.cluster='mainnet-beta',
  missingGenesis:c=>delete c.service.genesisHash,
  badIdentity:c=>delete c.deployment.generationIdentityDigest,
  badWindow:c=>c.service.expiresAt=new Date(Date.parse(c.service.createdAt)+900000).toISOString(),
  badQuoteId:c=>c.service.id='launch_service_1_0123456789abcdef',
  oldService:c=>c.service.expiresAt=new Date(0).toISOString(),
  recipient:c=>c.service.recipient=c.terms.feeRecipient,
  serviceFee:c=>c.service.amountLamports='1',
  serviceMint:c=>c.service.mint=c.terms.quoteMint,
  policy:c=>c.service.policyHash=sha('other'),
  authoritySigner:c=>c.deployment.authority=c.terms.payer,
  revision:c=>c.deployment.agency.revision='43',
  otherProgram:c=>c.native.agency.owner=c.terms.payer,
  shares:c=>c.terms.creatorWalletPercent=41,
  fractional:c=>c.terms.communityAllocation=3.5,
  developer:c=>c.terms.developerBaseUnits='10',
  promotion:c=>c.terms.promotion={tier:'gold'},
  x:c=>c.terms.solClaimPercent=1,
  pumpQuote:c=>c.terms.pumpQuote={}
 });
});
test('paired unsigned wire requires pinned active warm operator table and refuses oversize without splitting',async()=>{
 const f=await pairedLaunchFixture();
 await refuses(f,{
  missing:c=>delete c.native.lookupTable,
  stale:c=>c.deployment.lookupTableHash=sha('other'),
  wrongAuthority:c=>c.deployment.lookupAuthority=c.terms.payer,
  inactive:c=>{change(c.native.lookupTable,b=>b.writeBigUInt64LE(105n,4));c.deployment.lookupTableHash=sha(bytes(c.native.lookupTable));},
  notWarm:c=>{change(c.native.lookupTable,b=>b.writeBigUInt64LE(110n,12));c.deployment.lookupTableHash=sha(bytes(c.native.lookupTable));},
  duplicate:c=>setTable(c,[...f.addresses,f.addresses[0]])
 });
 setTable(f.capture,[f.capture.terms.feeRecipient]);
 await assert.rejects(build(f.capture),/packet|1232/);
});

test('paired static-only lookup table fails the packet bound for both quote programs',async()=>{
 for(const token2022 of [false,true]){
  const f=await pairedLaunchFixture({token2022});
  setTable(f.capture,f.staticAddresses);
  await assert.rejects(build(f.capture),token2022?/1331 bytes.*1232/:/1332 bytes.*1232/);
  const {user,quoteMint,quoteTokenProgram}=f.args,accumulator=userVolumeAccumulatorPda(user);
  const walletOnly=[getAssociatedTokenAddressSync(quoteMint,user,false,quoteTokenProgram),accumulator,
   getAssociatedTokenAddressSync(quoteMint,accumulator,true,quoteTokenProgram)];
  setTable(f.capture,f.staticAddresses.concat(walletOnly));
  await assert.rejects(build(f.capture),token2022?/1238 bytes.*1232/:/1239 bytes.*1232/);
 }
});

test('paired unsigned wire accepts the native 1088-byte Devnet Global and only the zero-extended 1104-byte variant',async()=>{
 // Encode the installed SDK layout directly, with no tail padding.
 const f=await pairedLaunchFixture({globalBytes:null});
 const raw=bytes(f.capture.native.global);
 assert.equal(raw.length,1088);
 const global=PUMP_SDK.decodeGlobal({data:raw});
 assert(global.initialized&&global.createV2Enabled);
 const native=await build(f.capture);
 inspect(f,native);
 const extended=structuredClone(f.capture);
 extended.native.global.dataBase64=Buffer.concat([raw,Buffer.alloc(16)]).toString('base64');
 assert.equal((await build(extended)).unsignedTransactionBase64,native.unsignedTransactionBase64);
 for(const length of [1087,1089,1096,1103,1105]){
  const malformed=structuredClone(f.capture);
  malformed.native.global.dataBase64=Buffer.concat([raw,Buffer.alloc(17)]).subarray(0,length).toString('base64');
  await assert.rejects(build(malformed),/Unsupported Pump Global/);
 }
 for(const offset of [1088,1095,1096,1103]){
  const changed=structuredClone(extended);
  change(changed.native.global,b=>b[offset]=1);
  await assert.rejects(build(changed),/Unsupported Pump Global/);
 }
});
