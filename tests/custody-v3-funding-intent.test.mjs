import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareCustodyV3FundingIntent,requireCustodyV3FundingIntent} from '../server/custody-v3-funding-intent.mjs';

test('V3 native funding intent rejects caller amounts recipients callbacks and connections before storage',async()=>{
 for(const extra of [{amount:'1'},{recipient:'caller'},{connection:{}},{verifyCollection:()=>true},{kind:'creator-reward'},{kind:'residual'}]){
  let reads=0;const store={read(){reads++;throw Error('Caller store read');}};
  await assert.rejects(prepareCustodyV3FundingIntent({store,generation:{},collectionSignature:'source',kind:'community',...extra}));assert.equal(reads,0);
 }
});
test('V3 native funding provenance requires actual store and generation ownership before native reads',async()=>{
 let touches=0;const store={read(){touches++;throw Error('Caller store read');}},generation={get inspectSource(){touches++;throw Error('Copied owner touched');}};
 await assert.rejects(prepareCustodyV3FundingIntent({store,generation,collectionSignature:'source',kind:'community'}));assert.equal(touches,0);
});
test('copied V3 funding descriptions never become native intents or funded event capabilities',()=>{
 for(const intent of [null,{},Object.freeze({kind:'community',native:true,amount:'1',financialAdmission:true})])assert.throws(()=>requireCustodyV3FundingIntent(intent));
});
