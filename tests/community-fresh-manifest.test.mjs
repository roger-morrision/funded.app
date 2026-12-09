import test from'node:test';import assert from'node:assert/strict';import{Keypair,PublicKey}from'@solana/web3.js';import bs58 from'bs58';
const api=await import('../scripts/devnet-e2e/community-fresh-manifest.mjs').catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return{};throw error;});
const proposal=()=>({version:1,scope:'fresh-archived-community-devnet',cluster:'devnet',runDirectoryHash:'e'.repeat(64),localRevision:'a'.repeat(40),deployedRevision:'b'.repeat(40),mint:String(Keypair.generate().publicKey),wallet:String(Keypair.generate().publicKey),phase:'proposal',identity:{source:'private-qa-keygen-v1',mintAbsent:true,walletBalanceLamports:'0'},deposit:{signature:bs58.encode(new Uint8Array(64).fill(1)),slot:10,afterSlot:9,amountLamports:'2000000000'},claimWindowSeconds:300});
test('fresh proposal pins public QA identities and immutable exact all-in limits',()=>{assert.equal(typeof api.createFreshManifest,'function');const m=api.createFreshManifest(proposal());assert.equal(m.limits.fundingLamports,'1147990000');assert.equal(api.freshBudget({manifest:m,funderBalance:'3137000001',transferFee:'10000',authorityBalance:'4000000000',authorityPending:'0',ownerBalance:'600000000',ownerPending:'0',otherSelectedMintMaximumLamports:'10000000'}).allInCeilingLamports,'1200000000');for(const mutate of [m=>m.claimWindowSeconds=2592000,m=>m.mint='BkLnJSsxPGhmbuXhKwtqhQ1C9Chwcp3Abe6hanRgWjuB',m=>m.cluster='mainnet-beta',m=>m.limits.fundingLamports='1148000000',m=>m.identity.mintAbsent=false]){const n=structuredClone(m);mutate(n);assert.throws(()=>api.assertFreshManifest(n));}});
test('funding requires a real new finalized deposit and protected balances including liabilities',async()=>{assert.equal(typeof api.verifyFreshDeposit,'function');const m=api.createFreshManifest(proposal());await assert.rejects(api.verifyFreshDeposit({manifest:m,connection:{getGenesisHash:async()=>m.genesisHash,getTransaction:async()=>null}}));for(const balances of [{funderBalance:'2284990000'},{authorityBalance:'3049999999'},{ownerBalance:'501999999'},{authorityPending:'1000000001'},{otherSelectedMintMaximumLamports:'200000000'}]){assert.throws(()=>api.freshBudget({manifest:m,funderBalance:'3137000001',transferFee:'10000',authorityBalance:'4000000000',authorityPending:'0',ownerBalance:'600000000',ownerPending:'0',otherSelectedMintMaximumLamports:'10000000',...balances}));}});
test('delivery latency gate uses actual variable leaf count and rejects insufficient unchanged window',()=>{assert.equal(typeof api.freshLatencyGate,'function');const good={captureMeasured:true,deliveryMeasured:true,captureEvidenceHash:'1'.repeat(64),deliveryEvidenceHash:'2'.repeat(64),leafCount:28,windowSeconds:300,captureSeconds:47,approvalAndOpenSeconds:52.482,waveSeconds:22.743,waveSize:4,settleTailSeconds:5,marginSeconds:30,evidenceAgeSeconds:10};assert(api.freshLatencyGate(good).projectedSeconds<270);assert.throws(()=>api.freshLatencyGate({...good,captureSeconds:186.81}));assert.throws(()=>api.freshLatencyGate({...good,leafCount:36}));assert.throws(()=>api.freshLatencyGate({...good,evidenceAgeSeconds:301}));assert.throws(()=>api.freshLatencyGate({...good,captureMeasured:false}));});
test('delivery readiness rejects an unsupported wave size that would falsely fit the frozen window',()=>{
 const evidence={captureMeasured:true,deliveryMeasured:true,captureEvidenceHash:'1'.repeat(64),deliveryEvidenceHash:'2'.repeat(64),leafCount:32,windowSeconds:300,captureSeconds:47,approvalAndOpenSeconds:52.482,waveSeconds:22.743,waveSize:4,settleTailSeconds:5,marginSeconds:30,evidenceAgeSeconds:10};
 assert.throws(()=>api.freshLatencyGate(evidence));
 for(const waveSize of[5,36])assert.throws(()=>api.freshLatencyGate({...evidence,waveSize}),/wave/i);
});
export{proposal};


test('fresh private keys are persisted once before public identity can authorize a proposal; partial or changed identity cannot be replaced',async()=>{assert.equal(typeof api.createFreshQaIdentity,'function');const{mkdtemp,mkdir,readFile,writeFile,realpath,rm}=await import('node:fs/promises'),{tmpdir}=await import('node:os'),{join,dirname}=await import('node:path'),base=await realpath(await mkdtemp(join(tmpdir(),'funded-fresh-keys-'))),directory=join(base,'.secrets','one-run'),revision='a'.repeat(40);try{await assert.rejects(api.createFreshQaIdentity({directory,runtimeRevision:revision,env:{}}));await mkdir(directory,{recursive:true});const first=await api.createFreshQaIdentity({directory,runtimeRevision:revision,env:{QA_COMMUNITY_FRESH_KEYGEN_APPROVED:revision}}),second=await api.createFreshQaIdentity({directory,runtimeRevision:revision,env:{QA_COMMUNITY_FRESH_KEYGEN_APPROVED:revision}});assert.deepEqual(first,second);assert.equal(first.source,'private-qa-keygen-v1');const wallet=Keypair.fromSecretKey(bs58.decode((await readFile(join(directory,'wallet.key'),'utf8')).trim()));assert.equal(String(wallet.publicKey),first.wallet);await writeFile(join(directory,'identity.json'),'null');await assert.rejects(api.createFreshQaIdentity({directory,runtimeRevision:revision,env:{QA_COMMUNITY_FRESH_KEYGEN_APPROVED:revision}}));}finally{const target=await realpath(base);assert.equal(dirname(target),await realpath(tmpdir()));await rm(target,{recursive:true,force:true});}});

