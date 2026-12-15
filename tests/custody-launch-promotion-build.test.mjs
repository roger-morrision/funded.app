import test from 'node:test';
import assert from 'node:assert/strict';
import {PublicKey,SystemProgram,TransactionMessage} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID,decodeBurnCheckedInstruction} from '@solana/spl-token';
import {OnlinePumpSdk,pumpIdl} from '@pump-fun/pump-sdk';
import {serviceFeeSnapshot} from '../server/service-fees.mjs';
import {launchServiceMemo} from '../launch-service-fee.js';
import {agencyDiscriminator} from '../agency-mint-router-v3.js';
import {custodyPromotionBuildFixture} from './helpers/custody-promotion-build-fixture.mjs';
import {W4_PUMP_BUYBACK_RECIPIENTS} from './helpers/w4-pump-buyback-recipients.mjs';
const api=await import('../server/custody-launch-promotion-build.mjs').catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return{};throw error;});
const build=options=>{assert.equal(typeof api.buildCustodyPromotionLaunchTransaction,'function');return api.buildCustodyPromotionLaunchTransaction(options);};
function assertZeroFinancialServiceTransfer(instructions,{mint,quote}){
 assert.equal(instructions.length,8,'Zero SOL retains burn, agency, SDK Pump, reserve and one memo.');
 const memos=instructions.filter(ix=>String(ix.programId)==='MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');
 assert.equal(memos.length,1);assert.equal(memos[0],instructions[7]);assert.deepEqual(memos[0].keys,[]);
 assert.equal(Buffer.from(memos[0].data).toString('utf8'),launchServiceMemo(String(mint.publicKey),quote.id));
 assert.equal(instructions.filter(ix=>ix.programId.equals(SystemProgram.programId)&&ix.data.length===12&&ix.data.readUInt32LE(0)===2).length,0);
}

test('optional promotion construction contains one exact RICH burn one existing SOL fee and unchanged reserve with two unsigned owners',async t=>{
 const f=custodyPromotionBuildFixture(t),built=await build(f.options),tx=built.transaction;
 assert.equal(tx.message.header.numRequiredSignatures,2);assert.deepEqual(tx.message.staticAccountKeys.slice(0,2).map(String),[String(f.payer.publicKey),String(f.mint.publicKey)]);
 assert(tx.signatures.every(signature=>signature.every(byte=>byte===0)));assert(tx.serialize().length<=1232);
 const instructions=TransactionMessage.decompile(tx.message,{addressLookupTableAccounts:[f.state.table]}).instructions;
 const burn=decodeBurnCheckedInstruction(instructions[0]);assert(instructions[0].programId.equals(TOKEN_PROGRAM_ID));
 assert.equal(String(burn.keys.owner.pubkey),String(f.payer.publicKey));assert.equal(String(burn.keys.mint.pubkey),String(f.fundedMint));assert.equal(String(burn.keys.account.pubkey),String(f.richAta));
 assert.equal(String(burn.data.amount),f.options.nativeQuote.burnBaseUnits);assert.equal(burn.data.decimals,6);
 const agency=instructions.filter(ix=>ix.data.subarray(0,8).equals(agencyDiscriminator('initialize_agency_mint_v3')));assert.equal(agency.length,1);assert.equal(agency[0].data[20],7);
 const transfers=instructions.filter(ix=>ix.programId.equals(SystemProgram.programId)&&ix.data.length===12&&ix.data.readUInt32LE(0)===2);
 assert.equal(transfers.filter(ix=>String(ix.keys[1].pubkey)===f.options.quote.recipient).length,1);
 assert.equal(transfers.find(ix=>String(ix.keys[1].pubkey)===f.options.quote.recipient).data.readBigUInt64LE(4),BigInt(f.options.quote.amountLamports));
 assert.equal(built.reserveTokens,'30000000');assert.equal(built.registration.creatorLaunchBurn.quoteId,f.options.promotionQuote.id);
 assert.equal(built.financialAdmission,false);assert.equal(built.privateQuoteOwned,false);assert.equal(built.transportAllowed,false);assert.equal(f.state.sends,0);
});

