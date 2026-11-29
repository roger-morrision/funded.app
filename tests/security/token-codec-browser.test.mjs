import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PublicKey} from '@solana/web3.js';
import {decodeTokenClaimV3,decodeTokenConversionV3} from '../../mint-router-v3-token.js';
const discriminator=name=>createHash('sha256').update('account:'+name).digest().subarray(0,8);
const key=n=>new PublicKey(new Uint8Array(32).fill(n));
const exact=9007199254740993n;

test('browser token claim codec reads independent Anchor bytes and rejects changed identity or size',()=>{
  const raw=Buffer.alloc(144);discriminator('MintClaimRecordV3').copy(raw);raw.fill(7,8,40);key(1).toBuffer().copy(raw,40);
  raw.writeBigUInt64LE(exact,72);raw.writeBigUInt64LE(exact,80);raw.writeBigInt64LE(-1n,136);
  const result=decodeTokenClaimV3(raw);
  assert.equal(result.mint,String(key(1)));assert.equal(result.claimId,'07'.repeat(32));
  assert.equal(result.totalQuoteRaw,exact);assert.deepEqual(result.categoryQuoteRaw,[exact,0n,0n,0n,0n,0n,0n]);
  assert.equal(result.createdAt,-1n);
  assert.throws(()=>decodeTokenClaimV3(raw.subarray(0,143)));
  const changed=Buffer.from(raw);changed[0]^=1;assert.throws(()=>decodeTokenClaimV3(changed));
});

test('browser conversion codec preserves exact custody amounts and rejects changed identity or size',()=>{
  const raw=Buffer.alloc(161);discriminator('MintTokenConversionV3').copy(raw);raw.fill(8,8,40);
  for(const [offset,n] of [[40,1],[72,2],[104,3]])key(n).toBuffer().copy(raw,offset);
  raw[136]=7;raw.writeBigUInt64LE(exact,137);raw.writeBigUInt64LE(exact+1n,145);raw.writeBigInt64LE(-2n,153);
  const result=decodeTokenConversionV3(raw);
  assert.equal(result.conversionId,'08'.repeat(32));assert.equal(result.mint,String(key(1)));
  assert.equal(result.quoteMint,String(key(2)));assert.equal(result.pool,String(key(3)));assert.equal(result.category,7);
  assert.equal(result.spentQuote,exact);assert.equal(result.receivedLamports,exact+1n);assert.equal(result.createdAt,-2n);
  assert.throws(()=>decodeTokenConversionV3(Buffer.concat([raw,Buffer.alloc(1)])));
  const changed=Buffer.from(raw);changed[0]^=1;assert.throws(()=>decodeTokenConversionV3(changed));
});
