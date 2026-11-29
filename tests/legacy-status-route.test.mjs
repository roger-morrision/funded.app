import test from 'node:test';
import assert from 'node:assert/strict';
import {legacyStatusRedirect} from '../src/app/legacy-status-route.js';
import {createNavigationController} from '../src/app/controllers/navigation.js';

test('Mainnet legacy status links use public help without guessing an admin route',()=>{
  for(const cluster of ['mainnet-beta','mainnet',undefined])assert.equal(legacyStatusRedirect({cluster}),'/#docs');
});
test('Devnet legacy status links preserve the default admin destination',()=>{
  assert.equal(legacyStatusRedirect({cluster:'devnet'}),'/admin#admin-service-status');
});
test('an explicitly configured admin route is preserved on either cluster',()=>{
  for(const cluster of ['devnet','mainnet-beta']){
    assert.equal(legacyStatusRedirect({cluster,adminPagePath:'/configured-operations/'}),'/configured-operations#admin-service-status');
    assert.equal(legacyStatusRedirect({cluster,adminPagePath:'///'}),cluster==='devnet'?'/admin#admin-service-status':'/#docs');
  }
});
test('actual navigation controller handles legacy hash and direct paths before other page work',()=>{
  const before=Object.getOwnPropertyDescriptor(globalThis,'location');
  try{
    for(const cluster of ['devnet','mainnet-beta'])for(const [pathname,hash]of [['/','#status'],['/status',''],['/status/','']]){
      const replaced=[];
      Object.defineProperty(globalThis,'location',{configurable:true,value:{pathname,hash,href:'https://example.invalid'+pathname+hash,
        replace:value=>replaced.push(value)}});
      createNavigationController({APP_CLUSTER:cluster}).syncPageRoute();
      assert.deepEqual(replaced,[cluster==='devnet'?'/admin#admin-service-status':'/#docs']);
    }
  }finally{if(before)Object.defineProperty(globalThis,'location',before);else delete globalThis.location;}
});
