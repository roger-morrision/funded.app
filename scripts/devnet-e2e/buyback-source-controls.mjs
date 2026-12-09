// Root-owned one-source acceptance controls. These gates never sign or submit;
// they bind read-only evidence and immutable host lease identity to the caller.
import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
const ROLES=['mint','funder','authority','keeper'],STAGES=['fresh-collection-cost-guard','fresh-settlement-cost-guard','fresh-balance-liability-guard'];
const installations=new WeakSet();
const expectedIdentity=expected=>{
 assert(/^[a-f0-9]{40}$/.test(expected?.build||''));
 for(const role of ROLES)assert.equal(new PublicKey(expected[role]).toBase58(),expected[role]);
};
const fresh=(value,now,maxAge,label)=>{const time=Date.parse(value),age=now()-time;assert(Number.isFinite(time)&&age>=0&&age<maxAge,`${label} evidence is stale or absent.`);return time;};
export function requireCurrentCostGuard(row,expected,{now=Date.now}={}){
 expectedIdentity(expected);assert(row?.readOnly===true&&row.costOnly===true&&row.build===expected.build);
 for(const role of ROLES){assert.equal(row[role],expected[role],`Cost ${role} differs from review.`);assert.equal(row.audit?.[role],expected[role],`Balance ${role} differs from review.`);}
 fresh(row.checkedAt,now,30000,'Cost');fresh(row.audit?.checkedAt,now,30000,'Balance/liability');
 for(const name of STAGES){const found=row.stages?.filter(stage=>stage.stage===name);assert.equal(found?.length,1,'Every independent cost stage must be measured once.');
  const start=fresh(found[0].startedAt,now,30000,name),end=fresh(found[0].checkedAt,now,30000,name);assert(start<=end);}
 assert.equal(row.collection?.keeper,expected.keeper);assert.equal(row.settlement?.authority,expected.authority);
 assert(row.collection.capSatisfied===true&&row.collection.feeLamports==='5000'&&row.collection.payerDebitLamports==='5000');
 assert(row.settlement.capSatisfied===true&&BigInt(row.settlement.authorityMaximumLamports)<=5000000n);
 assert(row.audit.liabilitiesMeasured===true&&row.audit.liabilitiesClear===true&&row.audit.authorityPendingLamports==='0');
 assert(BigInt(row.audit.authorityBalanceLamports)-BigInt(row.settlement.authorityMaximumLamports)>=3000000000n);
 assert(BigInt(row.audit.funderBalanceLamports)>=120000000n);
 assert(row.transactionsSigned===0&&row.transactionsSubmitted===0&&row.ledgerWrites===0);return row;
}
export function requireCurrentLeaseProof(proof,lease,expected,{now=Date.now}={}){
 expectedIdentity(expected);assert(lease&&proof?.checked===true&&proof.paused===true&&proof.appPaused===false&&proof.watchdogActive===true);
 for(const name of ['appId','workerId'])assert(/^[a-f0-9]{64}$/.test(expected[name]||''));
 for(const name of ['build','appId','workerId']){assert.equal(lease[name],expected[name]);assert.equal(proof[name],expected[name]);}
 assert.equal(proof.deadlineAt,lease.deadlineAt);assert(Number.isFinite(Date.parse(lease.deadlineAt))&&now()<Date.parse(lease.deadlineAt)-30000,'Bounded lease lacks financial signing time.');
 const start=fresh(proof.startedAt,now,12000,'Host lease'),end=fresh(proof.checkedAt,now,12000,'Host lease');assert(start<=end);
 assert.deepEqual(lease.caps,{buyLamports:'120000000',authorityLamports:'5000000',keeperLamports:'5000',authorityFloorLamports:'3000000000',holdSeconds:285});return proof;
}
export function installBuybackSourcePostGuards({ctx,expected,getLease,refreshCost,verifyLease,journal,now=Date.now}){
 expectedIdentity(expected);assert(ctx?.api&&typeof ctx.api.post==='function'&&!installations.has(ctx.api));
 assert([getLease,refreshCost,verifyLease,journal].every(fn=>typeof fn==='function'));
 installations.add(ctx.api);const post=ctx.api.post.bind(ctx.api),admitted=new Set();let source=null;
 ctx.api.post=async(path,input,...options)=>{
  const operation=path==='/api/keeper/collect'?'collect':path==='/api/keeper/settle-v3'?'settle':null;
  if(!operation)return post(path,input,...options);
  assert.equal(input?.mint,expected.mint);assert(!admitted.has(operation),'Only one collection and one settlement POST are admitted.');admitted.add(operation);
  if(operation==='settle')assert(source&&input.collectionSignature===source,'Settlement must use the original admitted collection.');
  const cost=await refreshCost({operation,mint:expected.mint,collectionSignature:source});requireCurrentCostGuard(cost,expected,{now});
  const proof=await verifyLease({lease:getLease(),expected,operation});requireCurrentLeaseProof(proof,getLease(),expected,{now});
  await journal({event:'fresh-source-operation-admission',operation,mint:expected.mint,collectionSignature:source,cost,leaseProof:proof});
  // No awaited work may appear between these final checks and the actual POST.
  requireCurrentCostGuard(cost,expected,{now});requireCurrentLeaseProof(proof,getLease(),expected,{now});
  const response=await post(path,input,...options);
  if(operation==='collect'){source=response?.data?.signature||response?.data?.collectionSignature;assert(/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(source||''),'Reconcile the original collection journal before any further operation.');}
  await journal({event:'fresh-source-operation-response',operation,mint:expected.mint,collectionSignature:source,httpStatus:response?.status,
   status:response?.data?.status,settlementSignature:response?.data?.settlementSignature});
  return response;
 };return{get collectionSignature(){return source;}};
}
export function createBuybackSourceSigningGuard({expected,getLease,verifyLease,journal,now=Date.now}){
 expectedIdentity(expected);assert(typeof getLease==='function'&&typeof verifyLease==='function');
 return async({mint,payer,quoteExpiresAt})=>{
  assert.equal(mint,expected.mint);assert.equal(payer,expected.funder);
  const proof=await verifyLease({lease:getLease(),expected,operation:'buy-signing'});
  if(journal)await journal({event:'fresh-source-final-financial-signing-admission',mint,payer,quoteExpiresAt,leaseProof:proof});
  requireCurrentLeaseProof(proof,getLease(),expected,{now});
  assert(Date.parse(quoteExpiresAt)>now()+15000,'Reviewed quote expired before financial transaction signing.');
 };
}
