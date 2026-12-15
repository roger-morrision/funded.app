// Extends the Standard synthetic launch bank with signed migration evidence.
// The reviewed deployment's public upgrade owner has no signing material here.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Keypair,PublicKey,Transaction,TransactionInstruction} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID,NATIVE_MINT} from '@solana/spl-token';
import {PUMP_PROGRAM_ID} from '@pump-fun/pump-sdk';
import {PUMP_AMM_PROGRAM_ID,canonicalPumpPoolPda} from '@pump-fun/pump-swap-sdk';
import bs58 from 'bs58';
import {richAssetsAddress} from '../../rich-assets.js';
import {configuredDevnetProgram} from '../../configured-devnet-program.js';
import {custodyNativeCommunityFixture} from './custody-native-community-fixture.mjs';

const key=n=>Keypair.fromSeed(new Uint8Array(32).fill(n)).publicKey;
const disc=n=>createHash('sha256').update('global:'+n).digest().subarray(0,8);
export async function migrationBank(f){
 const mint=f.input.mint.publicKey,creator=f.input.creator,eligibility=key(38),recipient=key(39),holder=key(41);
 const pool=canonicalPumpPoolPda(mint,NATIVE_MINT),program=new PublicKey(f.policy.generation.deployment.programId);
 const migration=new Transaction({feePayer:creator.publicKey,recentBlockhash:String(key(42))}).add(new TransactionInstruction({
  programId:PUMP_PROGRAM_ID,keys:[mint,pool,PUMP_AMM_PROGRAM_ID,NATIVE_MINT].map(pubkey=>({pubkey,isSigner:false,isWritable:false})),data:disc('migrate_v2')}));
 migration.sign(creator);
 const message=migration.compileMessage(),at=k=>message.accountKeys.findIndex(p=>p.equals(k)),signature=bs58.encode(migration.signature);
 f.clock.slot+=100;
 const slot=f.clock.slot,blockTime=f.transactions.get((await f.store.read()).launches[String(mint)].signature).blockTime+20;
 const tx={slot,blockTime,transaction:{signatures:[signature],message},meta:{err:null,innerInstructions:[{index:0,instructions:[{
  programIdIndex:at(PUMP_AMM_PROGRAM_ID),accounts:[at(pool),0,0,at(mint),at(NATIVE_MINT)],data:bs58.encode(disc('create_pool'))}]}]}};
 f.transactions.set(signature,tx);
 const mi=Buffer.alloc(82),ti=Buffer.alloc(165),assets=Buffer.alloc(177);
 mi[45]=1;mi.writeBigUInt64LE(1000n,36);
 eligibility.toBuffer().copy(ti);recipient.toBuffer().copy(ti,32);ti.writeBigUInt64LE(1000n,64);ti[108]=1;
 Buffer.from('aac69639f52c60c5','hex').copy(assets);eligibility.toBuffer().copy(assets,8);pool.toBuffer().copy(assets,40);
 TOKEN_PROGRAM_ID.toBuffer().copy(assets,72);assets.writeBigUInt64LE(1n,104);creator.publicKey.toBuffer().copy(assets,113);
 const save=(address,data,owner=TOKEN_PROGRAM_ID)=>f.accounts.set(String(address),{data,owner,lamports:2000000,executable:false});
 save(richAssetsAddress(program),assets,program);save(eligibility,mi);save(holder,ti);save(pool,Buffer.alloc(1),PUMP_AMM_PROGRAM_ID);
 const priorSignatures=f.connection.getSignaturesForAddress?.bind(f.connection);
 Object.assign(f.connection,{
  getSignaturesForAddress:async(address,options,commitment)=>address.equals(pool)
   ?[{signature,slot,err:null}]:priorSignatures?.(address,options,commitment)??[],
  getTokenLargestAccounts:async()=>({context:{slot},value:[{address:holder}]}),
  getMultipleAccountsInfoAndContext:async keys=>({context:{slot:keys.some(k=>k.equals(eligibility))?slot:f.clock.slot+1},
   value:keys.map(k=>f.accounts.get(String(k))||null)}),
  getBlocks:async()=>[],getParsedBlock:async()=>assert.fail('Exact same-slot migration requires no replay blocks.'),
 });
 return signature;
}

export function installCommunityBank(f,record){
 const deployment=f.policy.generation.deployment;
 const bank=custodyNativeCommunityFixture({authoritySeed:12,creatorSeed:31,programId:deployment.programId,mintAddress:record.mint,
  token2022:true,tokenDecimals:6,snapshotSlot:record.snapshot.slot,snapshotBlockTime:record.snapshot.blockTime,
  appOwnerPublicKey:configuredDevnetProgram('devnet',deployment.programId).upgradeAuthority,capturedSnapshot:record.snapshot,
  migrationSignature:record.migrationSignature,reservedTokens:record.reservedTokens,claimWindowSeconds:record.manifest.claimWindowSeconds});
 assert.deepEqual(bank.record.manifest,record.manifest);
 for(const address of [bank.program,bank.programData,bank.mint,bank.source])bank.rows.set(String(address),f.accounts.get(String(address)));
 f.clock.slot=bank.slot;
 for(const info of f.accounts.values()){info.lamports??=2000000;info.executable??=false;}
 const account=p=>bank.rows.get(String(p))||f.accounts.get(String(p))||null;
 const tx=s=>bank.transactions.get(s)||f.transactions.get(s)||null;
 const context={slot:f.clock.slot};
 Object.assign(f.connection,{
  getAccountInfo:async p=>account(p),getAccountInfoAndContext:async p=>({context,value:account(p)}),
  getMultipleAccountsInfoAndContext:async keys=>({context,value:keys.map(account)}),getMultipleAccountsInfo:async keys=>keys.map(account),
  getTransaction:async s=>tx(s),getParsedTransaction:async s=>tx(s),
  getSignatureStatus:async s=>({context,value:(await f.connection.getSignatureStatuses([s])).value[0]}),
  getProgramAccounts:async (program,{filters})=>{
   assert(program.equals(bank.program)&&filters.some(q=>q.dataSize===92));
   return Array.from(bank.rows,([address,account])=>({pubkey:new PublicKey(address),account}))
    .filter(({account})=>account.owner.equals(program)&&account.data.length===92);
  },
  getSignatureStatuses:async signatures=>({context,value:signatures.map(s=>{const found=tx(s);return found?{slot:found.slot,err:found.meta.err,confirmationStatus:'finalized'}:null;})}),
  getBalanceAndContext:async p=>({context,value:bank.balances.get(String(p))??account(p)?.lamports??0}),
  getMinimumBalanceForRentExemption:async space=>bank.rent(space),getFeeForMessage:async()=>({context,value:5000}),
  isBlockhashValid:async()=>({context,value:true}),getBlockHeight:async()=>1000,
  getLatestBlockhashAndContext:async()=>({context,value:{blockhash:String(key(40)),lastValidBlockHeight:2000}}),
 });
 return bank;
}
