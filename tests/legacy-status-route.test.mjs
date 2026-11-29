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
test('actual Devnet navigation controller retains the early admin redirect',()=>{
  const before=Object.getOwnPropertyDescriptor(globalThis,'location');
  try{
    for(const cluster of ['devnet'])for(const [pathname,hash]of [['/','#status'],['/status',''],['/status/','']]){
      const replaced=[];
      Object.defineProperty(globalThis,'location',{configurable:true,value:{pathname,hash,href:'https://example.invalid'+pathname+hash,
        replace:value=>replaced.push(value)}});
      createNavigationController({APP_CLUSTER:cluster}).syncPageRoute();
      assert.deepEqual(replaced,[cluster==='devnet'?'/admin#admin-service-status':'/#docs']);
    }
  }finally{if(before)Object.defineProperty(globalThis,'location',before);else delete globalThis.location;}
});
test('actual Mainnet navigation normalizes synchronously and continues page work',()=>{
  const before=Object.getOwnPropertyDescriptor(globalThis,'location'),oldHistory=Object.getOwnPropertyDescriptor(globalThis,'history');
  try{
    for(const [pathname,hash]of [['/','#status'],['/status',''],['/status/','']]){
      const location={pathname,hash,href:'https://example.invalid'+pathname+hash,replace:()=>assert.fail('Do not defer help rendering to a hashchange event')};
      Object.defineProperty(globalThis,'location',{configurable:true,value:location});
      Object.defineProperty(globalThis,'history',{configurable:true,value:{state:null,replaceState:(_state,_title,destination)=>{
        const url=new URL(destination,location.href);Object.assign(location,{pathname:url.pathname,hash:url.hash,href:url.href});
      }}});
      const reached=Error('Page work reached');
      const controller=createNavigationController({APP_CLUSTER:'mainnet-beta',normalizeDirectPagePathForHashRoute:()=>{throw reached;}});
      assert.throws(()=>controller.syncPageRoute(),e=>e===reached);
      assert.equal(location.pathname,'/');assert.equal(location.hash,'#docs');
    }
  }finally{
    if(before)Object.defineProperty(globalThis,'location',before);else delete globalThis.location;
    if(oldHistory)Object.defineProperty(globalThis,'history',oldHistory);else delete globalThis.history;
  }
});
