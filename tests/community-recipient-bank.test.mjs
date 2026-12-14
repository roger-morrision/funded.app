import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Keypair,PublicKey} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID,getAssociatedTokenAddressSync} from '@solana/spl-token';
import {communityLeaf} from '../community-merkle.js';
import {rewardAddresses} from '../server/automatic-reward-chain.mjs';
import {communityAddresses} from '../server/community-claim-chain.mjs';
import {createCommunityClaimService} from '../server/community-claim-service.mjs';
import {createCommunityRecipientBank} from '../server/community-recipient-bank.mjs';
import {createAirdropsRoutes} from '../server/routes/airdrops.mjs';
import airdropClaims from '../scripts/devnet-e2e/flows/airdrop-claims.mjs';

const key=n=>Keypair.fromSeed(new Uint8Array(32).fill(n)).publicKey;
const disc=name=>createHash('sha256').update('account:'+name).digest().subarray(0,8);
const loader=new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111');
let unique=20;
function fixture(){
  const program=key(unique++),authority=key(2),mint=key(3),recipient=key(4),eligibility=key(5),programData=key(unique++);
  const {vault}=rewardAddresses({programId:program,authority,mint}),{drop,payment}=communityAddresses({programId:program,authority,mint,recipient});
  const source=getAssociatedTokenAddressSync(mint,vault,true,TOKEN_PROGRAM_ID),destination=getAssociatedTokenAddressSync(mint,drop,true,TOKEN_PROGRAM_ID);
  const leaf={recipient:String(recipient),amount:'100',index:0,proof:[]};
  const manifest={drop:String(drop),root:communityLeaf({drop:String(drop),...leaf}).toString('hex'),snapshotHash:'b'.repeat(64),expiresAt:Math.floor(Date.now()/1000)+300,leaves:[leaf]};
  const record={mint:String(mint),creator:String(authority),programId:String(program),authority:String(authority),eligibilityMint:String(eligibility),
    tokenProgram:String(TOKEN_PROGRAM_ID),snapshotBasis:'pump-migration',automaticDeliveryVersion:2,reservedTokens:100,reservedBaseUnits:'100',
    fundingSignature:'funding',openingSignature:'opening',snapshot:{slot:10},manifest};
  const info=(owner,data,extra={})=>({owner,data,lamports:1000000,executable:false,...extra});
  const mintBytes=Buffer.alloc(82);mintBytes[45]=1;
  const vaultBytes=Buffer.alloc(73);disc('RewardVault').copy(vaultBytes);authority.toBuffer().copy(vaultBytes,8);mint.toBuffer().copy(vaultBytes,40);
  const dropBytes=Buffer.alloc(350);disc('CommunityDrop').copy(dropBytes);
  [authority,authority,authority,mint,eligibility].forEach((k,i)=>k.toBuffer().copy(dropBytes,8+i*32));
  Buffer.from(manifest.root,'hex').copy(dropBytes,168);Buffer.from(manifest.snapshotHash,'hex').copy(dropBytes,200);
  dropBytes.writeBigUInt64LE(10n,296);dropBytes.writeBigUInt64LE(10n,304);dropBytes.writeBigUInt64LE(100n,312);
  dropBytes.writeBigInt64LE(BigInt(manifest.expiresAt-300),328);dropBytes.writeBigInt64LE(BigInt(manifest.expiresAt),336);dropBytes.writeUInt32LE(1,344);
  const token=(owner,amount)=>{const b=Buffer.alloc(165);mint.toBuffer().copy(b);owner.toBuffer().copy(b,32);b.writeBigUInt64LE(amount,64);b[108]=1;return info(TOKEN_PROGRAM_ID,b);};
  const executable=Buffer.alloc(36);executable.writeUInt32LE(2);programData.toBuffer().copy(executable,4);
  const binary=Buffer.alloc(80,7);binary.writeUInt32LE(3);binary.writeBigUInt64LE(1n,4);
  const expectedHash=createHash('sha256').update(binary).digest('hex');
  const rows=new Map([[String(program),info(loader,executable,{executable:true})],[String(mint),info(TOKEN_PROGRAM_ID,mintBytes)],
    [String(vault),info(program,vaultBytes)],[String(source),token(vault,0n)],[String(drop),info(program,dropBytes)],
    [String(destination),token(drop,100n)],[String(payment),null],[String(programData),info(loader,binary)]]);
  const keys=Array.from({length:15},(_,i)=>key(i+70));
  for(const [i,k] of [[0,authority],[1,authority],[3,mint],[4,eligibility],[5,vault],[7,source],[8,drop],[10,destination]])keys[i]=k;keys.push(program);
  const balance=(accountIndex,amount)=>({accountIndex,mint:String(mint),uiTokenAmount:{amount}});
  const opening={slot:10,meta:{err:null,preTokenBalances:[balance(7,'100'),balance(10,'0')],postTokenBalances:[balance(7,'0'),balance(10,'100')]},
    transaction:{message:{staticAccountKeys:keys,compiledInstructions:[{programIdIndex:15,accountKeyIndexes:Array.from({length:15},(_,i)=>i),
      data:createHash('sha256').update('global:initialize_community_drop_from_reward_vault').digest().subarray(0,8)}]}}};
  const counts={bank:0,individual:0,header:0,fullBinary:0};let bankTransform=x=>x;
  const connection={getGenesisHash:async()=>'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
    getMultipleAccountsInfoAndContext:async(addresses,options)=>{counts.bank++;assert.deepEqual(options,{commitment:'finalized'});
      assert.equal(addresses.length,7);assert.ok(!addresses.some(k=>k.equals(programData)),'large ProgramData must remain separate');
      return bankTransform({context:{slot:20},value:addresses.map(address=>rows.get(String(address))??null)});},
    getAccountInfo:async(address,options)=>{if(address.equals(programData)){
      const row=rows.get(String(address));if(options?.dataSlice){counts.header++;return{...row,data:row.data.subarray(0,45)};}
      counts.fullBinary++;return row;
    }counts.individual++;return rows.get(String(address))??null;},
    getSignatureStatus:async()=>({value:{confirmationStatus:'finalized',err:null}}),getTransaction:async()=>opening};
  const service=createCommunityClaimService({connection,store:{read:async()=>({communityDrops:{[String(mint)]:record}}),transaction:async()=>assert.fail('Proof cannot write')},
    programId:program,authority,eligibilityMint:eligibility,expectedCommunityProgramDataSha256:expectedHash,snapshotArchive:null});
  return{counts,rows,record,programData,program,mint,vault,source,drop,destination,payment,connection,service,
    transform:fn=>{bankTransform=fn;},run:()=>service.recipientProof({mint:String(mint),wallet:String(recipient),allowRecentProgramProof:false,forAutomaticDelivery:true}),
    validPayment:()=>{const b=Buffer.alloc(92);disc('CommunityPayment').copy(b);drop.toBuffer().copy(b,8);recipient.toBuffer().copy(b,40);b.writeBigUInt64LE(100n,72);return info(program,b);}};
}

