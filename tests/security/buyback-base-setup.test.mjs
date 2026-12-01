import test from 'node:test';
import assert from 'node:assert/strict';
import {PublicKey,SystemProgram,ComputeBudgetProgram,TransactionInstruction,TransactionMessage,VersionedTransaction,AddressLookupTableAccount} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID,ASSOCIATED_TOKEN_PROGRAM_ID,NATIVE_MINT,getAssociatedTokenAddressSync,createAssociatedTokenAccountIdempotentInstruction} from '@solana/spl-token';
import {PUMP_AMM_PROGRAM_ID} from '@pump-fun/pump-swap-sdk';
import {v3BuybackFeeSetup,verifyV3BuybackAuthorityReserve} from '../../server/v3-buyback-setup.mjs';
import {createHash} from 'node:crypto';
import bs58 from 'bs58';
import {buildV3BuybackInstruction,V3_DEVNET_FUNDED_MINT,V3_DEVNET_FUNDED_POOL} from '../../server/v3-buyback-instruction.mjs';
import {loadFinalizedV3Buyback} from '../../server/v3-buyback-proof.mjs';
import {deriveMintPolicyV3,deriveMintVaultsV3,protocolGrossUnits} from '../../mint-router-v3.js';
import {deriveFeeRouter,buildExpectedFeeRouterAccountPrefix} from '../../fee-router.js';
import {priceConfigAddress} from '../../server/buyback-price-signer.mjs';
import {reviewBuyback} from '../../server/price-signer-review.mjs';
import {SOLANA_GENESIS} from '../../solana-network.js';

const key=n=>new PublicKey(new Uint8Array(32).fill(n)),authority=key(1),vault=key(2),mint=key(3);
function buy(program=TOKEN_PROGRAM_ID){
 const keys=Array.from({length:25},(_,i)=>({pubkey:key(i+10),isSigner:false,isWritable:false}));
 keys[1].pubkey=vault;keys[3].pubkey=mint;keys[11].pubkey=program;
 keys[5].pubkey=getAssociatedTokenAddressSync(mint,vault,true,program);
 for(const [owner,ata] of [[9,10],[18,17],[23,24]])keys[ata].pubkey=getAssociatedTokenAddressSync(NATIVE_MINT,keys[owner].pubkey,true,TOKEN_PROGRAM_ID);
 return new TransactionInstruction({programId:PUMP_AMM_PROGRAM_ID,keys,data:Buffer.from([102,6,61,18,1,218,235,234])});
}
for(const program of [TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID])test(`AMM setup creates canonical vault base ATA before router validation (${program})`,()=>{
 const instruction=buy(program),setup=v3BuybackFeeSetup({pumpBuyInstruction:instruction,authority});
 assert.equal(setup.length,4);
 const expected=createAssociatedTokenAccountIdempotentInstruction(authority,instruction.keys[5].pubkey,vault,mint,program);
 assert.deepEqual(setup[0],expected);
 assert.equal(setup[0].keys[2].isSigner,false,'off-curve vault never signs ATA creation');
 assert.deepEqual(setup.slice(1),v3BuybackFeeSetup({pumpBuyInstruction:instruction,authority,includeBaseAccount:false}));
});
test('base ATA setup rejects substituted custody and unsupported token programs',()=>{
 const wrong=buy();wrong.keys[5].pubkey=key(99);
 assert.throws(()=>v3BuybackFeeSetup({pumpBuyInstruction:wrong,authority}),/canonical.*base|base.*canonical/i);
 const unsupported=buy();unsupported.keys[11].pubkey=key(98);
 assert.throws(()=>v3BuybackFeeSetup({pumpBuyInstruction:unsupported,authority}),/token program/i);
});
test('four setup accounts retain the protected 3SOL authority reserve',async()=>{
 const signer=key(4),message=new TransactionMessage({payerKey:authority,recentBlockhash:String(key(5)),instructions:[new TransactionInstruction({programId:key(6),keys:[{pubkey:signer,isSigner:true,isWritable:false}],data:Buffer.alloc(0)})]}).compileToV0Message();
 const transaction=new VersionedTransaction(message),rent=1000,fee=10000;
 let balance=3000000000+fee+8*rent;
 const connection={getFeeForMessage:async()=>({value:fee}),getBalance:async()=>balance,getMinimumBalanceForRentExemption:async()=>rent};
 const args={connection,transaction,authority,priceSigner:signer,setupCount:4};
 const result=await verifyV3BuybackAuthorityReserve(args);assert.equal(result.ready,true);assert.equal(result.maximumRentLamports,'8000');
 balance--;assert.equal((await verifyV3BuybackAuthorityReserve(args)).ready,false);
 await assert.rejects(verifyV3BuybackAuthorityReserve({...args,setupCount:5}),/bounded/);
});

