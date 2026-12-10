// Offline deterministic public-key/signature fixtures only; no live key files.
import test from'node:test';import assert from'node:assert/strict';import{createHash}from'node:crypto';import{Keypair,PublicKey,SystemProgram}from'@solana/web3.js';import bs58 from'bs58';
import{devnetPayoutContext}from'./readiness/devnet-payout-context.mjs';
let api;try{api=await import('../server/x-wallet-prefund-proof.mjs');}catch(e){if(e.code!=='ERR_MODULE_NOT_FOUND')throw e;}
const pair=n=>Keypair.fromSeed(new Uint8Array(32).fill(n));
function fixture(){
 assert.equal(typeof api?.xPrefundingContext,'function');const authority=pair(33),wallet=pair(38),program=pair(1).publicKey,mint=pair(3).publicKey,creator=pair(34).publicKey;
 const intent={programId:String(program),programDataSha256:'c'.repeat(64),authority:String(authority.publicKey),wallet:String(wallet.publicKey),mint:String(mint),creator:String(creator),split:{},recipients:[String(pair(35).publicKey),...Array(3).fill('11111111111111111111111111111111')],sources:[{source:bs58.encode(new Uint8Array(64).fill(11)),settlementSignature:bs58.encode(new Uint8Array(64).fill(12)),amount:'200000',allocationHash:'a'.repeat(64)}]};
 return{intent,authority,wallet,context:api.xPrefundingContext(intent)};
}
test('unfunded context is canonical through JSONB key reordering and never pretends funding is finalized',()=>{
 const f=fixture();assert.equal(f.context.schema,'x-unfunded-wallet-fee-context-v1');assert.equal(f.context.fundingVerified,false);assert.equal(f.context.wallet,String(f.wallet.publicKey));assert(!Object.hasOwn(f.context,'fundingSignature'));assert.equal(f.context.intent.amountLamports,'200000');
 const reverse=x=>Array.isArray(x)?x.map(reverse):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).reverse().map(k=>[k,reverse(x[k])])):x;
 assert.deepEqual(api.xPrefundingContext(reverse(f.intent)),f.context);
 for(const edit of[x=>{x.wallet=x.authority;},x=>{x.sources[0].amount='0';},x=>{x.sources.push(x.sources[0]);},x=>{x.programDataSha256='wrong';}]){const input=structuredClone(f.intent);edit(input);assert.throws(()=>api.xPrefundingContext(input));}
});
test('automation vault and funding have exact receiving-wallet fee payer and fixed business/rent roles',()=>{
 const f=fixture();for(const[phase,size]of[['automation',233],['vault',73],['funding',121]]){const tx=api.xPrefundingStageTransaction({context:f.context,phase,blockhash:String(pair(91).publicKey)}),stage=api.inspectXPrefundingStage(tx,{context:f.context});assert.equal(String(tx.feePayer),String(f.wallet.publicKey));assert.equal(stage.phase,phase);assert.equal(stage.rentSize,size);assert.equal(tx.compileMessage().header.numRequiredSignatures,2);assert.equal(String(tx.compileMessage().accountKeys[0]),String(f.wallet.publicKey));}
});
test('changed wallet, extra transfer or mutated funding business instruction cannot become an approval',()=>{
 const f=fixture();for(const edit of[tx=>{tx.feePayer=f.authority.publicKey;},tx=>{tx.instructions[0].data[0]^=1;},tx=>{tx.add(SystemProgram.transfer({fromPubkey:f.wallet.publicKey,toPubkey:f.authority.publicKey,lamports:1}));}]){const tx=api.xPrefundingStageTransaction({context:f.context,phase:'funding',blockhash:String(pair(91).publicKey)});edit(tx);assert.throws(()=>api.inspectXPrefundingStage(tx,{context:f.context}));}
});
function nativeFixture(phase,{failed=false}={}){
 const f=fixture(),bank=devnetPayoutContext();f.context=api.xPrefundingContext({...f.intent,programDataSha256:bank.release.programDataSha256});const c=f.context,i=c.intent;
 const tx=api.xPrefundingStageTransaction({context:c,phase,blockhash:String(pair(91).publicKey)});tx.sign(f.wallet,f.authority);const message=tx.compileMessage(),keys=message.accountKeys.map(String),target=api.xPrefundingTarget(c,phase),size={automation:233,vault:73,funding:121}[phase],data=Buffer.alloc(size);
 const disc=name=>createHash('sha256').update(name).digest().subarray(0,8);
 if(phase==='automation'){Buffer.from('668959b59cb1e7ba','hex').copy(data);[i.mint,i.creator,i.policy,...i.recipients].forEach((k,n)=>new PublicKey(k).toBuffer().copy(data,8+n*32));data[232]=PublicKey.findProgramAddressSync([Buffer.from('mint-automation-v3'),new PublicKey(i.mint).toBuffer()],new PublicKey(c.programId))[1];}
 else if(phase==='vault'){disc('account:RewardVault').copy(data);new PublicKey(c.authority).toBuffer().copy(data,8);new PublicKey(i.mint).toBuffer().copy(data,40);data[72]=PublicKey.findProgramAddressSync([Buffer.from('reward-vault-v1'),new PublicKey(c.authority).toBuffer(),new PublicKey(i.mint).toBuffer()],new PublicKey(c.programId))[1];}
 else{disc('account:MintWithdrawalV3').copy(data);Buffer.from(i.fundingId,'hex').copy(data,8);new PublicKey(i.mint).toBuffer().copy(data,40);new PublicKey(i.recipient).toBuffer().copy(data,73);data.writeBigUInt64LE(BigInt(i.amountLamports),105);}
 const pre=keys.map(k=>k===String(target)?0:4000000000),post=[...pre],add=(address,n)=>{post[keys.indexOf(String(address))]+=n;};add(c.wallet,-10000);if(!failed){add(c.authority,-1000);add(target,1000);if(phase==='funding'){add(i.sourceVault,-200000);add(i.recipient,200000);}}
 const receipt={slot:600,transaction:{message,signatures:tx.signatures.map(s=>bs58.encode(s.signature))},meta:{err:failed?{InstructionError:[0,'SyntheticFailure']}:null,fee:10000,preBalances:pre,postBalances:post}};
 const connection={...bank.connection,getSignatureStatuses:async()=>({context:{slot:600},value:[{slot:600,confirmationStatus:'finalized',err:receipt.meta.err}]}),getTransaction:async()=>receipt,
  getAccountInfoAndContext:async(a,config)=>String(a)===String(target)?{context:{slot:600},value:{owner:new PublicKey(c.programId),executable:false,lamports:1000,data}}:bank.connection.getAccountInfoAndContext(a,config)};
 const attempt={version:1,schema:'x-recipient-wallet-original-v1',phase,contextHash:c.hash,transactionBase64:tx.serialize().toString('base64'),blockhash:tx.recentBlockhash,lastValidBlockHeight:999,feeLamports:10000,rentLamports:1000};
 const loadFunding=async input=>({signature:input.signature,amount:i.amountLamports,feePayer:c.wallet,feeLamports:10000,balanceDeltaVerified:true,cluster:'devnet',genesisHash:c.genesisHash,programId:c.programId,mint:i.mint,recipient:i.recipient,category:0,withdrawal:i.withdrawal});
 return{...f,connection,attempt,receipt,keys,data,verify:()=>api.verifyXPrefundingReceipt({connection,context:c,attempt,loadFunding})};
}
test('actual signed automation/vault/funding originals attribute receiving-wallet fee and authority rent independently',async t=>{
 t.mock.method(globalThis,'fetch',async()=>assert.fail('No network.'));for(const phase of['automation','vault','funding']){const f=nativeFixture(phase),proof=await f.verify();assert.equal(proof.feePayer,f.context.wallet);assert.equal(proof.feeLamports,10000);assert.equal(proof.authorityAccountRentLamports,'1000');assert.equal(proof.fundingVerified,phase==='funding');assert.equal(proof.finalized,true);assert.equal(proof.originalOnly,true);}
});
test('different rent/fee payer, changed program bytes and mutated original receipt cannot become funding-fee proofs',async()=>{
 for(const mutate of[f=>{f.receipt.meta.postBalances[f.keys.indexOf(f.context.wallet)]--;},f=>{f.receipt.meta.postBalances[f.keys.indexOf(f.context.authority)]-=10000;f.receipt.meta.postBalances[0]+=10000;},f=>{f.receipt.meta.fee++;},f=>{f.data[0]^=1;},f=>{f.context.programDataSha256='d'.repeat(64);}]){const f=nativeFixture('funding');mutate(f);await assert.rejects(f.verify());}
});
test('a finalized failed original records only its actual wallet fee and cannot claim setup or funding',async()=>{
 const f=nativeFixture('funding',{failed:true}),proof=await f.verify();assert.equal(proof.failed,true);assert.equal(proof.feeLamports,10000);assert.equal(proof.authorityAccountRentLamports,'0');assert.equal(proof.fundingVerified,false);assert.equal(proof.funded,undefined);
});
