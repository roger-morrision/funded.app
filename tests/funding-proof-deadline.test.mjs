import test from 'node:test';
import assert from 'node:assert/strict';
import {withFundingProofDeadline} from '../server/v3-funding-proof-deadline.mjs';

function fakeConnection(calls){
  return ()=>({
    rpcEndpoint:'https://example.invalid',
    getSlot:async()=>{calls.push('getSlot');return 7;},
    isBlockhashValid:async()=>{calls.push('isBlockhashValid');return {value:true};},
    simulateTransaction:async()=>{calls.push('simulateTransaction');return {value:{err:null}};},
    sendRawTransaction:async()=>{calls.push('sendRawTransaction');return 'sent';},
    sendTransaction:async()=>{calls.push('sendTransaction');return 'sent';},
  });
}
const store=()=>{const state={count:0};return {state,read:async()=>state,update:async change=>change(state)};};

test('the proof connection allows reads and simulation but never sends', async()=>{
  const calls=[];
  const {value}=await withFundingProofDeadline({connectionFactory:fakeConnection(calls),url:'x',store:store()},async({connection})=>{
    assert.equal(await connection.getSlot(),7);
    assert.equal((await connection.isBlockhashValid('h')).value,true);
    assert.equal((await connection.simulateTransaction({})).value.err,null);
    assert.throws(()=>connection.sendRawTransaction(Buffer.alloc(1)),/read-only/);
    assert.throws(()=>connection.sendTransaction({}),/read-only/);
    assert.equal(connection.rpcEndpoint,'https://example.invalid');
    return 'ok';
  });
  assert.equal(value,'ok');
  assert.deepEqual(calls,['getSlot','isBlockhashValid','simulateTransaction']);
});

test('store changes stay in the proof scope until commit, which applies them once', async()=>{
  const real=store();
  const result=await withFundingProofDeadline({connectionFactory:fakeConnection([]),url:'x',store:real},async({store:proof})=>{
    await proof.update(state=>{state.count+=1;});
    assert.equal((await proof.read()).count,1);
    return 'done';
  });
  assert.equal(real.state.count,0);
  await result.commit();
  assert.equal(real.state.count,1);
  await assert.rejects(result.commit(),/already committed/);
});

test('a slow proof times out with a retryable code', async()=>{
  await assert.rejects(withFundingProofDeadline({connectionFactory:fakeConnection([]),url:'x',store:store(),timeoutMs:20},
    ()=>new Promise(()=>{})),{code:'V3_PROOF_TIMEOUT'});
});