function finalizedFixture({historical=false,mutate=()=>{}}={}){
 const programId=key(80),sourceMint=key(81),creator=key(82),pump=buy();
 // The instruction builder supplies the canonical policy-derived vault.
 const vaultPlaceholder=buildVault(programId,sourceMint);
 pump.keys[0].pubkey=V3_DEVNET_FUNDED_POOL;pump.keys[1].pubkey=vaultPlaceholder;
 pump.keys[3].pubkey=V3_DEVNET_FUNDED_MINT;pump.keys[4].pubkey=NATIVE_MINT;
 pump.keys[5].pubkey=getAssociatedTokenAddressSync(V3_DEVNET_FUNDED_MINT,vaultPlaceholder,true);
 pump.keys[6].pubkey=getAssociatedTokenAddressSync(NATIVE_MINT,vaultPlaceholder,true);
 pump.keys[12].pubkey=TOKEN_PROGRAM_ID;pump.keys[13].pubkey=SystemProgram.programId;
 pump.keys[14].pubkey=ASSOCIATED_TOKEN_PROGRAM_ID;pump.keys[16].pubkey=PUMP_AMM_PROGRAM_ID;
 const input={programId,sourceMint,creator,authority,priceSigner:key(4),baseTokenProgram:TOKEN_PROGRAM_ID,buybackId:Buffer.alloc(32,9),spendableQuoteIn:'10000',minBaseAmountOut:'100',maxTotalDebit:'10000',pumpBuyInstruction:pump};
 const built=buildV3BuybackInstruction(input),setup=v3BuybackFeeSetup({pumpBuyInstruction:pump,authority,includeBaseAccount:!historical});mutate(setup);
 const message=new TransactionMessage({payerKey:authority,recentBlockhash:String(key(83)),instructions:[...setup,built.instruction]}).compileToV0Message();
 const keys=message.staticAccountKeys,idx=p=>keys.findIndex(k=>k.equals(p));
 const inner=(program,accounts,data)=>({programIdIndex:idx(program),accounts:accounts.map(idx),data:bs58.encode(data)});
 const exact=Buffer.alloc(25);Buffer.from([198,46,21,82,180,217,232,112]).copy(exact);exact.writeBigUInt64LE(10000n,8);exact.writeBigUInt64LE(100n,16);
 const burn=Buffer.alloc(10);burn[0]=15;burn.writeBigUInt64LE(200n,1);burn[9]=6;
 const row=Buffer.alloc(160);createHash('sha256').update('account:MintBuybackV3').digest().copy(row,0,0,8);
 built.buybackId.copy(row,8);sourceMint.toBuffer().copy(row,40);V3_DEVNET_FUNDED_MINT.toBuffer().copy(row,72);V3_DEVNET_FUNDED_POOL.toBuffer().copy(row,104);row.writeBigUInt64LE(10000n,136);row.writeBigUInt64LE(200n,144);row.writeBigInt64LE(1000n,152);
 const signature=bs58.encode(Buffer.alloc(64,7)),pre=keys.map(()=>1000),post=[...pre];pre[idx(built.vault)]=20000;post[idx(built.vault)]=10000;pre[idx(built.quoteAta)]=0;post[idx(built.quoteAta)]=0;
 const receipt={slot:1,transaction:{signatures:[signature],message},meta:{err:null,preBalances:pre,postBalances:post,innerInstructions:[{index:setup.length,instructions:[inner(PUMP_AMM_PROGRAM_ID,[built.pool,built.vault],exact),inner(TOKEN_PROGRAM_ID,[built.fundedAta,built.boughtMint,built.vault],burn),inner(TOKEN_PROGRAM_ID,[built.quoteAta,built.vault,built.vault],Buffer.from([9]))]}]}};
 return {...input,initialAuthority:authority,signature,connection:{getTransaction:async()=>receipt,getAccountInfo:async()=>({owner:programId,data:row})},verifyPolicy:async()=>({verified:true,withdrawnLamports:[0n,0n,0n,0n,0n,0n,10000n]}),fixture:{built,message,row}};
}
const buildVault=(program,mint)=>deriveMintVaultsV3(program,mint)[6];
for(const historical of [false,true])test(`finalized proof accepts complete ${historical?'historical fee-only':'base plus fee'} ATA setup`,async()=>{
 const proof=await loadFinalizedV3Buyback(finalizedFixture({historical}));assert.ok(proof);assert.equal(proof.spentLamports,'10000');
});
test('finalized proof rejects partial, reordered and mixed ATA setup sequences',async()=>{
 for(const mutate of [rows=>rows.pop(),rows=>rows.reverse(),rows=>rows.push(rows[0]),rows=>{rows[0].keys[2].pubkey=key(99);}]){
  assert.equal(await loadFinalizedV3Buyback(finalizedFixture({mutate})),null);
 }
});

