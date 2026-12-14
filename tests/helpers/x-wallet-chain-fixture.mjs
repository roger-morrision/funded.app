// Self-contained synthetic finalized bank. Actual maintained builders, loader
// verification, SDK messages/signatures and durable store are used by callers.
import assert from 'node:assert/strict';import {createHash} from 'node:crypto';
import {Keypair,PublicKey,Transaction} from '@solana/web3.js';import bs58 from 'bs58';
import {buildRewardManifest,SOL_ASSET_MINT} from '../../reward-merkle.js';import {devnetPayoutContext} from '../readiness/devnet-payout-context.mjs';
import {xWalletContext,xWalletAddresses,inspectXWalletStage} from '../../server/x-wallet-reward-proof.mjs';
const pair=n=>Keypair.fromSeed(new Uint8Array(32).fill(n)),disc=n=>createHash('sha256').update('account:'+n).digest().subarray(0,8);
export function xWalletChainFixture({sourceId='source',fundingSignature='synthetic-finalized-funding',mint:overrideMint=null}={}){
 const base=devnetPayoutContext(),authority=pair(33),wallet=pair(38),program=base.expected.programId,mint=overrideMint?new PublicKey(overrideMint):base.expected.mint;
 const id='direct:x:'+sourceId,manifest=buildRewardManifest({cycleId:createHash('sha256').update('funded-direct-cycle-v1:'+id).digest('hex'),asset:'SOL',allocations:[{recipient:String(wallet.publicKey),amount:'200000'}]});
 const plan={id,kind:'x',cluster:'devnet',mint:String(mint),asset:'SOL',sourceId,fundingSignature,cutoffAt:1000,payoutAt:1000,manifest,status:'prepared',payments:{},feePayerMode:'recipient-wallet-v1',xClaim:{wallet:String(wallet.publicKey),userId:'synthetic-X-owner',sourceHash:'b'.repeat(64),fundingFeeProofs:[]}};
 const context=xWalletContext(plan,{programId:String(program),authority:String(authority.publicKey),programDataSha256:base.release.programDataSha256}),a=xWalletAddresses(plan,context),rows=new Map(),balances=new Map([[String(authority.publicKey),4000000000],[String(wallet.publicKey),2000000000]]),receipts=new Map();
 const info=(data,lamports=1000)=>({owner:program,executable:false,lamports,data});
 const vault=Buffer.alloc(73);disc('RewardVault').copy(vault);authority.publicKey.toBuffer().copy(vault,8);mint.toBuffer().copy(vault,40);vault[72]=a.vaultBump;rows.set(String(a.vault),info(vault,300000));
 const router=Buffer.alloc(74);Buffer.from('FUNDFEE1').copy(router);authority.publicKey.toBuffer().copy(router,41);rows.set(String(a.router),info(router));
 const f={base,authority,wallet,program,mint,plan,context,a,rows,balances,receipts,slot:600,sends:0,signs:0,approvals:[],latest:0};
 const read=async(address,config)=>{const row=rows.get(String(address))||await base.connection.getAccountInfo(address,config);if(!row)return null;return{...row,data:Buffer.from(row.data)};};
 const balance=async address=>rows.get(String(address))?.lamports??balances.get(String(address))??(await base.connection.getAccountInfo(address))?.lamports??0;
 const add=async(address,n)=>{const key=String(address);if(rows.has(key))rows.get(key).lamports+=n;else balances.set(key,(await balance(address))+n);};
 const connection={getAccountInfo:read,getAccountInfoAndContext:async(address,config)=>({context:{slot:f.slot},value:await read(address,config)}),
  getMultipleAccountsInfoAndContext:async(addresses,config)=>({context:{slot:f.slot},value:await Promise.all(addresses.map(x=>read(x,config)))}),
  getGenesisHash:async()=>context.genesisHash,getSlot:async()=>f.slot,getLatestBlockhash:async()=>{f.latest++;return{blockhash:String(pair(91).publicKey),lastValidBlockHeight:1000};},
  getBlockHeight:async()=>900,isBlockhashValid:async()=>({context:{slot:f.slot},value:true}),getBalance:balance,
  getMinimumBalanceForRentExemption:async n=>n===0?1:1000,getFeeForMessage:async()=>({context:{slot:f.slot},value:10000}),simulateTransaction:async()=>({context:{slot:f.slot},value:{err:null}}),
  getSignatureStatuses:async signatures=>({context:{slot:f.slot},value:signatures.map(s=>receipts.has(s)?{slot:receipts.get(s).slot,confirmationStatus:'finalized',err:null}:null)}),getTransaction:async s=>receipts.get(s)||null,
  sendRawTransaction:async bytes=>{
   const tx=Transaction.from(bytes);assert(tx.verifySignatures());assert.equal(String(tx.feePayer),context.wallet);const active=f.getPlan?await f.getPlan():plan,activeContext=xWalletContext(active,context),stage=inspectXWalletStage(tx,{plan:active,context:activeContext}),a=xWalletAddresses(active,activeContext),manifest=active.manifest,amount=BigInt(manifest.totalAmount),message=tx.compileMessage(),keys=message.accountKeys;
   const pre=await Promise.all(keys.map(balance));await add(wallet.publicKey,-10000);await add(authority.publicKey,-1000);const phase=stage.phase;
   if(phase==='reserve'){const data=Buffer.alloc(81);disc('RewardReserve').copy(data);a.vault.toBuffer().copy(data,8);new PublicKey(SOL_ASSET_MINT).toBuffer().copy(data,40);data[80]=PublicKey.findProgramAddressSync([Buffer.from('reward-reserve-v1'),a.vault.toBuffer(),new PublicKey(SOL_ASSET_MINT).toBuffer()],program)[1];rows.set(String(a.reserve),info(data));}
   else if(phase==='cycle'){
    const data=Buffer.alloc(174);disc('RewardCycle').copy(data);a.vault.toBuffer().copy(data,8);Buffer.from(manifest.cycleId,'hex').copy(data,40);Buffer.from(manifest.root,'hex').copy(data,72);new PublicKey(SOL_ASSET_MINT).toBuffer().copy(data,104);data.writeBigUInt64LE(amount,136);data.writeBigInt64LE(BigInt(active.cutoffAt),152);data.writeBigInt64LE(BigInt(active.payoutAt),160);data.writeUInt32LE(1,168);data[172]=PublicKey.findProgramAddressSync([Buffer.from('reward-cycle-v1'),a.vault.toBuffer(),Buffer.from(manifest.cycleId,'hex')],program)[1];data[173]=1;rows.set(String(a.cycle),info(data));rows.get(String(a.reserve)).data.writeBigUInt64LE(amount,72);
   }else if(phase==='payout'){
    await add(a.vault,-Number(amount));await add(wallet.publicKey,Number(amount));const data=Buffer.alloc(100);disc('RewardPayment').copy(data);a.cycle.toBuffer().copy(data,8);wallet.publicKey.toBuffer().copy(data,40);data.writeBigUInt64LE(amount,72);data.writeUInt32LE(0,80);data.writeBigInt64LE(1001n,84);data.writeBigUInt64LE(amount,92);rows.set(String(a.payment),info(data));rows.get(String(a.cycle)).data.writeBigUInt64LE(amount,144);rows.get(String(a.reserve)).data.writeBigUInt64LE(0n,72);
   }else throw Error('Fixture expects the genuinely funded existing vault.');
   const signature=bs58.encode(tx.signature),post=await Promise.all(keys.map(balance));f.slot++;f.sends++;f.wires||=[];f.wires.push(Buffer.from(bytes));receipts.set(signature,{slot:f.slot,transaction:{message,signatures:tx.signatures.map(s=>bs58.encode(s.signature))},meta:{err:null,fee:10000,preBalances:pre,postBalances:post}});return signature;
  }};
 f.connection=connection;f.signer={publicKey:authority.publicKey,remoteSign:async message=>{f.signs++;const{default:nacl}=await import('tweetnacl');return nacl.sign.detached(message,authority.secretKey);}};
 f.approve=async request=>{f.approvals.push(request);const tx=Transaction.from(Buffer.from(request.transaction,'base64'));tx.partialSign(wallet);return{walletApprovalId:request.walletApprovalId,walletSignedTransaction:tx.serialize({requireAllSignatures:false}).toString('base64')};};
 return f;
}
