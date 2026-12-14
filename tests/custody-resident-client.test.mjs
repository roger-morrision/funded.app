import test from 'node:test';
import assert from 'node:assert/strict';
import {createCustodyResidentClient,requireOwnedCustodyResidentClient} from '../server/custody-resident-client.mjs';
test('custody resident client rejects copied owners and caller signing or transport callbacks before dependencies',()=>{
 let touches=0;const store={read(){touches++;throw Error('Store touched');}};
 for(const extra of [{sign:()=>{}},{fetchImpl:()=>{}},{env:{}},{archive:()=>{}}])assert.throws(()=>createCustodyResidentClient({store,generation:{},...extra}));
 assert.throws(()=>createCustodyResidentClient({store,generation:{}}));assert.equal(touches,0);
});
test('a public resident handle cannot become the fixed owned custody client',()=>{
 for(const client of [null,{},Object.freeze({signContribution:async()=>({signature:'caller'}),publicKey:'caller',financialAdmission:true})])assert.throws(()=>requireOwnedCustodyResidentClient(client));
});