test('promotion construction keeps default Standard unavailable and rejects mismatched user review before native reads',async t=>{
 for(const change of [f=>{f.options.config.paidPromotionLaunch=false;},f=>{f.options.input.promotionTier='standard';},f=>{f.options.quote.amountLamports='1';},f=>{f.options.promotionQuote.payer=String(f.mint.publicKey);},f=>{f.options.input.initialBuySol=1;}]){
  const f=custodyPromotionBuildFixture(t);change(f);await assert.rejects(build(f.options));assert.equal(f.state.richReads,0);assert.equal(f.state.sends,0);
 }
});

test('promotion construction refuses changed RICH custody decimals balance and approved burn units',async t=>{
 for(const change of [f=>{f.accounts[0].owner=PublicKey.default;},f=>{f.accounts[0].data[44]=7;},f=>{f.accounts[1].data[108]=2;},f=>{f.accounts[1].data.writeBigUInt64LE(0n,64);},f=>{f.options.reviewedCost.promotionBurnBaseUnits='1';}]){
  const f=custodyPromotionBuildFixture(t);change(f);await assert.rejects(build(f.options));assert.equal(f.state.pumpBuilds,0);assert.equal(f.state.sends,0);
 }
});

test('promotion construction fails before approval or burn when the original packet cannot fit its reviewed lookup',async t=>{
 const f=custodyPromotionBuildFixture(t);f.state.emptyLookup=true;
 await assert.rejects(build(f.options),/1232|packet|size|fit/i);assert.equal(f.state.sends,0);
});

test('promotion construction retains reviewed policy fee and metadata when caller data changes during native reads',async t=>{
 const f=custodyPromotionBuildFixture(t),reviewed={program:f.options.policy.programId,uri:f.options.metadata.uri,amount:f.options.quote.amountLamports,agents:[...f.options.policy.promotionAgency.selectedAgents]};
 f.options.connection.getGenesisHash=async()=>{
  f.options.policy.programId=String(f.payer.publicKey);f.options.policy.authority=String(f.mint.publicKey);
  f.options.policy.promotionAgency.selectedAgents.pop();f.options.input.name='Changed during read';
  f.options.metadata.uri='https://other.example/changed';f.options.quote.amountLamports='1';
  return f.options.pins.genesisHash;
 };
 const built=await build(f.options),instructions=TransactionMessage.decompile(built.transaction.message,{addressLookupTableAccounts:[f.state.table]}).instructions;
 assert.equal(String(instructions[1].programId),reviewed.program);assert.equal(instructions[1].data[20],7);
 assert.equal(built.registration.pumpFeeRoute.programId,reviewed.program);assert.equal(built.registration.metadataUri,reviewed.uri);
 assert.equal(built.registration.launchServiceFee.amountLamports,reviewed.amount);assert.deepEqual(built.registration.marketingAgency.selectedAgents,reviewed.agents);
 assert.equal(f.state.sends,0);
});

test('promotion SDK packets retain strict Global membership and complete lookup coverage for all eight controlled buyback recipients',async t=>{
 let index=0;t.mock.method(Math,'random',()=>(index+0.5)/8);
 const f=custodyPromotionBuildFixture(t),global=await new OnlinePumpSdk(f.options.connection).fetchGlobal(),seen=new Set(),buybackIndex=pumpIdl.instructions.find(ix=>ix.name==='buy').accounts.length+1;
 assert.equal(W4_PUMP_BUYBACK_RECIPIENTS.length,8);assert.equal(new Set(W4_PUMP_BUYBACK_RECIPIENTS).size,8);
 for(index=0;index<8;index++){
  const built=await build(f.options),instructions=TransactionMessage.decompile(built.transaction.message,{addressLookupTableAccounts:[f.state.table]}).instructions,
   selected=String(instructions[4].keys[buybackIndex].pubkey);
  assert.equal(selected,W4_PUMP_BUYBACK_RECIPIENTS[index],'Installed SDK static recipient order changed.');
  assert(global.buybackFeeRecipients.some(key=>String(key)===selected),'Fixture Global omitted the SDK-selected static buyback recipient.');
  for(const recipient of W4_PUMP_BUYBACK_RECIPIENTS)assert(f.state.table.state.addresses.some(key=>String(key)===recipient),'Fixture lookup must retain every SDK-selectable buyback recipient.');
  assert(built.transaction.serialize().length<=1232&&built.transaction.signatures.every(signature=>signature.every(byte=>byte===0)));
  assert.equal(built.transaction.message.header.numRequiredSignatures,2);seen.add(selected);
 }
 assert.equal(seen.size,8);assert.equal(f.state.sends,0);
});

