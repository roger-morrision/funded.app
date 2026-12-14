import test from 'node:test';
import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import {SharedRpcConnection} from '../../server/rpc-connection.mjs';
import {guardRpcFinancialResponse} from '../../server/rpc-financial-integers.mjs';

const address = new PublicKey('11111111111111111111111111111111');
const account = lamports => `{"data":["","base64"],"executable":false,"lamports":${lamports},"owner":"11111111111111111111111111111111","rentEpoch":18446744073709551615,"space":0}`;
const reply = (id, result) => new Response(`{"jsonrpc":"2.0","id":${JSON.stringify(id)},"result":${result}}`,
  {status:200,headers:{'content-type':'application/json'}});
const connection = resultFor => new SharedRpcConnection('http://127.0.0.1:1', {
  commitment:'finalized',
  fetch:async (_url,options) => {
    const request=JSON.parse(options.body);
    return reply(request.id,resultFor(request.method));
  },
});

test('SDK balance and context retain safe money, and reject unsafe raw money before JSON rounding', async () => {
  const safe=connection(method => method==='getBalance'
    ? '{"context":{"slot":10},"value":9007199254740991}' : 'null');
  assert.equal(await safe.getBalance(address),9007199254740991);
  assert.equal((await safe.getBalanceAndContext(address)).value,9007199254740991);
  const unsafe=connection(method => method==='getBalance'
    ? '{"context":{"slot":10},"value":9007199254740993}' : 'null');
  await assert.rejects(unsafe.getBalance(address),/Unsafe monetary RPC integer/);
  await assert.rejects(unsafe.getBalanceAndContext(address),/Unsafe monetary RPC integer/);
  for (const raw of ['1e3','1.0','1.20e2']) {
    const exact=connection(() => `{"context":{"slot":10},"value":${raw}}`);
    assert.equal(await exact.getBalance(address),raw==='1e3'?1000:raw==='1.0'?1:120);
  }
  for (const raw of ['9007199254740990.5','1e-400','-1','1e400']) {
    const invalid=connection(() => `{"context":{"slot":10},"value":${raw}}`);
    await assert.rejects(invalid.getBalance(address),/Unsafe monetary RPC integer/);
  }
});

test('guarded RPC replies require one exact request ID, including numeric and batched IDs', async () => {
  const guard=(body,request={jsonrpc:'2.0',id:1,method:'getBalance',params:[]}) =>
    guardRpcFinancialResponse(async () => new Response(body,{status:200}),
      'http://127.0.0.1:1',{body:JSON.stringify(request)});
  await guard('{"jsonrpc":"2.0","id":1e0,"result":{"value":1e3}}');
  await guard('{"jsonrpc":"2.0","id":-1,"result":{"value":1}}',
    {jsonrpc:'2.0',id:-1,method:'getBalance',params:[]});
  await assert.rejects(guard('{"jsonrpc":"2.0","id":2,"result":{"value":1}}'),
    /reply ID is missing or ambiguous/);
  await assert.rejects(guard('[{"id":1,"result":{"value":1}},{"id":1,"result":{"value":2}}]'),
    /reply ID is missing or ambiguous/);
  await assert.rejects(guard('{"id":9007199254740993,"result":{"value":1}}',
    {jsonrpc:'2.0',id:'9007199254740993',method:'getBalance',params:[]}),
    /reply ID is missing or ambiguous/);
  await assert.rejects(guard('{"id":1,"result":{"value":1}}',
    [{jsonrpc:'2.0',id:1,method:'getBalance',params:[]},
      {jsonrpc:'2.0',id:2,method:'getAccountInfo',params:[]}]),
    /reply ID is missing or ambiguous/);
  await assert.rejects(guard('{"id":1,"result":{"value":1}}',
    [{jsonrpc:'2.0',id:1,method:'getBalance',params:[]},
      {jsonrpc:'2.0',id:1,method:'getBalance',params:[]}]),
    /request IDs are invalid or ambiguous/);
});

test('SDK account reads accept u64 rentEpoch but reject unsafe account lamports', async () => {
  const safe=connection(method => method==='getAccountInfo'
    ? `{"context":{"slot":10},"value":${account('1')}}`
    : method==='getMultipleAccounts'
      ? `{"context":{"slot":10},"value":[null,${account('2')}]}` : 'null');
  const single=await safe.getAccountInfo(address);
  assert.equal(single.lamports,1);
  assert.equal(single.rentEpoch,18446744073709552000);
  const multiple=await safe.getMultipleAccountsInfo([address,address]);
  assert.equal(multiple[0],null);
  assert.equal(multiple[1].lamports,2);
  const missing=connection(() => '{"context":{"slot":10},"value":null}');
  assert.equal(await missing.getAccountInfo(address),null);
  const unsafeSingle=connection(() => `{"context":{"slot":10},"value":${account('9007199254740993')}}`);
  await assert.rejects(unsafeSingle.getAccountInfo(address),/Unsafe monetary RPC integer/);
  const unsafeMultiple=connection(() => `{"context":{"slot":10},"value":[null,${account('9007199254740993')}]}`);
  await assert.rejects(unsafeMultiple.getMultipleAccountsInfo([address,address]),/Unsafe monetary RPC integer/);
});

test('transaction fee and balance arrays reject raw unsafe or fractional monetary tokens', async () => {
  let serial=0;
  const inspect=async (method,result) => {
    const id=++serial;
    return guardRpcFinancialResponse(async () => reply(id,result),'http://127.0.0.1:1',
      {body:JSON.stringify({jsonrpc:'2.0',id,method,params:[]})});
  };
  await inspect('getTransaction','null');
  await inspect('getTransaction','{"meta":{"fee":5000,"preBalances":[9007199254740991],"postBalances":[0]}}');
  await inspect('getFeeForMessage','{"context":{"slot":10},"value":5000}');
  await inspect('getMinimumBalanceForRentExemption','890880');
  await assert.rejects(inspect('getFeeForMessage','{"context":{"slot":10},"value":9007199254740993}'),
    /Unsafe monetary RPC integer/);
  await assert.rejects(inspect('getMinimumBalanceForRentExemption','9007199254740993'),
    /Unsafe monetary RPC integer/);
  for (const result of [
    '{"meta":{"fee":9007199254740993,"preBalances":[0],"postBalances":[0]}}',
    '{"meta":{"fee":5000,"preBalances":[9007199254740993],"postBalances":[0]}}',
    '{"meta":{"fee":5000,"preBalances":[0],"postBalances":[9007199254740990.5]}}',
  ]) await assert.rejects(inspect('getTransaction',result),/Unsafe monetary RPC integer/);
});
