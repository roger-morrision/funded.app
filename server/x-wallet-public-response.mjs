import assert from'node:assert/strict';
import{PublicKey,Transaction}from'@solana/web3.js';
import bs58 from'bs58';import nacl from'tweetnacl';
import{X_WALLET_MAX_PRIORITY}from'./x-wallet-reward-proof.mjs';
const own=(data,key)=>{const descriptor=Object.getOwnPropertyDescriptor(data,key);if(!descriptor)return undefined;assert(Object.hasOwn(descriptor,'value'),'Public X fields must be plain data.');return descriptor.value;};
const record=data=>{assert(data&&typeof data==='object'&&!Array.isArray(data)&&[Object.prototype,null].includes(Object.getPrototypeOf(data)));return data;};
const decimal=(v,positive=false)=>typeof v==='string'&&(positive?/^[1-9]\d{0,29}$/:/^(0|[1-9]\d{0,29})$/).test(v);
const key=v=>{assert(typeof v==='string'&&v.length<=44&&new PublicKey(v).toBase58()===v);return v;};
const hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
function identity(data,{mint,wallet}){key(mint);key(wallet);for(const name of['mint','wallet']){const value=own(data,name);if(value!==undefined)assert(value==={mint,wallet}[name],'Public X response identity differs.');}return{mint,wallet};}
function fees(data,out){
 for(const name of['knownUserNetworkFeesLamports']){const v=own(data,name);if(v!==undefined){assert(decimal(v));out[name]=v;}}
 for(const name of['unresolvedOriginal','feeSummaryUnavailable']){const v=own(data,name);if(v!==undefined){assert(typeof v==='boolean');out[name]=v;}}
 const coverage=own(data,'userFeeCoverage'),scope=own(data,'feeSummaryScope'),scopeHash=own(data,'outerClaimFeeScopeHash'),gross=own(data,'outerClaimGrossRewardLamports'),blocked=own(data,'blockingOriginalStatus');
 if(coverage!==undefined){assert(['complete-retained-originals','partial-lower-bound'].includes(coverage));out.userFeeCoverage=coverage;}
 if(scope!==undefined){assert(['captured-outer-claim','current-phase-context'].includes(scope));out.feeSummaryScope=scope;}
 if(scopeHash!==undefined){assert(scopeHash===null||hash(scopeHash));out.outerClaimFeeScopeHash=scopeHash;}
 if(gross!==undefined){assert(gross===null||decimal(gross,true));out.outerClaimGrossRewardLamports=gross;}
 if(blocked!==undefined){assert(blocked===null||['finalized-failed','wallet-approval-unusable'].includes(blocked));out.blockingOriginalStatus=blocked;}
 if(scope==='captured-outer-claim')assert(hash(scopeHash));if(scope==='current-phase-context')assert(scopeHash===undefined||scopeHash===null);
 if(out.feeSummaryUnavailable===true)assert(out.knownUserNetworkFeesLamports===undefined);
 return out;
}
export function projectXWalletPending(input,binding){
 const data=record(input),out={...identity(data,binding),status:'verification-pending'},status=own(data,'status'),code=own(data,'code');
 assert(status===undefined||status==='verification-pending');assert(code===undefined||['X_WALLET_ORIGINAL_PENDING','X_WALLET_PREFUNDING_REFUSED','V3_PROOF_TIMEOUT'].includes(code));out.code=code||'X_WALLET_PREFUNDING_REFUSED';
 const signature=own(data,'signature');if(signature!==undefined){assert(signature===null||typeof signature==='string'&&signature.length>=64&&signature.length<=88&&bs58.decode(signature).length===64&&bs58.encode(bs58.decode(signature))===signature);out.signature=signature;}
 const original=own(data,'originalOnly');assert(original===undefined||original===true);out.originalOnly=true;
 for(const name of['retryable','walletSignatureRetained','authoritySigningStarted']){const v=own(data,name);if(v!==undefined){assert(typeof v==='boolean');out[name]=v;}}
 out.retryable??=true;fees(data,out);
 if(out.blockingOriginalStatus==='wallet-approval-unusable')assert(out.retryable===false&&out.walletSignatureRetained===true&&out.authoritySigningStarted===false);
 out.error=out.blockingOriginalStatus==='wallet-approval-unusable'?'The saved wallet approval is not currently valid for submission. It remains retained for review; no replacement is authorized.':out.blockingOriginalStatus==='finalized-failed'?'The retained X original finalized with an on-chain failure. Its fee and receipt remain recorded; no replacement is authorized.':'This exact X claim needs its wallet approval or original receipt verification. Check the same claim before retrying.';
 assert(Buffer.byteLength(JSON.stringify(out))<=4096);return out;
}
export function projectXWalletApproval(input,binding){
 const data=record(input),out={...identity(data,binding),status:'awaiting-wallet-signature',mode:'x-recipient-wallet-v1'},read=name=>own(data,name);
 assert(read('status')==='awaiting-wallet-signature'&&read('mode')===out.mode&&hash(read('walletApprovalId')));out.walletApprovalId=read('walletApprovalId');const phase=read('phase');assert(['automation','vault','funding','reserve','cycle','payout'].includes(phase)&&(!binding.phases||binding.phases.includes(phase)));out.phase=phase;
 assert(read('recipient')===binding.wallet&&read('feePayer')===binding.wallet&&read('accountRentPayer')===binding.authority);key(binding.authority);out.recipient=binding.wallet;out.feePayer=binding.wallet;out.accountRentPayer=binding.authority;
 const encoded=read('transaction');assert(typeof encoded==='string'&&encoded.length<=1644&&/^[A-Za-z0-9+/]+={0,2}$/.test(encoded));const bytes=Buffer.from(encoded,'base64');assert(bytes.length<=1232&&bytes.toString('base64')===encoded);const tx=Transaction.from(bytes);assert(tx.signatures.length===2&&tx.signatures[0].signature===null&&String(tx.feePayer)===binding.wallet&&String(tx.signatures[1].publicKey)===binding.authority,'Only the exact public approval is exposable.');out.transaction=encoded;
 // An app-first approval already carries the app's valid signature; the wallet slot stays empty and it signs last.
 const presigned=read('authorityPresigned');assert(presigned===undefined||presigned===true);const appSig=tx.signatures[1].signature;
 if(presigned)assert(appSig&&nacl.sign.detached.verify(tx.serializeMessage(),appSig,new PublicKey(binding.authority).toBytes()),'The co-signed X approval lacks a valid app signature.');else assert(appSig===null,'Only the exact public unsigned approval is exposable.');
 if(presigned)out.authorityPresigned=true;
 for(const name of['amountLamports','grossRewardLamports','plannedRewardLamports']){const v=read(name);if(v!==undefined){assert(decimal(v,true));out[name]=v;}}
 assert(out.grossRewardLamports!==undefined||out.plannedRewardLamports!==undefined);const funding=read('fundingVerified');if(funding!==undefined){assert(funding===false);out.fundingVerified=false;}
 const fundingRecipient=read('fundingRecipient');if(fundingRecipient!==undefined)out.fundingRecipient=key(fundingRecipient);const principal=read('principalPayer');assert(['category-vault','reward-vault'].includes(principal));out.principalPayer=principal;
 for(const name of['quotedNetworkFeeLamports','maximumNetworkFeeLamports','maximumPriorityFeeLamports','maximumWalletDebitLamports','authorityAccountRentLamports']){const v=read(name);assert(decimal(v));out[name]=v;}
 assert(BigInt(out.quotedNetworkFeeLamports)>=10000n&&BigInt(out.quotedNetworkFeeLamports)<=BigInt(out.maximumNetworkFeeLamports)&&BigInt(out.maximumNetworkFeeLamports)<=10000n+BigInt(X_WALLET_MAX_PRIORITY)&&BigInt(out.maximumPriorityFeeLamports)<=BigInt(X_WALLET_MAX_PRIORITY)&&out.maximumWalletDebitLamports===out.maximumNetworkFeeLamports);
 const items=read('authorityAccountRentItems');assert(Array.isArray(items)&&items.length>0&&items.length<=16);out.authorityAccountRentItems=items.map(item=>{record(item);const size=own(item,'size'),lamports=own(item,'lamports');assert(Number.isSafeInteger(size)&&size>0&&size<=10000&&Number.isSafeInteger(lamports)&&lamports>0);return{size,lamports};});assert(String(out.authorityAccountRentItems.reduce((n,i)=>n+BigInt(i.lamports),0n))===out.authorityAccountRentLamports);
 fees(data,out);assert(out.blockingOriginalStatus!=='wallet-approval-unusable');const gross=out.outerClaimGrossRewardLamports??out.grossRewardLamports??out.plannedRewardLamports,known=out.knownUserNetworkFeesLamports;
 out.wholeClaimNetLamports=null;out.remainingPhaseFeeCoverage='unmeasured-until-required-phases-finish';if(known!==undefined){const complete=out.userFeeCoverage==='complete-retained-originals';out.estimatedNetAfterQuotedPhaseLamports=complete?String(BigInt(gross)-BigInt(known)-BigInt(out.quotedNetworkFeeLamports)):null;out.netAfterMaximumPhaseFeeLamports=complete?String(BigInt(gross)-BigInt(known)-BigInt(out.maximumNetworkFeeLamports)):null;out.quotedCostMeetsOrExceedsGross=BigInt(known)+BigInt(out.quotedNetworkFeeLamports)>=BigInt(gross);out.maximumCostMeetsOrExceedsGross=BigInt(known)+BigInt(out.maximumNetworkFeeLamports)>=BigInt(gross);}
 out.message=`Your receiving wallet pays this ${phase} transaction's network fee. Account rent is app-funded; payment remains unverified.`;assert(Buffer.byteLength(JSON.stringify(out))<=16384);return out;
}
export function refusedXWalletPublicResponse({mint,wallet}){return{status:'verification-pending',code:'X_WALLET_PUBLIC_RESPONSE_REFUSED',mint,wallet,originalOnly:true,retryable:false,error:'This X response could not be bound to the exact receiving wallet and public approval contract. Retain the original and check this same claim before approving.'};}
