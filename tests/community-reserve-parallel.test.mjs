import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PublicKey} from '@solana/web3.js';
import {getAssociatedTokenAddressSync,TOKEN_2022_PROGRAM_ID} from '@solana/spl-token';
import {rewardAddresses} from '../server/automatic-reward-chain.mjs';
import {communityAddresses} from '../server/community-claim-chain.mjs';
import {readCommunityReserveStatus} from '../server/community-reserve-status.mjs';

const key=n=>new PublicKey(new Uint8Array(32).fill(n));
const discriminator=name=>createHash('sha256').update(`account:${name}`).digest().subarray(0,8);
function fixture(){
  const mint=key(1),authority=key(2),programId=key(3),eligibilityMint=key(4);
  const {vault}=rewardAddresses({programId,authority,mint}),{drop}=communityAddresses({programId,authority,mint});
  const source=getAssociatedTokenAddressSync(mint,vault,true,TOKEN_2022_PROGRAM_ID);
  const destination=getAssociatedTokenAddressSync(mint,drop,true,TOKEN_2022_PROGRAM_ID);
  const mintBytes=Buffer.alloc(82),vaultBytes=Buffer.alloc(73),dropBytes=Buffer.alloc(350);
  discriminator('RewardVault').copy(vaultBytes);authority.toBuffer().copy(vaultBytes,8);mint.toBuffer().copy(vaultBytes,40);
  const token=(owner,amount)=>{const data=Buffer.alloc(165);mint.toBuffer().copy(data);owner.toBuffer().copy(data,32);data.writeBigUInt64LE(amount,64);data[108]=1;return{owner:TOKEN_2022_PROGRAM_ID,data};};
  discriminator('CommunityDrop').copy(dropBytes);
  [authority,authority,authority,mint,eligibilityMint].forEach((k,i)=>k.toBuffer().copy(dropBytes,8+i*32));
  dropBytes.fill(1,168,232);dropBytes.writeBigUInt64LE(10n,296);dropBytes.writeBigUInt64LE(10n,304);
  dropBytes.writeBigUInt64LE(100n,312);dropBytes.writeBigInt64LE(100n,328);dropBytes.writeBigInt64LE(400n,336);dropBytes.writeUInt32LE(1,344);
  const accounts=new Map([[String(mint),{owner:TOKEN_2022_PROGRAM_ID,data:mintBytes}],
    [String(vault),{owner:programId,data:vaultBytes}],[String(source),token(vault,0n)],
    [String(drop),{owner:programId,data:dropBytes}],[String(destination),token(drop,100n)]]);
  const reads=[];let release;
  const gate=new Promise(resolve=>{release=resolve;});
  const connection={getAccountInfo:async address=>{reads.push(String(address));if(address.equals(drop))await gate;return accounts.get(String(address));},
    getSignatureStatus:async()=>{reads.push('opening-status');return{value:{confirmationStatus:'finalized',err:null}};},
    getTransaction:async()=>{reads.push('opening-receipt');return null;}};
  const keys=Array.from({length:15},(_,i)=>key(i+30));
  for(const [i,k] of [[0,authority],[1,authority],[3,mint],[4,eligibilityMint],[5,vault],[7,source],[8,drop],[10,destination]])keys[i]=k;
  keys.push(programId);
  const opening={slot:10,meta:{err:null,
    preTokenBalances:[{accountIndex:7,mint:String(mint),uiTokenAmount:{amount:'100'}},{accountIndex:10,mint:String(mint),uiTokenAmount:{amount:'0'}}],
    postTokenBalances:[{accountIndex:7,mint:String(mint),uiTokenAmount:{amount:'0'}},{accountIndex:10,mint:String(mint),uiTokenAmount:{amount:'100'}}]},
    transaction:{message:{staticAccountKeys:keys,compiledInstructions:[{programIdIndex:15,accountKeyIndexes:Array.from({length:15},(_,i)=>i),
      data:createHash('sha256').update('global:initialize_community_drop_from_reward_vault').digest().subarray(0,8)}]}}};
  return{reads,release,destination,dropBytes,accounts,drop,connection,opening,
    run:()=>readCommunityReserveStatus({connection,programId,authority,mint,reservedTokens:100,expectedEligibilityMint:eligibilityMint,dropOpeningSignature:'opening'})};
}

test('fresh drop, vault and opening reads start together without waiting for drop RPC',async()=>{
  const f=fixture(),pending=f.run();
  await new Promise(resolve=>setImmediate(resolve));
  const reads=[...f.reads];f.release();const result=await pending;
  assert.ok(reads.includes(String(f.destination)),'drop token vault read must share the account batch');
  assert.ok(reads.includes('opening-status'),'opening finality must start independently');
  assert.ok(reads.includes('opening-receipt'),'receipt must start independently');
  assert.equal(result.verified,false,'missing opening receipt cannot authorize distribution');
});

test('concurrent reserve reads still reject mismatched owner and inconsistent vault',async()=>{
  for(const mutation of [f=>{f.accounts.get(String(f.drop)).owner=key(9);},f=>{f.dropBytes.writeBigUInt64LE(1n,320);}]){
    const f=fixture();mutation(f);f.release();
    await assert.rejects(f.run(),/ownership or policy|claim-vault balance/);
  }
});

test('verified opening accepts exact balance changes and rereads current vault on every payment',async()=>{
  const f=fixture();f.release();f.connection.getTransaction=async()=>f.opening;
  const result=await f.run();
  assert.equal(result.verified,true);assert.equal(result.status,'drop-active');
  f.accounts.get(String(f.destination)).data.writeBigUInt64LE(99n,64);
  await assert.rejects(f.run(),/claim-vault balance/);
});

test('parallel evidence cannot bypass opening finality, success or exact token deltas',async()=>{
  for(const mutate of [f=>{f.connection.getSignatureStatus=async()=>({value:{confirmationStatus:'confirmed',err:null}});},
    f=>{f.opening.meta.err={InstructionError:[0,1]};},
    f=>{f.opening.meta.postTokenBalances[1].uiTokenAmount.amount='99';}]){
    const f=fixture();f.release();f.connection.getTransaction=async()=>f.opening;mutate(f);
    const result=await f.run();assert.equal(result.verified,false);assert.equal(result.status,'funding-unverified');
  }
});
