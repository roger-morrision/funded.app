import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PublicKey} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID} from '@solana/spl-token';
import {carriedTokenSettlement,safeTokenSettlementAmount} from '../../server/v3-token-keeper.mjs';
import {loadFinalizedPairedBonusSettlement} from '../../server/daily-bonus-paired-settlement.mjs';
import {buildTokenSettlementInstruction,deriveTokenAccountsV3,deriveTokenClaimV3,deriveTokenLedgerV3,
  tokenDiscriminators} from '../../mint-router-v3-token.js';

const units=[500_000n,500_000n,500_000n,500_000n,0n,0n,0n];
const rates=[8_000_000n,...units];
const zero=()=>Array(8).fill(0n);
const key=n=>new PublicKey(new Uint8Array(32).fill(n));

test('carry keeper leaves prior dust backed and releases twenty tiny inputs without double counting',()=>{
  let settled=0n,paid=zero(),remainder=zero(),available=0n;
  for(let call=1;call<=20;call++){
    available++;
    const args={settled,paid,units,available,agency:true,carry:{remainder}};
    assert.equal(safeTokenSettlementAmount(args),1n);
    const plan=carriedTokenSettlement(args);
    if(call===1)assert.deepEqual([plan.allocated,plan.dust],[0n,1n]);
    if(call===20)assert.deepEqual([plan.allocated,plan.dust],[5n,0n]);
    paid=paid.map((n,i)=>n+plan.increments[i]); remainder=plan.remainder; settled++;
    available-=plan.allocated;
    assert.equal(available,plan.dust);
    assert.equal(safeTokenSettlementAmount({settled,paid,units,available,agency:true,carry:{remainder}}),0n);
  }
  assert.deepEqual(paid,[16n,1n,1n,1n,1n,0n,0n,0n]);
});

test('carry keeper refuses dust reuse, underbacking, inconsistent remainder and legacy accounting drift',()=>{
  const args={settled:1n,paid:zero(),units,available:1n,agency:true,carry:{remainder:rates}};
  assert.throws(()=>carriedTokenSettlement({...args,amount:1n}),/dust cannot/);
  assert.throws(()=>carriedTokenSettlement({...args,available:0n}),/custody backing/);
  assert.throws(()=>carriedTokenSettlement({...args,carry:{remainder:zero()}}),/inconsistent/);
  assert.throws(()=>safeTokenSettlementAmount({...args,carry:null}),/inconsistent/);
  assert.equal(safeTokenSettlementAmount({settled:0n,paid:zero(),units,available:20n,agency:true}),20n);
});

test('protected carry keeps the eighth category empty and rejects a forged agency remainder',()=>{
  const args={settled:1n,paid:zero(),units:units.slice(0,6),available:2n,agency:false,carry:{remainder:rates}};
  assert.equal(safeTokenSettlementAmount(args),1n);
  const changed=[...rates];changed[7]=1n;
  assert.throws(()=>safeTokenSettlementAmount({...args,carry:{remainder:changed}}),/inconsistent/);
});

function proofFixture({catchup=false,legacy=false,agency=true}={}){
  const program=key(10),mint=key(11),quote=key(12),authority=key(13),claimId=Buffer.alloc(32,1),signature='synthetic-finalized-signature';
  const gross=legacy?10n:1n,credits=legacy?[8n,2n,0n,0n,0n,0n,0n,0n]:catchup?[1n,1n,1n,1n,1n,0n,0n,0n]:zero();
  const allocation=credits.reduce((s,n)=>s+n,0n),owned=deriveTokenAccountsV3(program,mint,quote,TOKEN_PROGRAM_ID);
  const ix=buildTokenSettlementInstruction({programId:program,mint,quoteMint:quote,tokenProgram:TOKEN_PROGRAM_ID,authority,claimId,amount:gross,agency});
  const keys=[...new Map([...ix.keys.map(k=>k.pubkey),program].map(k=>[String(k),k])).values()];
  const at=k=>keys.findIndex(v=>v.equals(k));
  const tx={slot:1000,blockTime:1_700_000_000,transaction:{signatures:[signature],message:{staticAccountKeys:keys,header:{numRequiredSignatures:1},
    compiledInstructions:[{programIdIndex:at(program),accountKeyIndexes:ix.keys.map(k=>at(k.pubkey)),data:Buffer.from(ix.data)}]}},
    meta:{err:null,preTokenBalances:[],postTokenBalances:[]}};
  const token=(account,owner,before,after)=>{
    const row={accountIndex:at(account),mint:String(quote),owner:String(owner)};
    tx.meta.preTokenBalances.push({...row,uiTokenAmount:{amount:String(before)}});
    tx.meta.postTokenBalances.push({...row,uiTokenAmount:{amount:String(after)}});
  };
  token(owned.routerToken,owned.router,catchup?5n:gross,(catchup?5n:gross)-allocation);
  owned.vaultTokens.slice(0,agency?8:7).forEach((account,i)=>token(account,owned.vaults[i],0n,credits[i]));
  const claim=Buffer.alloc(144);createHash('sha256').update('account:MintClaimRecordV3').digest().subarray(0,8).copy(claim);claimId.copy(claim,8);mint.toBuffer().copy(claim,40);
  claim.writeBigUInt64LE(gross,72);credits.slice(0,7).forEach((n,i)=>claim.writeBigUInt64LE(n,80+i*8));claim.writeBigInt64LE(BigInt(tx.blockTime),136);
  const ledger=Buffer.alloc(legacy?233:353);Buffer.from(tokenDiscriminators.MintTokenLedgerV3,'hex').copy(ledger);
  mint.toBuffer().copy(ledger,8);quote.toBuffer().copy(ledger,40);
  const paid=legacy?credits:catchup?[16n,1n,1n,1n,1n,0n,0n,0n]:zero(),settled=legacy?10n:catchup?20n:1n;
  ledger.writeBigUInt64LE(settled,72);paid.forEach((n,i)=>ledger.writeBigUInt64LE(n,80+i*8));
  if(!legacy)(catchup?zero():rates).forEach((n,i)=>ledger.writeBigUInt64LE(n,233+i*8));
  const rows=new Map([[String(quote),{owner:TOKEN_PROGRAM_ID,data:Buffer.alloc(82)}],
    [String(deriveTokenClaimV3(program,mint,quote,claimId)),{owner:program,data:claim}],
    [String(deriveTokenLedgerV3(program,mint,quote)),{owner:program,data:ledger}]]);
  const connection={getTransaction:async()=>tx,getAccountInfo:async address=>rows.get(String(address))};
  return {tx,claim,ledger,keys,at,owned,connection,input:{connection,signature,programId:program,mint,quoteMint:quote,authority,agency}};
}