test('zero SOL promotion construction captures zero policy and retains a positive burn and exact memo without a service transfer for all eight SDK recipients',async t=>{
 let index=0;t.mock.method(Math,'random',()=>(index+0.5)/8);
 const f=custodyPromotionBuildFixture(t,{launchLamports:'0'}),fee=serviceFeeSnapshot({adminSettings:{serviceFees:f.pins.serviceFees}}),seen=new Set(),
  buybackIndex=pumpIdl.instructions.find(ix=>ix.name==='buy').accounts.length+1;
 assert.equal(f.pins.serviceFees.policy.launchLamports,'0');assert.equal(f.options.quote.amountLamports,'0');assert.equal(f.options.reviewedCost.serviceLamports,'0');
 assert.equal(f.options.quote.policyHash,fee.hash);assert.equal(f.options.promotionQuote.serviceFeeHash,fee.hash);
 for(index=0;index<8;index++){
  const built=await build(f.options),tx=built.transaction,instructions=TransactionMessage.decompile(tx.message,{addressLookupTableAccounts:[f.state.table]}).instructions,
   burn=decodeBurnCheckedInstruction(instructions[0]);
  assert(burn.data.amount>0n);assert.equal(String(burn.data.amount),f.options.nativeQuote.burnBaseUnits);assert.equal(built.registration.launchServiceFee.amountLamports,'0');
  assertZeroFinancialServiceTransfer(instructions,f.options);assert.equal(instructions[1].data[20],7);assert.equal(built.reserveTokens,'30000000');
  const recipient=String(instructions[4].keys[buybackIndex].pubkey);assert.equal(recipient,W4_PUMP_BUYBACK_RECIPIENTS[index]);seen.add(recipient);
  for(const key of W4_PUMP_BUYBACK_RECIPIENTS)assert(f.state.table.state.addresses.some(address=>String(address)===key));
  assert.equal(tx.message.version,0);assert.equal(tx.message.header.numRequiredSignatures,2);assert(tx.serialize().length<=1232);assert(tx.signatures.every(signature=>signature.every(byte=>byte===0)));
 }
 assert.equal(seen.size,8);assert.equal(f.state.sends,0);
});

test('zero SOL promotion construction keeps only the exact service memo when its data recipient aliases authority or a native Pump fee account',async t=>{
 for(const serviceRecipient of ['authority','pump-fee-recipient']){
  const f=custodyPromotionBuildFixture(t,{launchLamports:'0',serviceRecipient});
  assert.equal(f.options.quote.amountLamports,'0');assert.equal(f.options.quote.recipient,serviceRecipient==='authority'?f.pins.authority:String((await new OnlinePumpSdk(f.options.connection).fetchGlobal()).feeRecipient));
  const built=await build(f.options),instructions=TransactionMessage.decompile(built.transaction.message,{addressLookupTableAccounts:[f.state.table]}).instructions;
  assertZeroFinancialServiceTransfer(instructions,f.options);assert(decodeBurnCheckedInstruction(instructions[0]).data.amount>0n);assert(built.transaction.serialize().length<=1232);
  assert.equal(f.state.sends,0);
 }
});

test('zero SOL promotion construction still refuses a service treasury equal to its payer before native reads',async t=>{
 const f=custodyPromotionBuildFixture(t,{launchLamports:'0',serviceRecipient:'payer'});
 assert.equal(f.options.quote.amountLamports,'0');assert.equal(f.options.quote.recipient,String(f.payer.publicKey));
 await assert.rejects(build(f.options),/treasury|paying wallet/i);assert.equal(f.state.richReads,0);assert.equal(f.state.sends,0);
});
