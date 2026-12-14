import test from 'node:test';
import assert from 'node:assert/strict';
import {readCustodyPricePeerToken} from '../server/custody-price-peer-token.mjs';
import {createCustodyPricePeerClient} from '../server/custody-price-peer-client.mjs';
test('price peer authentication rejects accessors and monetary identity token fallbacks before references are opened',()=>{
 let reads=0;const env={FUNDED_SIGNER_TOKEN_FILE:'/must-not-read/api',FUNDED_WALLET_IDENTITY_TOKEN_FILE:'/must-not-read/identity'};
 assert.throws(()=>readCustodyPricePeerToken(env));Object.defineProperty(env,'FUNDED_PRICE_PEER_TOKEN_FILE',{enumerable:true,get(){reads++;throw Error('read');}});assert.throws(()=>readCustodyPricePeerToken(env));assert.equal(reads,0);
});
test('price peer client requires the actual primary custody owner before caller callbacks or peer references',()=>{
 let reads=0;for(const extra of [{fetchImpl:()=>{reads++;}},{env:{}},{journal:{}},{}])assert.throws(()=>createCustodyPricePeerClient({custodyResident:{},...extra}));
 const options={};Object.defineProperty(options,'custodyResident',{enumerable:true,get(){reads++;throw Error('read');}});assert.throws(()=>createCustodyPricePeerClient(options));assert.equal(reads,0);
});
