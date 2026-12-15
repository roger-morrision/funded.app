import test from 'node:test';
import assert from 'node:assert/strict';
import {createCustodyResidentClient,requireOwnedCustodyResidentClient} from '../server/custody-resident-client.mjs';
test('custody resident client rejects copied owners accessors and signing transport or builder extensions before dependencies',()=>{
 let touches=0;const store={read(){touches++;throw Error('Store touched');}};
 for(const extra of [{sign:()=>{}},{fetchImpl:()=>{}},{env:{}},{archive:()=>{}}])assert.throws(()=>createCustodyResidentClient({store,generation:{},...extra}));
 assert.throws(()=>createCustodyResidentClient({store,generation:{}}));assert.equal(touches,0);
 let reads=0;const options={};for(const name of ['store','generation'])Object.defineProperty(options,name,{enumerable:true,get(){reads++;throw Error('Owner getter touched');}});
 assert.throws(()=>createCustodyResidentClient(options),/exact/i);assert.equal(reads,0);
 for(const extra of [{url:'http://caller.invalid'},{token:'caller'},{prepare:()=>{}},{builder:()=>{}},{connection:{}},{readToken:()=>{}}])assert.throws(()=>createCustodyResidentClient({store:{},generation:{},...extra}),/exact/i);
});
test('a public resident handle cannot become the fixed owned custody client',()=>{
 for(const client of [null,{},Object.freeze({signContribution:async()=>({signature:'caller'}),publicKey:'caller',financialAdmission:true})])assert.throws(()=>requireOwnedCustodyResidentClient(client));
});