test('one coherent finalized bank supplies all small accounts and fresh banks retain ProgramData hash cache',async()=>{
  const f=fixture();assert.equal((await f.run()).status,'claimable');
  assert.deepEqual(f.counts,{bank:1,individual:0,header:1,fullBinary:1});
  f.rows.set(String(f.payment),f.validPayment());assert.equal((await f.run()).status,'claimed');
  f.rows.set(String(f.payment),null);assert.equal((await f.run()).status,'claimable');
  assert.deepEqual(f.counts,{bank:3,individual:0,header:3,fullBinary:1});
});

function observerFixture(){
  const f=fixture(), record=f.record, {mint,authority,programId,openingSignature}=record;
  const {recipient}=record.manifest.leaves[0];
  const store={read:async()=>({}),readLaunch:async()=>null,chargeRpcRate:async()=>true};
  const rewardStore={read:async()=>({communityDrops:{[mint]:record}})};
  const {handle}=createAirdropsRoutes({solanaCluster:'devnet',store,automaticRewardStore:rewardStore,
    communityClaimService:async requested=>{assert.equal(requested,mint);return f.service;},
    clientKey:()=> 'fixture',respond:(response,status,data)=>Object.assign(response,{status,data,ok:status===200}),
    body:async req=>req.input,requireAuthorized:(req,res)=>{
      if(req.auth)return true;
      Object.assign(res,{status:401,data:{error:'Unauthorized'}});return false;
    }});
  const reserve={mint,authority,programId,drop:String(f.drop),status:'drop-active',verified:true,
    snapshotBasis:'pump-migration',dropOpeningSignature:openingSignature,merkleRoot:record.manifest.root,
    snapshotHash:record.manifest.snapshotHash,leafCount:1};
  let transform=proof=>proof;
  const request=async(method,path,input,auth=false)=>{
    const url=new URL(path,'https://fixture.invalid'), response={};
    if(url.pathname==='/api/airdrops/reserves')return {status:200,data:{reserves:[reserve]}};
    if(url.pathname==='/api/rewards/automatic')return {status:200,data:{policy:{airdropAsset:'launched-token'}}};
    if(url.pathname==='/api/rewards/experience')return {status:200,data:{}};
    assert.equal(await handle({method,input,auth},response,url),true);
    if(url.searchParams.get('wallet')===recipient)response.data=transform(response.data);
    return response;
  };
  const ctx={state:{},env:{FUNDED_E2E_MINT:mint,FUNDED_E2E_AIRDROP_RECIPIENT:recipient},
    api:{get:(path,options)=>request('GET',path,null,options?.auth),post:(path,input)=>request('POST',path,input),hasToken:()=>true}};
  const observe=async()=>airdropClaims.verify(ctx,await airdropClaims.run(ctx));
  return {f,recipient,reserve,observe,transform:fn=>{transform=fn;}};
}