function independentReviewFixture(computes,{mutate=()=>{}}={}){
 const f=finalizedFixture(),{programId,sourceMint,creator,priceSigner:signer,pumpBuyInstruction:pump}=f,{built,row}=f.fixture;
 const setup=v3BuybackFeeSetup({pumpBuyInstruction:pump,authority});mutate(setup);
 const instructions=[...computes,...setup,built.instruction],addresses=[...new Map(instructions.flatMap(ix=>ix.keys).filter(k=>!k.isSigner).map(k=>[String(k.pubkey),k.pubkey])).values()];
 const table=new AddressLookupTableAccount({key:key(85),state:{deactivationSlot:0xffffffffffffffffn,lastExtendedSlot:1,lastExtendedSlotStartIndex:0,authority,addresses}});
 const message=new TransactionMessage({payerKey:authority,recentBlockhash:String(key(83)),instructions}).compileToV0Message([table]);
 const transaction=new VersionedTransaction(message),disc=name=>createHash('sha256').update(name).digest().subarray(0,8);
 const info=(owner,data,lamports=1000,executable=false)=>({owner,data,lamports,executable}),loader=new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111');
 const dataKey=PublicKey.findProgramAddressSync([programId.toBuffer()],loader)[0],upgrade=key(84);
 const programData=Buffer.alloc(46);programData.writeUInt32LE(3);programData[12]=1;upgrade.toBuffer().copy(programData,13);
 const programBytes=Buffer.alloc(36);programBytes.writeUInt32LE(2);dataKey.toBuffer().copy(programBytes,4);
 const router=deriveFeeRouter(programId),routerBytes=Buffer.alloc(74);Buffer.from(buildExpectedFeeRouterAccountPrefix()).copy(routerBytes);authority.toBuffer().copy(routerBytes,41);routerBytes[73]=router.bump;
 const policy=deriveMintPolicyV3(programId,sourceMint),policyBytes=Buffer.alloc(249);disc('account:MintFeePolicyV3').copy(policyBytes);sourceMint.toBuffer().copy(policyBytes,8);creator.toBuffer().copy(policyBytes,40);authority.toBuffer().copy(policyBytes,72);
 const rates=protocolGrossUnits();rates.forEach((n,i)=>policyBytes.writeUInt32LE(n,104+i*4));policyBytes.writeBigUInt64LE(1000000n,128);[800000n,...rates.map(n=>BigInt(n)/10n)].forEach((n,i)=>policyBytes.writeBigUInt64LE(n,136+i*8));policyBytes[248]=policy.bump;
 const remaining=policyBytes.readBigUInt64LE(136+6*8),mintBytes=Buffer.alloc(82);mintBytes.writeBigUInt64LE(1000000n,36);mintBytes[44]=6;mintBytes[45]=1;
 const account=p=>{
  if(p.equals(programId))return info(loader,programBytes,1000,true);
  if(p.equals(dataKey))return info(loader,programData);
  if(p.equals(priceConfigAddress(programId)))return info(programId,Buffer.concat([disc('account:BuybackPriceConfig'),signer.toBuffer()]));
  if(p.equals(router.address))return info(programId,routerBytes);
  if(p.equals(policy.address))return info(programId,policyBytes);
  if(p.equals(built.vault))return info(SystemProgram.programId,Buffer.alloc(0),1000+Number(remaining));
  if(p.equals(V3_DEVNET_FUNDED_MINT))return info(TOKEN_PROGRAM_ID,mintBytes);
  return null;
 };
 const simulated=(owner,data,lamports=1000)=>({owner:String(owner),data:[data.toString('base64'),'base64'],lamports});
 const now=Date.now();let simulatedCount=0;
 const connection={getGenesisHash:async()=>SOLANA_GENESIS.devnet,getMultipleAccountsInfo:async ps=>ps.map(account),getAccountInfo:async p=>account(p),
  getSlot:async()=>10,getBlockTime:async()=>Math.floor(now/1000),isBlockhashValid:async()=>({value:true}),
  getAddressLookupTable:async()=>({value:table}),getMinimumBalanceForRentExemption:async()=>1000,getFeeForMessage:async()=>({value:10000}),getBalance:async()=>10000000000,
  simulateTransaction:async()=>{
   simulatedCount++;const afterMint=Buffer.from(mintBytes);afterMint.writeBigUInt64LE(999800n,36);
   const afterAta=Buffer.alloc(165);V3_DEVNET_FUNDED_MINT.toBuffer().copy(afterAta);built.vault.toBuffer().copy(afterAta,32);
   const afterPolicy=Buffer.from(policyBytes);afterPolicy.writeBigUInt64LE(10000n,192+6*8);
   return{value:{err:null,accounts:[simulated(SystemProgram.programId,Buffer.alloc(0),1000+Number(remaining)-10000),simulated(TOKEN_PROGRAM_ID,afterMint),simulated(TOKEN_PROGRAM_ID,afterAta),simulated(programId,row),simulated(programId,afterPolicy)]}};
  }};
 return{args:{connection,config:{cluster:'devnet',programId:String(programId),programDataSha256:createHash('sha256').update(programData).digest('hex'),upgradeAuthority:String(upgrade),authority:String(authority),mint:String(V3_DEVNET_FUNDED_MINT),pool:String(V3_DEVNET_FUNDED_POOL),maxOrderLamports:'10000'},signer,
  request:{cluster:'devnet',programId:String(programId),transaction:Buffer.from(transaction.serialize()).toString('base64')},now,
  marketQuote:async()=>({spendableQuoteIn:'10000',minBaseAmountOut:'100',baseTokenProgram:TOKEN_PROGRAM_ID,pumpBuyInstruction:pump,recipientChoices:[],curve:false})},simulations:()=>simulatedCount};
}
for(const computeCount of [1,2])test(`independent review accepts canonical base setup with ${computeCount} bounded compute instructions`,async()=>{
 const computes=[ComputeBudgetProgram.setComputeUnitLimit({units:350000}),...(computeCount===2?[ComputeBudgetProgram.setComputeUnitPrice({microLamports:1000})]:[])];
 const f=independentReviewFixture(computes),review=await reviewBuyback(f.args);assert.equal(review.simulatedSpent,'10000');assert.equal(f.simulations(),1);
});
test('independent review rejects noncanonical ATA setup before simulation',async()=>{
 const f=independentReviewFixture([ComputeBudgetProgram.setComputeUnitLimit({units:350000})],{mutate:rows=>rows.reverse()});
 await assert.rejects(reviewBuyback(f.args),/Noncanonical/);assert.equal(f.simulations(),0);
});
