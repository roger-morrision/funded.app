import test from 'node:test';
import assert from 'node:assert/strict';
import {createCustodyResidentSigner} from '../server/custody-resident-signer.mjs';
test('resident signer refuses copied bootstrap owners and injected key or policy constructors before getters',async()=>{
 let touched=0;for(const name of ['keys','loadKey','env','connection','sign','evaluate']){const options={resident:{}};Object.defineProperty(options,name,{enumerable:true,get(){touched++;throw Error('Injected custody getter touched');}});await assert.rejects(createCustodyResidentSigner(options));}
 const resident={get generation(){touched++;throw Error('Copied generation touched');}};await assert.rejects(createCustodyResidentSigner({resident}));assert.equal(touched,0);
});
