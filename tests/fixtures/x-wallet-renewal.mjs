import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Keypair,PublicKey,Transaction} from '@solana/web3.js';
import bs58 from 'bs58';
import nacl from 'tweetnacl';
import {devnetPayoutContext} from '../readiness/devnet-payout-context.mjs';
import {allocationAuditHash as hash} from '../../server/allocation-audit-hash.mjs';
import {xPrefundingContext,xPrefundingStageTransaction,xPrefundingTarget} from '../../server/x-wallet-prefund-proof.mjs';
import {prepareWalletPaidClaim} from '../../server/wallet-paid-claim.mjs';
import {executeXWalletPrefunding} from '../../server/x-wallet-prefund.mjs';
const pair=n=>Keypair.fromSeed(new Uint8Array(32).fill(n));
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const disc=name=>createHash('sha256').update(name).digest().subarray(0,8);
export function renewalFixture(){
 const bank=devnetPayoutContext(),authority=pair(33),wallet=pair(38),creator=String(pair(34).publicKey),mint=String(bank.expected.mint),programId=String(bank.expected.programId);
 const sources=['312838','277758','222222'].map((amount,n)=>{const allocationPlan={status:'allocated-not-funded',creatorDirected:{xLamports:amount,xUserId:'123'}};
  return{source:bs58.encode(new Uint8Array(64).fill(11+n*2)),settlementSignature:bs58.encode(new Uint8Array(64).fill(12+n*2)),amount,allocationPlan,allocationHash:hash(allocationPlan)};});
 const launch={mint,cluster:'devnet',onchainVerified:true,creatorWallet:creator,xUserId:'123',pumpFeeRoute:{scope:'per-mint-v3',programId,initialAuthority:String(authority.publicKey),protocolSplit:{}}};
 const context=xPrefundingContext({programId,programDataSha256:bank.release.programDataSha256,authority:String(authority.publicKey),wallet:String(wallet.publicKey),mint,creator,split:{},recipients:[String(pair(35).publicKey),...Array(3).fill(String(PublicKey.default))],sources});
 const oldBlockhash=String(pair(89).publicKey),draftBlockhash=String(pair(90).publicKey),transaction=prepareWalletPaidClaim({wallet:context.wallet,blockhash:draftBlockhash,instructions:xPrefundingStageTransaction({context,phase:'funding'}).instructions});
 const walletApprovalId=hash({contextHash:context.hash,phase:'funding',transaction,feeLamports:10000,rentLamports:1000});
 const request={mint,mode:'x-recipient-wallet-v1',phase:'funding',walletApprovalId,transaction,quotedNetworkFeeLamports:'10000',maximumNetworkFeeLamports:'5010000',maximumPriorityFeeLamports:'5000000',maximumWalletDebitLamports:'5010000',authorityAccountRentLamports:'1000'};
 const tx=Transaction.from(Buffer.from(transaction,'base64'));tx.recentBlockhash=oldBlockhash;tx.partialSign(wallet);
 const old={version:1,schema:'x-recipient-wallet-original-v1',phase:'funding',contextHash:context.hash,state:'wallet-approved',request,walletApprovalId,blockhash:draftBlockhash,lastValidBlockHeight:500,rentLamports:1000,createdAt:'2026-12-11T09:34:09.475Z',walletSignedTransaction:tx.serialize({requireAllSignatures:false}).toString('base64')};
 const envelope={version:1,context,attempts:{funding:old}};
 let state={launches:{[mint]:launch},collections:Object.fromEntries(sources.map(s=>[s.source,{mint,signature:s.source,status:'collected',onchainVerified:true,cluster:'devnet',scope:'per-mint-v3',attribution:'mint-verified',programId}])),
  v3Settlements:Object.fromEntries(sources.map(s=>[s.source,{mint,status:'finalized',settlementSignature:s.settlementSignature,allocationPlan:s.allocationPlan,referralUpline:[]}])),
  v3CreatorRewardFunding:Object.fromEntries(sources.map(s=>[s.source,{status:'awaiting-wallet-signature',mode:'x-recipient-wallet-v1',mint,collectionSignature:s.source,amount:s.amount,recipient:context.intent.recipient,category:0,cluster:'devnet',programId,xWalletPreFunding:structuredClone(envelope)}]))};
 let queue=Promise.resolve();const store={read:async()=>structuredClone(state),update:fn=>{const work=queue.then(async()=>{const next=structuredClone(state),out=await fn(next);state=next;return out;});queue=work.catch(()=>{});return work;}};
 const f={context,old,store,wallet,authority,clock:Date.now(),rpc:[],signs:0,sends:0,ownerApprovals:0,latest:0,accounts:new Map(),receipts:new Map(),session:true};
 function data(phase){const i=context.intent,size={automation:233,vault:73,funding:121}[phase],d=Buffer.alloc(size);
  if(phase==='automation'){Buffer.from('668959b59cb1e7ba','hex').copy(d);[i.mint,i.creator,i.policy,...i.recipients].forEach((k,n)=>new PublicKey(k).toBuffer().copy(d,8+n*32));d[232]=PublicKey.findProgramAddressSync([Buffer.from('mint-automation-v3'),new PublicKey(i.mint).toBuffer()],new PublicKey(programId))[1];}
  else if(phase==='vault'){disc('account:RewardVault').copy(d);new PublicKey(context.authority).toBuffer().copy(d,8);new PublicKey(i.mint).toBuffer().copy(d,40);d[72]=PublicKey.findProgramAddressSync([Buffer.from('reward-vault-v1'),new PublicKey(context.authority).toBuffer(),new PublicKey(i.mint).toBuffer()],new PublicKey(programId))[1];}
  else{disc('account:MintWithdrawalV3').copy(d);Buffer.from(i.fundingId,'hex').copy(d,8);new PublicKey(i.mint).toBuffer().copy(d,40);new PublicKey(i.recipient).toBuffer().copy(d,73);d.writeBigUInt64LE(BigInt(i.amountLamports),105);}return d;}
 for(const phase of ['automation','vault'])f.accounts.set(String(xPrefundingTarget(context,phase)),{owner:new PublicKey(programId),executable:false,lamports:1000,data:data(phase)});
 const connection={...bank.connection,getGenesisHash:async()=>{f.rpc.push('genesis');return context.genesisHash;},getSlot:async()=>600,getBlockHeight:async()=>900,
  isBlockhashValid:async blockhash=>{f.rpc.push('blockhash');return{context:{slot:600},value:blockhash!==oldBlockhash};},
  getLatestBlockhash:async()=>{f.latest++;return{blockhash:String(pair(91).publicKey),lastValidBlockHeight:1000};},getFeeForMessage:async()=>({context:{slot:600},value:10000}),getBalance:async()=>4_000_000_000,
  getMinimumBalanceForRentExemption:async size=>size===0?1:1000,simulateTransaction:async()=>({context:{slot:600},value:{err:null}}),
  getSignatureStatuses:async signatures=>{f.rpc.push('statuses');return{context:{slot:600},value:signatures.map(s=>f.receipts.has(s)?{slot:600,confirmationStatus:'finalized',err:null}:null)};},
  getTransaction:async signature=>{f.rpc.push('transaction');return f.receipts.get(signature)||null;},
  getAccountInfo:async(address,config)=>f.accounts.get(String(address))||await bank.connection.getAccountInfo(address,config),
  getAccountInfoAndContext:async(address,config)=>{if(String(address)===context.intent.withdrawal){f.rpc.push('withdrawal');if(f.onWithdrawal)await f.onWithdrawal();return{context:{slot:600},value:f.accounts.get(String(address))||null};}return f.accounts.has(String(address))?{context:{slot:600},value:f.accounts.get(String(address))}:bank.connection.getAccountInfoAndContext(address,config);},
  sendRawTransaction:async bytes=>{f.sends++;const signed=Transaction.from(bytes),message=signed.compileMessage(),keys=message.accountKeys.map(String),target=context.intent.withdrawal;
   assert(signed.verifySignatures());const pre=keys.map(k=>k===target?0:4_000_000_000),post=[...pre],add=(k,n)=>{post[keys.indexOf(k)]+=n;};
   add(context.wallet,-10000);add(context.authority,-1000);add(target,1000);add(context.intent.sourceVault,-812818);add(context.intent.recipient,812818);
   const signature=bs58.encode(signed.signature);f.receipts.set(signature,{slot:600,transaction:{message,signatures:signed.signatures.map(s=>bs58.encode(s.signature))},meta:{err:null,fee:10000,preBalances:pre,postBalances:post}});
   f.accounts.set(target,{owner:new PublicKey(programId),executable:false,lamports:1000,data:data('funding')});return signature;}};
 f.connection=connection;
 f.admission={schema:'devnet-exact-x-approval-renewal-v1',admissionId:'owner-bk-funding-20261211',cluster:'devnet',phase:'funding',wallet:context.wallet,mint,
  contextHash:context.hash,sourceManifest:{mint,creator,sourceVault:context.intent.sourceVault,recipient:context.intent.recipient,withdrawal:context.intent.withdrawal,fundingId:context.intent.fundingId,totalAmountLamports:'812818',sources:context.intent.sources},
  priorWalletApprovalId:walletApprovalId,priorWalletSignature:bs58.encode(tx.signature),priorMessageHash:digest(tx.serializeMessage()),priorActualBlockhash:oldBlockhash,
  priorWalletWireSha256:digest(Buffer.from(old.walletSignedTransaction,'base64')),priorAttemptHash:hash(old),priorRequestHash:hash(request),priorEnvelopeHash:hash(envelope),
  memberRecordHashes:sources.map(s=>({source:s.source,hash:hash(state.v3CreatorRewardFunding[s.source])}))};
 f.getRecord=s=>{const rows=context.intent.sources.map(member=>s.v3CreatorRewardFunding[member.source]);assert(rows.every(r=>hash(r.xWalletPreFunding)===hash(rows[0].xWalletPreFunding)));return rows[0].xWalletPreFunding;};
 f.assertCurrent=async()=>{assert(f.session);if(f.onCurrent)await f.onCurrent();};
 f.renew=handler=>handler({store:f.store,connection,context,getRecord:f.getRecord,assertCurrent:f.assertCurrent,authorize:()=>f.session,input:f.input||{},now:()=>f.clock});
 f.run=(handler,input={},readOuterUserFees=f.readOuterUserFees??null)=>executeXWalletPrefunding({store:f.store,connection,context,authority:{publicKey:authority.publicKey,remoteSign:async message=>{f.signs++;return nacl.sign.detached(message,authority.secretKey);}},programId,approvedHash:context.programDataSha256,mint,launch,sources:context.intent.sources,wallet:context.wallet,input,expiresAt:f.clock+240000,readOuterUserFees,
  operationsRecipient:context.intent.recipients[0],verifyReadiness:async()=>({ready:f.session,protectedPolicy:true}),authorize:()=>f.session,now:()=>f.clock,renewExpiredApproval:handler,
  loadFunding:async input=>({signature:input.signature,amount:context.intent.amountLamports,feePayer:context.wallet,feeLamports:10000,balanceDeltaVerified:true,cluster:'devnet',genesisHash:context.genesisHash,programId,mint,recipient:context.intent.recipient,category:0,withdrawal:context.intent.withdrawal})});
 f.approve=response=>{f.ownerApprovals++;const tx=Transaction.from(Buffer.from(response.data.transaction,'base64'));tx.partialSign(wallet);return{walletApprovalId:response.data.walletApprovalId,walletSignedTransaction:tx.serialize({requireAllSignatures:false}).toString('base64')};};
 return f;
}
