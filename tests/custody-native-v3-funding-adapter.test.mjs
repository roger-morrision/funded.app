import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareCustodyV3FundingRequest,verifyCustodyV3FundingQuote,verifyCustodyV3FundingTerminal} from '../server/custody-native-v3-funding-adapter.mjs';
test('fixed V3 custody funding adapter refuses copied ownership and raw funding labels before native preparation',async()=>{
 let reads=0;const store={read(){reads++;throw Error('Caller store touched');}};
 await assert.rejects(prepareCustodyV3FundingRequest({store,generation:{},collectionSignature:'fake',kind:'community',blockhash:'fake',lastValidBlockHeight:1}));assert.equal(reads,0);
 assert.equal(await verifyCustodyV3FundingQuote({context:{store,generation:{},connection:{getTransaction(){reads++;}}},request:{adapter:{kind:'v3-reward-funding-sol'}},wire:{}}),null);assert.equal(reads,0);
});
test('V3 native terminal facts refuse substituted descriptors and cannot grant archived originals or terminal capabilities',async()=>{
 assert.equal(await verifyCustodyV3FundingTerminal({context:{},descriptor:{native:true,financialAdmission:true}}),null);
});
