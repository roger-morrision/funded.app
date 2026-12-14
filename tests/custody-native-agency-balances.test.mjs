import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair} from '@solana/web3.js';
import {NATIVE_MINT,TOKEN_PROGRAM_ID} from '@solana/spl-token';
const balances=await import('../server/custody-native-agency-balances.mjs').catch(e=>{if(e.code==='ERR_MODULE_NOT_FOUND')return{};throw e;});
function fixture(){
 const keys=Array.from({length:13},(_,n)=>String(Keypair.fromSeed(new Uint8Array(32).fill(n+1)).publicKey)),[authority,priceSigner,vault,quoteAta,baseAta,receipt,volume,poolQuote,feeAta,system,pool,baseMint,basePool]=keys,rents={receipt:'2000209',base:'2000165',volume:'2000256',wsol:'2000165'},rent=Object.values(rents).reduce((n,v)=>n+Number(v),0),pre=[10000000000,1000000,30000000,0,0,0,0,102000165,0,1,2000000,2000000,2000000],post=[pre[0]-10000-rent,pre[1],20000000,0,2000165,2000209,2000256,111997165,2003165,1,2000000,2000000,2000000];
 const token=(address,owner,amount,mint=String(NATIVE_MINT),decimals=9)=>({accountIndex:keys.indexOf(address),mint,owner,programId:String(TOKEN_PROGRAM_ID),uiTokenAmount:{amount:String(amount),decimals}}),meta={fee:10000,preBalances:pre,postBalances:post,preTokenBalances:[token(poolQuote,pool,100000000),token(basePool,pool,1000,baseMint,6)],postTokenBalances:[token(poolQuote,pool,109997000),token(feeAta,system,3000),token(basePool,pool,900,baseMint,6),token(baseAta,vault,0,baseMint,6)]};
 return{keys,meta,authority,priceSigner,vault,quoteAta,baseAta,receipt,volume,baseMint,baseTokenProgram:String(TOKEN_PROGRAM_ID),baseTokenAccounts:[basePool,baseAta],poolQuoteAta:poolQuote,wsolDestinations:[{address:poolQuote,owner:pool},{address:feeAta,owner:system}],rents,spentLamports:'10000000'};
}
test('agency transaction-local balances conserve principal persistent rent refunded quote rent and exact fee',()=>{
 assert.equal(typeof balances.verifyAgencyNativeBalanceChanges,'function');const f=fixture(),proof=balances.verifyAgencyNativeBalanceChanges(f);assert.equal(proof.authorityDebitLamports,'8010795');assert.equal(proof.rentLamports,'8000795');assert.equal(proof.principalLamports,'10000000');
 const donated=fixture();donated.meta.preBalances[3]=2500000;donated.meta.postBalances[2]+=2500000;assert.equal(balances.verifyAgencyNativeBalanceChanges(donated).principalLamports,'10000000');
 const concurrent=fixture();concurrent.meta.preBalances[7]+=777;concurrent.meta.postBalances[7]+=777;concurrent.meta.preTokenBalances[0].uiTokenAmount.amount=String(100000777);concurrent.meta.postTokenBalances[0].uiTokenAmount.amount=String(109997777);assert.equal(balances.verifyAgencyNativeBalanceChanges(concurrent).principalLamports,'10000000');
});
test('agency transaction-local native conservation rejects unrelated writable readonly offset and rent misattribution',()=>{
 assert.equal(typeof balances.verifyAgencyNativeBalanceChanges,'function');for(const change of [f=>f.meta.postBalances[9]++,f=>f.meta.postBalances[10]++,f=>{f.meta.postBalances[9]++;f.meta.postBalances[10]--;},f=>{f.meta.postBalances[4]++;f.meta.postBalances[0]--;},f=>f.meta.postTokenBalances[0].uiTokenAmount.amount='109997001',f=>f.meta.postTokenBalances.push({...f.meta.postTokenBalances[0],accountIndex:9}),f=>f.meta.preTokenBalances=[]]){const f=fixture();change(f);assert.throws(()=>balances.verifyAgencyNativeBalanceChanges(f),/native|balance|token|principal|rent|metadata/i);}
});