test('new deposit acceptance proves its actual signed transfer, exact finalized credit and post-baseline slot',async()=>{const{Transaction,SystemProgram}=await import('@solana/web3.js'),m=api.createFreshManifest(proposal()),payer=Keypair.generate(),tx=new Transaction({feePayer:payer.publicKey,recentBlockhash:String(Keypair.generate().publicKey)}).add(SystemProgram.transfer({fromPubkey:payer.publicKey,toPubkey:new PublicKey(m.funder),lamports:2000000000}));tx.sign(payer);m.deposit.signature=bs58.encode(tx.signature);const message=tx.compileMessage(),keys=message.accountKeys,index=keys.findIndex(k=>String(k)===m.funder),before=keys.map(()=>1),after=keys.map(()=>1);before[0]=3000005000;after[0]=1000000000;before[index]=0;after[index]=2000000000;const receipt={slot:10,meta:{err:null,fee:5000,preBalances:before,postBalances:after},transaction:{signatures:[m.deposit.signature],message}},connection={getGenesisHash:async()=>m.genesisHash,getTransaction:async()=>receipt,getSignatureStatuses:async()=>({value:[{slot:10,err:null,confirmationStatus:'finalized'}]})};assert.equal((await api.verifyFreshDeposit({manifest:m,connection})).amountLamports,'2000000000');after[index]--;await assert.rejects(api.verifyFreshDeposit({manifest:m,connection}));after[index]++;connection.getGenesisHash=async()=> '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';await assert.rejects(api.verifyFreshDeposit({manifest:m,connection}));});

async function depositFixture({amount='5000000000',recipient}={}){
 const{Transaction,SystemProgram}=await import('@solana/web3.js'),input=proposal();input.deposit.amountLamports=amount;
 const manifest=api.createFreshManifest(input),payer=Keypair.generate(),destination=new PublicKey(recipient||manifest.funder);
 const tx=new Transaction({feePayer:payer.publicKey,recentBlockhash:String(Keypair.generate().publicKey)}).add(SystemProgram.transfer({fromPubkey:payer.publicKey,toPubkey:destination,lamports:BigInt(amount)}));tx.sign(payer);
 manifest.deposit.signature=bs58.encode(tx.signature);const message=tx.compileMessage(),keys=message.accountKeys,index=keys.findIndex(k=>k.equals(destination));
 const pre=keys.map(()=>0),post=keys.map(()=>0);pre[0]=Number(BigInt(amount)+1000005000n);post[0]=1000000000;post[index]=Number(amount);
 const receipt={slot:10,meta:{err:null,fee:5000,preBalances:pre,postBalances:post},transaction:{message,signatures:[manifest.deposit.signature]}},status={slot:10,err:null,confirmationStatus:'finalized'};
 const connection={getGenesisHash:async()=>manifest.genesisHash,getTransaction:async()=>receipt,getSignatureStatuses:async()=>({value:[status]})};
 return{manifest,receipt,status,connection,index};
}

test('genuine 2 SOL and 5 SOL deposits preserve their exact amounts and the unchanged lifecycle ceiling',async()=>{
 for(const amount of['2000000000','5000000000']){const f=await depositFixture({amount});assert.equal((await api.verifyFreshDeposit(f)).amountLamports,amount);assert.equal(f.manifest.limits.allInLamports,'1200000000');assert.equal(f.manifest.limits.fundingLamports,'1147990000');}
 for(const amount of['0','1999999999','-1','5e9',5000000000]){const input=proposal();input.deposit.amountLamports=amount;assert.throws(()=>api.createFreshManifest(input));}
});

test('a larger deposit still requires its exact declared signed transfer, recipient, network and finalized identity',async()=>{
 const mutations=[
  f=>{f.manifest.deposit.amountLamports='2000000000';},
  f=>{f.receipt.meta.postBalances[f.index]--;},
  f=>{f.receipt.transaction.signatures[0]=bs58.encode(Buffer.alloc(64,7));},
  f=>{f.receipt.transaction.message.recentBlockhash=String(Keypair.generate().publicKey);},
  f=>{f.connection.getGenesisHash=async()=> '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';},
  f=>{f.status.confirmationStatus='confirmed';},
  f=>{f.status.err={InstructionError:[0,'Custom']};},
  f=>{f.status.slot=11;},
  f=>{f.manifest.deposit.afterSlot=10;},
 ];
 for(const mutate of mutations){const f=await depositFixture();mutate(f);await assert.rejects(api.verifyFreshDeposit(f));}
 const wrongRecipient=await depositFixture({recipient:String(Keypair.generate().publicKey)});await assert.rejects(api.verifyFreshDeposit(wrongRecipient));
});
