import test from 'node:test';
import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import {connectionFor} from '../../server/production-conversion-runtime.mjs';

const address=new PublicKey('11111111111111111111111111111111');
async function withReply(result,work){
  const prior=globalThis.fetch;let calls=0;
  globalThis.fetch=async(_url,options)=>{
    calls++;const request=JSON.parse(options.body);
    return new Response(`{"jsonrpc":"2.0","id":${JSON.stringify(request.id)},"result":${result}}`,{status:200});
  };
  try{await work(connectionFor('http://127.0.0.1:1'));assert(calls>0);}
  finally{globalThis.fetch=prior;}
}

test('private production RPC preserves safe monetary values without real network access',async()=>{
  await withReply('{"context":{"slot":10},"value":9007199254740991}',async connection=>{
    assert.equal(await connection.getBalance(address),Number.MAX_SAFE_INTEGER);
  });
  await withReply('853440',async connection=>{
    assert.equal(await connection.getMinimumBalanceForRentExemption(40),853440);
  });
});

test('private production RPC rejects unsafe raw monetary tokens before SDK rounding',async()=>{
  for(const raw of ['9007199254740993','9007199254740990.5','1e-400','-1']){
    await withReply(`{"context":{"slot":10},"value":${raw}}`,async connection=>{
      await assert.rejects(connection.getBalance(address),/Unsafe monetary RPC integer/);
    });
  }
  await withReply('9007199254740993',async connection=>{
    await assert.rejects(connection.getMinimumBalanceForRentExemption(40),/Unsafe monetary RPC integer/);
  });
});
