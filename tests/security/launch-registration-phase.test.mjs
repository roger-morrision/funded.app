import test from 'node:test';
import assert from 'node:assert/strict';
import {finishLaunchRegistration} from '../../src/features/launch/registration.js';
const mint='33NPS7SsXjrY81c3dmKj1y8PFPtNLr3foCnZ3kJJFZzf';
const gate=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return{resolve,promise};};
function fixture(){
  const saved=new Map(),events=[],statuses=[];
  const f={saved,events,statuses,signs:0,posts:0,current:true,policy:{mint,signature:'1'.repeat(88)}};
  Object.assign(f.policy,{creatorWallet:'creator',cluster:'devnet',pumpFeeRoute:{transaction:f.policy.signature}});
  saved.set('funded.launch.'+mint,JSON.stringify(f.policy));
  f.storage={getItem:k=>saved.get(k),setItem:(k,v)=>saved.set(k,v),removeItem:k=>saved.delete(k)};
  f.session={address:'creator',provider:{signMessage:async()=>{f.signs++;return new Uint8Array(64);}}};
  f.app={assertWalletSessionCurrent:()=>{if(!f.current)throw Error('Wallet changed');},
    launchPolicyStatement:async()=> 'exact saved policy',bs58:{encode:()=> 'saved-signature'},
    setLaunchStatus:message=>statuses.push(message),recordLaunchEvent:(id,event)=>events.push({id,...event}),
    apiRequest:async(path,request)=>{f.posts++;assert.equal(path,'/api/launches');assert.equal(request.method,'POST');return{available:true,data:{...f.policy,onchainVerified:true}};}};
  f.run=()=>finishLaunchRegistration(f.app,{policy:f.policy,session:f.session,journalId:'original-launch',storage:f.storage});
  return f;
}
test('registration waits for message approval and verified API confirmation before completing the original launch',async()=>{
  const f=fixture(),approval=gate(),api=gate();
  f.session.provider.signMessage=async bytes=>{f.signs++;assert.equal(new TextDecoder().decode(bytes),'exact saved policy');return approval.promise;};
  f.app.apiRequest=async()=>{f.posts++;return api.promise;};
  const pending=f.run();await new Promise(setImmediate);
  assert.equal(f.signs,1);assert.equal(f.posts,0);assert.equal(f.events.length,0);
  approval.resolve(new Uint8Array(64));await new Promise(setImmediate);
  assert.equal(f.posts,1);assert.equal(f.events.length,0);assert(f.saved.has('funded.launch.'+mint));
  api.resolve({available:true,data:{...f.policy,onchainVerified:true}});await pending;
  assert.deepEqual(f.events,[{id:'original-launch',state:'completed',mint,signature:f.policy.signature}]);
  assert.equal(f.saved.size,0);
});
test('failed registration retains its signature and retries without a second wallet approval',async()=>{
  const f=fixture(),post=f.app.apiRequest;f.app.apiRequest=async()=>{throw Error('Temporary outage');};
  await assert.rejects(f.run(),/Temporary outage/);assert.equal(f.events.length,0);
  assert(f.saved.has('funded.launch.'+mint));assert.equal(f.signs,1);
  f.app.apiRequest=post;await f.run();assert.equal(f.signs,1);assert.equal(f.events.length,1);
});
test('unverified, wrong-network, and different-mint API responses cannot complete registration',async()=>{
  for(const data of [{mint,cluster:'devnet',onchainVerified:false},{mint,cluster:'mainnet-beta',onchainVerified:true},{mint:'11111111111111111111111111111111',cluster:'devnet',onchainVerified:true}]){
    const f=fixture();f.app.apiRequest=async()=>({available:true,data});
    await assert.rejects(f.run(),/could not be verified/);assert.equal(f.events.length,0);assert.equal(f.saved.size,1);
  }
});
test('a wallet switch while preparing the policy stops before requesting a signature',async()=>{
  const f=fixture(),statement=gate();f.app.launchPolicyStatement=()=>statement.promise;
  const pending=f.run();f.current=false;statement.resolve('exact saved policy');
  await assert.rejects(pending,/Wallet changed/);assert.equal(f.signs,0);assert.equal(f.posts,0);
});
test('a rejected approval never registers or marks the existing coin complete',async()=>{
  const f=fixture();f.session.provider.signMessage=async()=>{throw Error('User rejected');};
  await assert.rejects(f.run(),/User rejected/);assert.equal(f.posts,0);assert.equal(f.events.length,0);
});
