// Synthetic engineering evidence. No live keys, RPC, native acceptance or owner
// generation permit; every proof must still pass the actual verifier.
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {Keypair,PublicKey,SystemProgram} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID,ExtensionType,getAccountLen} from '@solana/spl-token';
import bs58 from 'bs58';
import {SOLANA_GENESIS} from '../../solana-network.js';
import {deriveFeeRouter,FEE_ROUTER_POLICY_HASH_HEX} from '../../fee-router.js';
import {deriveAgencyPolicyV3,agencyProtocolUnits,agencyCategoryTargets} from '../../agency-mint-router-v3.js';
import {deriveMintAutomationV3} from '../../mint-automation-v3.js';
import {deriveTokenClaimV3,buildTokenSettlementInstruction} from '../../mint-router-v3-token.js';
import {buildPairedClaimIntent,buildPairedClaimTransaction,requirePairedClaimOriginal,pairedClaimDigest,pairedClaimPolicyHash} from '../../server/paired-claim-intent.mjs';
import {quotePairedClaimCosts} from '../../server/paired-claim-costs.mjs';

const seed=n=>Keypair.fromSeed(new Uint8Array(32).fill(n)),disc=name=>createHash('sha256').update('account:'+name).digest().subarray(0,8);
const info=(owner,data,lamports=1000)=>({owner:new PublicKey(owner),executable:false,data:Buffer.from(data),lamports});
const snapshot=a=>a?{owner:String(a.owner),executable:a.executable,lamports:String(a.lamports),dataBase64:a.data.toString('base64')}:null;
export async function pairedClaimFixture({kind='creator',token2022=false,phase='funding',level=1,identity=null,whole=false}={}){
 const keys={authority:seed(1),wallet:seed(kind==='creator'?3:2),creator:seed(3),program:seed(4),mint:seed(5),quote:seed(6),ops:seed(7),block:seed(9)};
 assert(typeof whole==='boolean'&&(!whole||phase==='funding'&&['creator','referral'].includes(kind)));
 if(identity){const names=['authority','creator','mint','programId','programData','generationId','sourceSlot','contextSlot'],d=Object.getOwnPropertyDescriptors(identity);assert(Object.getPrototypeOf(identity)===Object.prototype&&Reflect.ownKeys(d).length===names.length&&names.every(n=>d[n]?.enumerable&&'value'in d[n]),'Exact paired fixture identity data required.');assert((kind==='creator'||whole&&kind==='referral')&&Buffer.isBuffer(identity.programData)&&identity.programData.length>=45&&Number.isSafeInteger(identity.sourceSlot)&&identity.sourceSlot>0&&Number.isSafeInteger(identity.contextSlot)&&identity.contextSlot>identity.sourceSlot);Object.assign(keys,{authority:identity.authority,creator:identity.creator,wallet:kind==='creator'?identity.creator:keys.wallet,mint:identity.mint,program:{publicKey:new PublicKey(identity.programId)}});}
 const programId=String(keys.program.publicKey),mint=String(keys.mint.publicKey),creator=String(keys.creator.publicKey),authority=String(keys.authority.publicKey),wallet=String(keys.wallet.publicKey),quoteMint=String(keys.quote.publicKey);
 const tokenProgram=String(token2022?TOKEN_2022_PROGRAM_ID:TOKEN_PROGRAM_ID),category=kind==='referral'?level+1:0;
 const policy=deriveAgencyPolicyV3(programId,mint),policyData=Buffer.alloc(663);disc('MintAgencyPolicyV3').copy(policyData);keys.mint.publicKey.toBuffer().copy(policyData,8);keys.creator.publicKey.toBuffer().copy(policyData,40);keys.authority.publicKey.toBuffer().copy(policyData,72);
 agencyProtocolUnits().forEach((v,n)=>policyData.writeUInt32LE(v,104+n*4));policyData.writeUInt32LE(4000000,268);policyData.writeUInt32LE(4000000,whole?272:276);keys.ops.publicKey.toBuffer().copy(policyData,342);policyData.writeBigUInt64LE(1n,374);policyData[382]=policy.bump;
 // Existing rules codec recognizes the stored all-zero rule defaults.
 const {encodeAgencyRules}=await import('../../agency-rules-v3.js');encodeAgencyRules().copy(policyData,623);
 const loader=new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111'),programDataAddress=PublicKey.findProgramAddressSync([keys.program.publicKey.toBuffer()],loader)[0];
 const pd=identity?Buffer.from(identity.programData):Buffer.alloc(49);if(!identity){pd.writeUInt32LE(3);pd.writeBigUInt64LE(50n,4);pd[12]=1;seed(10).publicKey.toBuffer().copy(pd,13);pd.fill(7,45);}
 const executable=Buffer.alloc(36);executable.writeUInt32LE(2);programDataAddress.toBuffer().copy(executable,4);
 const total=100000n,targets=agencyCategoryTargets(total,agencyProtocolUnits()),claimId='a'.repeat(64),claimAddress=deriveTokenClaimV3(programId,mint,quoteMint,Buffer.from(claimId,'hex'));
 const amount=whole?(kind==='creator'?targets[0]/2n:targets[category]):100n;
 const claimData=Buffer.alloc(144);disc('MintClaimRecordV3').copy(claimData);Buffer.from(claimId,'hex').copy(claimData,8);keys.mint.publicKey.toBuffer().copy(claimData,40);claimData.writeBigUInt64LE(total,72);targets.slice(0,7).forEach((v,n)=>claimData.writeBigUInt64LE(v,80+n*8));claimData.writeBigInt64LE(1n,136);
 const {Transaction}=await import('@solana/web3.js');const sourceTx=new Transaction({feePayer:keys.authority.publicKey,recentBlockhash:String(keys.block.publicKey)}).add(buildTokenSettlementInstruction({programId,mint,quoteMint,tokenProgram,authority,claimId:Buffer.from(claimId,'hex'),amount:total,agency:true}));sourceTx.sign(keys.authority);const sourceSignature=bs58.encode(sourceTx.signature),sourceMessage=sourceTx.compileMessage(),sourceKeys=sourceMessage.accountKeys.map(String),sourcePre=sourceKeys.map(()=>1000),sourcePost=[...sourcePre];sourcePre[sourceKeys.indexOf(String(claimAddress))]=0;sourcePost[sourceKeys.indexOf(String(claimAddress))]=1000;
 const recipients=[String(keys.ops.publicKey),String(seed(2).publicKey),String(seed(11).publicKey),String(seed(12).publicKey)];
 if(kind==='referral')recipients[level]=wallet;
 const ledger={withdrawn:Array(8).fill('0'),released:Array(3).fill('0')};
 const context={cluster:'devnet',genesisHash:SOLANA_GENESIS.devnet,programId,programDataSha256:pairedClaimDigest(pd),authority,quoteMint,tokenProgram,decimals:6,
  policyHash:pairedClaimPolicyHash(info(programId,policyData),{programId,mint,creator,authority}),automationHash:null,recipients,slot:identity?.contextSlot??210,preparationSlot:identity?.contextSlot??200,ledger,
  sourceMembership:[{id:claimId,signature:sourceSignature,amountUnits:String(targets[category]),allocationHash:pairedClaimDigest(claimData)}]};
 const generation={generationId:identity?.generationId??'synthetic-generation-v1'},launch={mint,creatorWallet:creator,cluster:'devnet',onchainVerified:true,xUserId:'12345',pumpFeeRoute:{scope:'per-mint-v3',programId}},share={kind,level:kind==='referral'?level:undefined,claimable:String(amount)};
 const built=buildPairedClaimIntent({generation,context,launch,share,wallet,xUserId:kind==='x'?'12345':null}),intent=built.intent;
 const global=deriveFeeRouter(programId),header=Buffer.alloc(74);Buffer.from('FUNDFEE1').copy(header);header[8]=1;Buffer.from(FEE_ROUTER_POLICY_HASH_HEX,'hex').copy(header,9);keys.authority.publicKey.toBuffer().copy(header,41);header[73]=global.bump;
 const automationData=Buffer.alloc(233);disc('MintAutomationV3').copy(automationData);[mint,creator,intent.policyAddress,...recipients].forEach((k,n)=>new PublicKey(k).toBuffer().copy(automationData,8+n*32));automationData[232]=PublicKey.findProgramAddressSync([Buffer.from('mint-automation-v3'),keys.mint.publicKey.toBuffer()],keys.program.publicKey)[1];
 const vaultData=Buffer.alloc(73);disc('RewardVault').copy(vaultData);keys.authority.publicKey.toBuffer().copy(vaultData,8);keys.mint.publicKey.toBuffer().copy(vaultData,40);vaultData[72]=PublicKey.findProgramAddressSync([Buffer.from('reward-vault-v1'),keys.authority.publicKey.toBuffer(),keys.mint.publicKey.toBuffer()],keys.program.publicKey)[1];
 const mintData=Buffer.alloc(82);mintData.writeBigUInt64LE(1000000n,36);mintData[44]=6;mintData[45]=1;
 const token=(owner,amount)=>{const b=Buffer.alloc(token2022?getAccountLen([ExtensionType.ImmutableOwner]):165);keys.quote.publicKey.toBuffer().copy(b);new PublicKey(owner).toBuffer().copy(b,32);b.writeBigUInt64LE(BigInt(amount),64);b[108]=1;if(token2022){b[165]=2;b.writeUInt16LE(ExtensionType.ImmutableOwner,166);}return b;};
 const ledgerData=Buffer.alloc(353);Buffer.from('f24bd61b10120020','hex').copy(ledgerData);keys.mint.publicKey.toBuffer().copy(ledgerData,8);keys.quote.publicKey.toBuffer().copy(ledgerData,40);ledgerData.writeBigUInt64LE(total,72);targets.forEach((n,k)=>ledgerData.writeBigUInt64LE(n,80+k*8));
 const initial=new Map([[wallet,info(SystemProgram.programId,[],10000000000)],[authority,info(SystemProgram.programId,[],10000000000)],
  [quoteMint,info(tokenProgram,mintData)],[intent.policyAddress,info(programId,policyData)],[intent.addresses.global,info(programId,header)],
  [intent.automationAddress,phase==='automation'?null:info(programId,automationData)],[intent.addresses.rewardVault,phase==='vault'?null:info(programId,vaultData)],
  [intent.addresses.ledger,info(programId,ledgerData)],[intent.addresses.sourceToken,info(tokenProgram,token(intent.addresses.sourceOwner,targets[category]))],
  [intent.addresses.recipientToken,null],[intent.addresses.withdrawal,null],[intent.addresses.approval,null]]);
 const ataSize=token2022?getAccountLen([ExtensionType.ImmutableOwner]):165,rentExempt=[73,121,124,165,170,233].map(space=>({space,lamports:String(1000+space)}));
 const before={version:1,slot:identity?identity.contextSlot+10:220,blockhash:String(keys.block.publicKey),lastValidBlockHeight:500,accounts:Object.fromEntries([...initial].map(([a,v])=>[a,snapshot(v)])),rentExempt,networkFeeLamports:phase==='funding'?'10000':'5000',priority:{units:0,microLamports:'0'}};
 const transaction=buildPairedClaimTransaction({intent,phase,before});transaction.partialSign(keys.authority);if(phase==='funding')transaction.partialSign(keys.wallet);
 const original={transactionBase64:transaction.serialize().toString('base64')},parsed=requirePairedClaimOriginal({intent,phase,before,original});Object.assign(original,{messageHash:parsed.messageHash,wireHash:parsed.wireHash,signature:parsed.signature});
 const accounts=new Map([...initial].map(([a,v])=>[a,v?{...v,data:Buffer.from(v.data)}:null]));
 const withdrawal=Buffer.alloc(121);disc('MintWithdrawalV3').copy(withdrawal);Buffer.from(intent.withdrawalId,'hex').copy(withdrawal,8);keys.mint.publicKey.toBuffer().copy(withdrawal,40);withdrawal[72]=category;new PublicKey(intent.addresses.recipientOwner).toBuffer().copy(withdrawal,73);withdrawal.writeBigUInt64LE(amount,105);withdrawal.writeBigInt64LE(2n,113);
 const approved=Buffer.alloc(124);disc('MintWithdrawalApprovalV3').copy(approved);Buffer.from(intent.withdrawalId,'hex').copy(approved,8);keys.mint.publicKey.toBuffer().copy(approved,40);approved[72]=category;approved[73]=intent.beneficiary;keys.wallet.publicKey.toBuffer().copy(approved,74);approved.writeBigUInt64LE(amount,106);approved[114]=1;approved[115]=PublicKey.findProgramAddressSync([Buffer.from('mint-token-approval-v3'),keys.mint.publicKey.toBuffer(),keys.quote.publicKey.toBuffer(),Buffer.from(intent.withdrawalId,'hex')],keys.program.publicKey)[1];approved.writeBigInt64LE(2n,116);
 accounts.set(intent.automationAddress,info(programId,automationData));accounts.set(intent.addresses.rewardVault,info(programId,vaultData));
 if(phase==='funding'){
  accounts.set(intent.addresses.withdrawal,info(programId,withdrawal));if(kind==='referral')accounts.set(intent.addresses.approval,info(programId,approved));
  accounts.set(intent.addresses.sourceToken,info(tokenProgram,token(intent.addresses.sourceOwner,targets[category]-amount)));accounts.set(intent.addresses.recipientToken,info(tokenProgram,token(intent.addresses.recipientOwner,amount)));
  const l=accounts.get(intent.addresses.ledger).data;l.writeBigUInt64LE(amount,144+category*8);if(kind!=='referral'){l.writeBigUInt64LE(amount,208+(kind==='x'?2:0)*8);l.writeBigUInt64LE(targets[0]/2n,297);l.writeBigUInt64LE(targets[0]/2n,whole?305:313);l.writeBigUInt64LE(targets[0],345);}
 }
 const quote=quotePairedClaimCosts({intent,phase,before}),message=transaction.compileMessage(),allKeys=message.accountKeys.map(String),preBalances=allKeys.map(a=>initial.get(a)?.lamports??1000),postBalances=[...preBalances];
 for(const r of quote.rentItems){const n=allKeys.indexOf(r.address);preBalances[n]=0;postBalances[n]=Number(r.lamports);postBalances[allKeys.indexOf(r.payer)]-=Number(r.lamports);accounts.get(r.address).lamports=Number(r.lamports);}
 postBalances[allKeys.indexOf(quote.feePayer)]-=Number(before.networkFeeLamports);
 const balance=(address,owner,amount)=>({accountIndex:allKeys.indexOf(address),mint:quoteMint,owner,programId:tokenProgram,uiTokenAmount:{amount:String(amount),decimals:6}});
 const native={slot:identity?identity.contextSlot+100:300,blockTime:2,transaction:{message,signatures:transaction.signatures.map(s=>bs58.encode(s.signature))},meta:{err:null,fee:Number(before.networkFeeLamports),preBalances,postBalances,
  preTokenBalances:phase==='funding'?[balance(intent.addresses.sourceToken,intent.addresses.sourceOwner,targets[category])]:[],
  postTokenBalances:phase==='funding'?[balance(intent.addresses.sourceToken,intent.addresses.sourceOwner,targets[category]-amount),balance(intent.addresses.recipientToken,intent.addresses.recipientOwner,amount)]:[],loadedAddresses:{writable:[],readonly:[]}}};
 const sourceTokenAccounts=(await import('../../mint-router-v3-token.js')).deriveTokenAccountsV3(programId,mint,quoteMint,tokenProgram);
 const sourceBalance=(address,owner,amount)=>({accountIndex:sourceKeys.indexOf(String(address)),mint:quoteMint,owner:String(owner),programId:tokenProgram,uiTokenAmount:{amount:String(amount),decimals:6}});
 const allocated=targets.reduce((n,v)=>n+v,0n);
 const sourceNative={slot:identity?.sourceSlot??150,blockTime:1,transaction:{message:sourceMessage,signatures:sourceTx.signatures.map(s=>bs58.encode(s.signature))},meta:{err:null,fee:5000,preBalances:sourcePre,postBalances:sourcePost,
  preTokenBalances:[sourceBalance(sourceTokenAccounts.routerToken,sourceTokenAccounts.router,allocated),...targets.map((v,n)=>sourceBalance(sourceTokenAccounts.vaultTokens[n],sourceTokenAccounts.vaults[n],0))],
  postTokenBalances:[sourceBalance(sourceTokenAccounts.routerToken,sourceTokenAccounts.router,0),...targets.map((v,n)=>sourceBalance(sourceTokenAccounts.vaultTokens[n],sourceTokenAccounts.vaults[n],v))]}};
 let wrongGenesis=false,readSlot=identity?identity.contextSlot+200:400;
 const connection={getGenesisHash:async()=>wrongGenesis?'wrong':SOLANA_GENESIS.devnet,
  getTransaction:async signature=>signature===original.signature?native:signature===sourceSignature?sourceNative:null,
  getSignatureStatuses:async signatures=>({context:{slot:identity?readSlot:400},value:signatures.map(s=>({slot:s===original.signature?native.slot:sourceNative.slot,confirmationStatus:'finalized',err:null}))}),
  getAccountInfoAndContext:async a=>({context:{slot:readSlot},value:String(a)===programId?{...info(loader,executable),executable:true}:String(a)===String(programDataAddress)?info(loader,pd):String(a)===String(claimAddress)?info(programId,claimData):accounts.get(String(a))??null}),
  getMultipleAccountsInfoAndContext:async addresses=>({context:{slot:readSlot},value:addresses.map(a=>accounts.get(String(a))??null)})};
 const pins={generationId:intent.generationId,intentHash:built.intentHash,phase,wireHash:original.wireHash,signature:original.signature};
 const changeBefore=(a,data)=>{before.accounts[a].dataBase64=data.toString('base64');accounts.get(a).data=Buffer.from(data);};
 function mutate(mode){
  const destination=native.meta.postTokenBalances[1],source=native.meta.preTokenBalances[0];
  if(mode==='genesis')wrongGenesis=true;if(mode==='code')pd[pd.length-1]^=1;if(mode==='code-slot')pd.writeBigUInt64LE(300n,4);if(mode==='stale-context')readSlot=299;if(mode==='later-context')readSlot=500;
  if(mode==='withdrawal-size')accounts.get(intent.addresses.withdrawal).data=withdrawal.subarray(0,120);
  if(mode==='withdrawal-id')accounts.get(intent.addresses.withdrawal).data[8]^=1;if(mode==='withdrawal-amount')accounts.get(intent.addresses.withdrawal).data.writeBigUInt64LE(101n,105);if(mode==='withdrawal-recipient')accounts.get(intent.addresses.withdrawal).data[73]^=1;
  if(mode==='token-credit')destination.uiTokenAmount.amount='99';if(mode==='token-debit')source.uiTokenAmount.amount=String(targets[category]+1n);
  if(mode==='token-owner')destination.owner=authority;if(mode==='token-mint')destination.mint=mint;if(mode==='token-program')destination.programId=programId;if(mode==='token-decimals')destination.uiTokenAmount.decimals=5;
  if(mode==='token-overflow'){const big=1n<<64n;source.uiTokenAmount.amount=String(big+amount);native.meta.postTokenBalances[0].uiTokenAmount.amount=String(big);}
  if(mode==='extra-token')native.meta.postTokenBalances.push({...destination,accountIndex:allKeys.indexOf(intent.policyAddress)});
  if(mode==='fee')native.meta.fee++;if(mode==='rent-payer'){native.meta.postBalances[allKeys.indexOf(wallet)]--;native.meta.postBalances[allKeys.indexOf(authority)]++;}
  if(mode==='extra-native')native.meta.postBalances[allKeys.indexOf(intent.addresses.global)]++;
  if(mode==='message')native.transaction.message.recentBlockhash=String(seed(99).publicKey);
  if(mode==='source')claimData[80+category*8]^=1;
  if(mode==='source-token-credit')sourceNative.meta.postTokenBalances[category+1].uiTokenAmount.amount=String(targets[category]+1n);
  if(mode==='approval-size')accounts.get(intent.addresses.approval).data=approved.subarray(0,123);if(mode==='approval-consumed')accounts.get(intent.addresses.approval).data[114]=0;if(mode==='approval-beneficiary')accounts.get(intent.addresses.approval).data[73]^=1;
  if(mode==='mint-extension')changeBefore(quoteMint,Buffer.concat([mintData,Buffer.alloc(84),Buffer.from([1,0,0,0])]));
  if(['frozen-token','delegated-token','unsupported-account-extension'].includes(mode)){const a=intent.addresses.sourceToken,b=Buffer.from(accounts.get(a).data);if(mode==='frozen-token')b[108]=2;if(mode==='delegated-token'){b.writeUInt32LE(1,72);keys.wallet.publicKey.toBuffer().copy(b,76);b.writeBigUInt64LE(1n,121);}if(mode==='unsupported-account-extension')b.writeUInt16LE(99,166);changeBefore(a,b);}
 }
 return{intent,before,original,expectedContext:context,connection,phase,keys,accounts,transaction,native,context,generation,launch,share,wallet,pins,mutate,ataRent:String(1000+ataSize)};
}