for(const mode of [{}, {catchup:true}, {legacy:true}, {agency:false}])test('finalized paired proof binds exact custody and claim with '+JSON.stringify(mode),async()=>{
  const f=proofFixture(mode),p=await loadFinalizedPairedBonusSettlement(f.input);
  assert.equal(p.balanceDeltaVerified,true);assert.equal(p.grossQuoteRaw,mode.legacy?'10':'1');
  assert.equal(p.allocatedQuoteRaw,mode.legacy?'10':mode.catchup?'5':'0');
  assert.deepEqual(await loadFinalizedPairedBonusSettlement(f.input),p);
});

function addSponsor(f,payer=key(99)){
  f.tx.transaction.message.staticAccountKeys.unshift(payer);
  f.tx.transaction.message.header.numRequiredSignatures=2;
  for(const ix of f.tx.transaction.message.compiledInstructions){ix.programIdIndex++;ix.accountKeyIndexes=ix.accountKeyIndexes.map(i=>i+1);}
  for(const row of [...f.tx.meta.preTokenBalances,...f.tx.meta.postTokenBalances])row.accountIndex++;
  return payer;
}

test('generic paired proof accepts a separate signed sponsor and trusted callers can pin its payer',async()=>{
  const f=proofFixture({catchup:true}),payer=addSponsor(f);
  assert.equal((await loadFinalizedPairedBonusSettlement(f.input)).balanceDeltaVerified,true);
  assert.equal((await loadFinalizedPairedBonusSettlement({...f.input,feePayer:payer})).balanceDeltaVerified,true);
  await assert.rejects(()=>loadFinalizedPairedBonusSettlement({...f.input,feePayer:f.input.authority}),/fee payer differs/);
  f.tx.transaction.message.header.numRequiredSignatures=1;
  await assert.rejects(()=>loadFinalizedPairedBonusSettlement({...f.input,feePayer:payer}),/authority did not sign/);
});

for(const mutation of ['gross','zero','receipt','credit','router','owner','payer','remainder','duplicate'])test('finalized carry proof refuses changed '+mutation,async()=>{
  const f=proofFixture({catchup:true});
  if(mutation==='gross')f.tx.transaction.message.compiledInstructions[0].data.writeBigUInt64LE(2n,40);
  if(mutation==='zero'){
    f.tx.transaction.message.compiledInstructions[0].data.writeBigUInt64LE(0n,40);f.claim.writeBigUInt64LE(0n,72);
  }
  if(mutation==='receipt')f.claim.writeBigUInt64LE(2n,80);
  if(mutation==='credit')f.tx.meta.postTokenBalances[2].uiTokenAmount.amount='2';
  if(mutation==='router')f.tx.meta.postTokenBalances[0].uiTokenAmount.amount='4';
  if(mutation==='owner')f.tx.meta.postTokenBalances[1].owner=String(key(99));
  if(mutation==='payer'){
    addSponsor(f);f.input.feePayer=f.input.authority;
  }
  if(mutation==='remainder')f.ledger.writeBigUInt64LE(1n,233);
  if(mutation==='duplicate')f.tx.meta.postTokenBalances.push(structuredClone(f.tx.meta.postTokenBalances[1]));
  await assert.rejects(()=>loadFinalizedPairedBonusSettlement(f.input));
});