test('standalone airdrop observer verifies an eligible recipient and its existing payment through the allocation route',async()=>{
  const {f,recipient,observe,transform} = observerFixture();
  const eligible=await observe();
  assert.deepEqual(eligible.recipientAllocation,{recipient,status:'claimable',amount:'100'});
  assert.deepEqual(eligible.authorizedStatus,{http:200,status:'opened'});
  transform(proof=>({...proof,amount:'99'}));
  await assert.rejects(observe(),/Merkle proof/);
  transform(proof=>proof);
  f.rows.set(String(f.payment),f.validPayment());
  assert.deepEqual((await observe()).recipientAllocation,{recipient,status:'claimed',payment:String(f.payment),evidence:'api-observed'});
});

test('standalone airdrop observer omits an altered claimed amount without presenting native payment proof',async()=>{
  const {f,recipient,observe,transform} = observerFixture();
  transform(proof=>({...proof,amount:'99'}));
  f.rows.set(String(f.payment),f.validPayment());
  const {recipientAllocation}=await observe();
  assert.deepEqual(recipientAllocation,{recipient,status:'claimed',payment:String(f.payment),evidence:'api-observed'});
});

test('standalone airdrop observer requires the canonical drop for the selected mint',async()=>{
  const {f,reserve,observe,transform} = observerFixture();
  const wrongMint=key(95);
  const {drop}=communityAddresses({programId:f.program,authority:f.record.authority,mint:wrongMint});
  reserve.drop=String(drop);
  reserve.merkleRoot=communityLeaf({drop:String(drop),...f.record.manifest.leaves[0]}).toString('hex');
  transform(proof=>({...proof,drop:reserve.drop,root:reserve.merkleRoot}));
  await assert.rejects(observe(),/canonical drop/);
});

test('standalone airdrop observer rejects changed recipient and claimed payment address',async()=>{
  const {f,observe,transform} = observerFixture();
  transform(proof=>({...proof,recipient:String(key(82))}));
  await assert.rejects(observe(),/selected migration drop and wallet/);
  f.rows.set(String(f.payment),f.validPayment());
  transform(proof=>({...proof,payment:String(key(83))}));
  await assert.rejects(observe(),/payment does not match/);
});

test('standalone airdrop observer rejects a claimable proof for a closed migration drop',async()=>{
  const {f,recipient,reserve,observe} = observerFixture();
  reserve.status='drop-closed';
  await assert.rejects(observe(),/closed migration drop/);
  f.rows.set(String(f.payment),f.validPayment());
  assert.deepEqual((await observe()).recipientAllocation,{recipient,status:'claimed',payment:String(f.payment),evidence:'api-observed'});
});

test('malformed bank context or value count cannot authorize a recipient',async()=>{
  for(const transform of [view=>({...view,context:{slot:0}}),view=>({...view,context:{slot:NaN}}),
    view=>({...view,value:view.value.slice(1)}),view=>({...view,value:undefined})]){
    const f=fixture();f.transform(transform);await assert.rejects(f.run(),/bank.*context|bank.*incomplete/i);
  }
});

test('missing core accounts remain fail closed despite a valid payment',async()=>{
  for(const name of ['program','mint','vault','source','drop','destination']){
    const f=fixture();f.rows.set(String(f.payment),f.validPayment());f.rows.set(String(f[name]),null);
    let authorized=false;try{authorized=['claimed','claimable'].includes((await f.run()).status);}catch{}
    assert.equal(authorized,false,`${name} cannot be omitted`);
  }
});

test('changed fresh ProgramData header forces full review and rejects changed code even with positive payment',async()=>{
  const f=fixture();assert.equal((await f.run()).status,'claimable');
  const before=f.rows.get(String(f.programData));const changed=Buffer.from(before.data);changed.writeBigUInt64LE(2n,4);
  f.rows.set(String(f.programData),{...before,data:changed});f.rows.set(String(f.payment),f.validPayment());
  await assert.rejects(f.run(),/differs from the reviewed build/);assert.equal(f.counts.header,2);assert.equal(f.counts.fullBinary,2);
});

test('unknown accounts, other commitments, data slices and freshness options use ordinary RPC reads',async()=>{
  const f=fixture(),observed=[];
  f.connection.getAccountInfo=async function(address,options){assert.equal(this,f.connection);observed.push({address:String(address),options});return{fresh:true};};
  const reader=await createCommunityRecipientBank({connection:f.connection,programId:f.program,authority:f.record.authority,
    record:f.record,recipient:f.record.manifest.leaves[0].recipient});
  const original=await reader.getAccountInfo(f.mint,'finalized');assert.equal(original,f.rows.get(String(f.mint)));
  assert.equal(await reader.getAccountInfo(f.mint,{commitment:'finalized'}),original);assert.equal(observed.length,0);
  const options=[undefined,'confirmed',{commitment:'confirmed'},{commitment:'finalized',dataSlice:{offset:0,length:45}},
    {commitment:'finalized',minContextSlot:21}];
  for(const option of options)assert.deepEqual(await reader.getAccountInfo(f.mint,option),{fresh:true});
  await reader.getAccountInfo(key(120),'finalized');
  assert.equal(observed.length,6);assert.deepEqual(observed.slice(0,5).map(row=>row.options),options);
});
