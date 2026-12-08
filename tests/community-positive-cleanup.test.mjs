import test from 'node:test';import assert from 'node:assert/strict';import bs58 from 'bs58';
import {Keypair,PublicKey,Transaction,SystemProgram} from '@solana/web3.js';import BN from 'bn.js';
import {TOKEN_2022_PROGRAM_ID,getAssociatedTokenAddressSync,createCloseAccountInstruction,AccountLayout} from '@solana/spl-token';
import {cleanupSellAmount,verifyCleanupSellReceipt,verifyCleanupRefundReceipt,createCleanupJournal,verifiedEmptyCleanupAta,validateCleanupState} from '../scripts/devnet-e2e/community-cleanup-journal.mjs';
import {submitTrade} from '../pump-trading.js';
function fixture(kind='sell'){
 const wallet=Keypair.generate(),funder=Keypair.generate().publicKey,mint=Keypair.generate().publicKey,ata=getAssociatedTokenAddressSync(mint,wallet.publicKey,false,TOKEN_2022_PROGRAM_ID);
 const tx=new Transaction({feePayer:wallet.publicKey,recentBlockhash:String(Keypair.generate().publicKey)});
 if(kind==='sell')tx.add(SystemProgram.transfer({fromPubkey:wallet.publicKey,toPubkey:funder,lamports:1}));
 else tx.add(createCloseAccountInstruction(ata,funder,wallet.publicKey,[],TOKEN_2022_PROGRAM_ID),SystemProgram.transfer({fromPubkey:wallet.publicKey,toPubkey:funder,lamports:995000}));
 tx.sign(wallet);const signature=bs58.encode(tx.signature),message=tx.compileMessage(),keys=message.accountKeys,pre=keys.map(()=>1000000),post=[...pre],wi=keys.findIndex(k=>k.equals(wallet.publicKey)),fi=keys.findIndex(k=>k.equals(funder));
 let ai=keys.findIndex(k=>k.equals(ata));
 const row={label:kind,signature,transactionBase64:tx.serialize().toString('base64'),attempted:true,tokenAmountRaw:'123456789',minimumNetLamports:'10000',wallet:String(wallet.publicKey),mint:String(mint),ata:String(ata),tokenProgram:String(TOKEN_2022_PROGRAM_ID),decimals:6,
  quote:{side:'sell',mint:String(mint),trader:String(wallet.publicKey),quoteMint:'So11111111111111111111111111111111111111112',tradeBps:100,feeRaw:'1000'},funder:String(funder),refundLamports:'995000',rentLamports:'767350',networkFeeCapLamports:'5000',budgetChargeLamports:kind==='sell'?'3006000':'5000'};
 if(kind==='sell'){
  // Include the sold ATA in this signed test receipt's actual message.
  tx.instructions[0].keys.push({pubkey:ata,isSigner:false,isWritable:true});tx.sign(wallet);row.signature=bs58.encode(tx.signature);row.transactionBase64=tx.serialize().toString('base64');
  const m=tx.compileMessage(),p=m.accountKeys.map(()=>1000000),q=[...p];ai=m.accountKeys.findIndex(k=>k.equals(ata));q[0]+=100000;
  return {wallet,funder,mint,ata,row,tx: {slot:9,transaction:{message:m,signatures:[row.signature]},meta:{err:null,fee:5000,preBalances:p,postBalances:q,
   preTokenBalances:[{accountIndex:ai,mint:String(mint),owner:String(wallet.publicKey),programId:String(TOKEN_2022_PROGRAM_ID),uiTokenAmount:{amount:'123456789',decimals:6}}],
   postTokenBalances:[{accountIndex:ai,mint:String(mint),owner:String(wallet.publicKey),programId:String(TOKEN_2022_PROGRAM_ID),uiTokenAmount:{amount:'0',decimals:6}}]}},status:{confirmationStatus:'finalized',err:null,slot:9}};
 }
 pre[ai]=767350;post[ai]=0;post[wi]=0;post[fi]=pre[fi]+995000+767350;
 return {wallet,funder,mint,ata,row,tx:{slot:9,transaction:{message,signatures:[signature]},meta:{err:null,fee:5000,preBalances:pre,postBalances:post}},status:{confirmationStatus:'finalized',err:null,slot:9}};
}
test('full genuine raw sell amount must round-trip through the production numeric API without changing one base unit',()=>{
 assert.equal(cleanupSellAmount('123456789',6),123.456789);assert.throws(()=>cleanupSellAmount('9007199254740993',6));assert.throws(()=>cleanupSellAmount('0',6));
});
test('a sale proves full token debit and positive net SOL credit, independently requiring the normal app fee receipt',async()=>{
 const f=fixture();let checked=0;const proof=await verifyCleanupSellReceipt({...f,verifyAppFee:async()=>{checked++;return {finalized:true,balanceDeltaVerified:true,signature:f.row.signature};}});
 assert.equal(proof.netCreditLamports,'100000');assert.equal(checked,1);
 for(const mutate of [g=>{g.tx.meta.postTokenBalances[0].uiTokenAmount.amount='1';},g=>{g.tx.meta.postBalances[0]-=200000;},g=>{g.status.slot++;},g=>{g.tx.transaction.signatures=['wrong'];}]){
  const g=fixture();mutate(g);await assert.rejects(verifyCleanupSellReceipt({...g,verifyAppFee:async()=>({finalized:true,balanceDeltaVerified:true,signature:g.row.signature})}));
 }
 await assert.rejects(verifyCleanupSellReceipt({...fixture(),verifyAppFee:async()=>({finalized:false})}));
});
test('close and refund prove only the empty canonical ATA rent plus exact native return to the fixed funder',()=>{
 const f=fixture('close-refund');assert.equal(verifyCleanupRefundReceipt(f).funderCreditLamports,'1762350');
 for(const mutate of [g=>{g.tx.meta.postBalances[0]=1;},g=>{g.row.funder=String(Keypair.generate().publicKey);},g=>{g.row.rentLamports='1';}]){const g=fixture('close-refund');mutate(g);assert.throws(()=>verifyCleanupRefundReceipt(g));}
});
test('cleanup journal persists exact signed wire before transport and unknown originals forbid another signature after restart',async()=>{
 const f=fixture(),state={version:1,mint:String(f.mint),wallet:String(f.wallet.publicKey),actions:{}};let disk=JSON.parse(JSON.stringify(state)),signs=0;
 const save=async()=>{disk=JSON.parse(JSON.stringify(state));},read=async()=>disk;
 const journal=createCleanupJournal({state,save,read});await journal.prepare('sell',async()=>{signs++;return f.row;});
 await journal.beforeSend(f.row.signature,Buffer.from(f.row.transactionBase64,'base64'));assert.equal(disk.actions.sell.attempted,true);
 const restarted=createCleanupJournal({state:JSON.parse(JSON.stringify(disk)),save,read});await assert.rejects(restarted.prepare('sell',async()=>{signs++;return f.row;}));assert.equal(signs,1);
 disk.actions=[];await assert.rejects(journal.beforeSend(f.row.signature,Buffer.from(f.row.transactionBase64,'base64')));
});
test('only the canonical initialized empty ATA owned by this graduator can be closed',()=>{
 const f=fixture(),data=Buffer.alloc(AccountLayout.span);AccountLayout.encode({mint:f.mint,owner:f.wallet.publicKey,amount:0n,delegateOption:0,delegate:PublicKey.default,state:1,isNativeOption:0,isNative:0n,delegatedAmount:0n,closeAuthorityOption:0,closeAuthority:PublicKey.default},data);
 const input={info:{owner:TOKEN_2022_PROGRAM_ID,executable:false,lamports:767350,data},mint:f.mint,wallet:f.wallet.publicKey,tokenProgram:TOKEN_2022_PROGRAM_ID};
 assert.equal(String(verifiedEmptyCleanupAta(input).ata),String(f.ata));
 for(const mutate of [b=>b.writeBigUInt64LE(1n,64),b=>b.fill(0,0,32),b=>b.fill(0,32,64),b=>{b[108]=2;}]){const changed={...input,info:{...input.info,data:Buffer.from(data)}};mutate(changed.info.data);assert.throws(()=>verifiedEmptyCleanupAta(changed));}
});
test('production submitTrade sell signs once and cannot reach transport before its cleanup wire is durable',async()=>{
 const f=fixture(),state={version:1,mint:String(f.mint),wallet:String(f.wallet.publicKey),actions:{}};let disk=JSON.parse(JSON.stringify(state)),signed=0,sent=0;
 const journal=createCleanupJournal({state,save:async()=>{disk=JSON.parse(JSON.stringify(state));},read:async()=>disk}),original=Transaction.from(Buffer.from(f.row.transactionBase64,'base64'));
 const quote={...f.row.quote,id:'frozen-sell',expiresAt:new Date(Date.now()+120000).toISOString()},amount=cleanupSellAmount(f.row.tokenAmountRaw,6);
 const prepared={side:'sell',mint:f.mint,user:f.wallet.publicKey,inputAmount:amount,slippagePercent:1,quoteMint:quote.quoteMint,quoteDecimals:9,tokenDecimals:6,outputAmount:new BN(100000),minimumOutputAmount:new BN(90000),instructions:original.instructions,feePolicy:{tradeReferralQuote:quote}};
 const connection={getLatestBlockhash:async()=>({blockhash:original.recentBlockhash,lastValidBlockHeight:100}),getSignatureStatuses:async()=>({value:[{confirmationStatus:'finalized',err:null,slot:9}]}),
  sendRawTransaction:async wire=>{const signature=bs58.encode(Transaction.from(wire).signature);await journal.beforeSend(signature,wire);assert.equal(disk.actions.sell.transactionBase64,Buffer.from(wire).toString('base64'));sent++;return signature;}};
 const provider={signTransaction:async tx=>{const row=await journal.prepare('sell',async()=>{signed++;tx.partialSign(f.wallet);return {...f.row,quote,signature:bs58.encode(tx.signature),transactionBase64:tx.serialize().toString('base64')};});return Transaction.from(Buffer.from(row.transactionBase64,'base64'));}};
 await submitTrade({connection,provider,side:'sell',mint:f.mint,user:f.wallet.publicKey,amount,preparedTrade:prepared,onPrepared:row=>journal.patch('sell',{lastValidBlockHeight:row.lastValidBlockHeight})});assert.equal(signed,1);assert.equal(sent,1);
 await assert.rejects(submitTrade({connection,provider,side:'sell',mint:f.mint,user:f.wallet.publicKey,amount,preparedTrade:prepared}));assert.equal(signed,1);assert.equal(sent,1);
});
test('cleanup budgets and corrupt JSON cannot authorize later close or replacement signatures',async()=>{
 const f=fixture(),state={version:1,mint:String(f.mint),wallet:String(f.wallet.publicKey),actions:{sell:{...f.row,label:'sell',attempted:true}}};
 assert.doesNotThrow(()=>validateCleanupState(state));state.actions.sell.budgetChargeLamports='1';assert.throws(()=>validateCleanupState(state));
 for(const invalid of [null,false,0,'',[]])assert.throws(()=>validateCleanupState({...state,actions:invalid}));
 const clean={version:1,mint:String(f.mint),wallet:String(f.wallet.publicKey),actions:{}};let built=0;
 await assert.rejects(createCleanupJournal({state:clean,save:async()=>{},read:async()=>clean}).prepare('close-refund',async()=>{built++;return fixture('close-refund').row;}));assert.equal(built,0);
});
