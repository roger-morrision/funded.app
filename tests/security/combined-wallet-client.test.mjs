import test from 'node:test';
import assert from 'node:assert/strict';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import { runInNewContext } from 'node:vm';
import * as combined from '../../wallet-combined-signin.js';
import {createWalletSignIn} from '../../wallet-signin.js';
import {createCombinedWalletAuth} from '../../server/combined-wallet-auth.mjs';
const origin='https://funded.vip',cluster='devnet';
const kp=nacl.sign.keyPair(),wallet=bs58.encode(kp.publicKey);
const challenge=(kind='siws',now=Date.now())=>({challengeId:'a'.repeat(43),kind,origin,cluster,expiresAt:now+60000,...(kind==='siws'?{input:{domain:'funded.vip',uri:origin+'/',version:'1',statement:'Sign in',nonce:'a'.repeat(48),chainId:'solana:devnet',issuedAt:new Date(now).toISOString(),expirationTime:new Date(now+60000).toISOString()}}:{appUrl:origin+'/?walletAuthNonce='+ 'b'.repeat(48)})});
const verified=()=>({authenticated:true,wallet,expiresAt:Date.now()+60000});
const provider=()=>({isConnected:true,publicKey:{toBase58:()=>wallet},signTransaction:async()=>{},signIn:async()=>({account:{address:wallet,publicKey:kp.publicKey},signedMessage:new TextEncoder().encode('signed message'),signature:new Uint8Array(64),signatureType:'ed25519'})});
const request=async(path)=>({available:true,data:path.endsWith('/prepare')?challenge():{authenticated:false}});

test('raw Phantom SIWS address formats reach real server signature verification with one approval', async () => {
 for (const format of ['public-key', 'string']) {
  const records=new Map();let prompts=0;
  const auth=createCombinedWalletAuth({authPut:async(_kind,key,value)=>records.set(key,value),
   authRead:async(_kind,key)=>records.get(key),authTake:async(_kind,key)=>{const value=records.get(key);records.delete(key);return value;}},
   async address=>({...verified(),wallet:address}));
  const c=await auth.prepareCombined('siws',origin,cluster),i=c.input;
  const message=new TextEncoder().encode(`${i.domain} wants you to sign in with your Solana account:\n${wallet}\n\n${i.statement}\n\nURI: ${i.uri}\nVersion: ${i.version}\nChain ID: ${i.chainId}\nNonce: ${i.nonce}\nIssued At: ${i.issuedAt}\nExpiration Time: ${i.expirationTime}`);
  const p=provider();p.signIn=async()=>{prompts++;return {address:format==='string'?wallet:p.publicKey,
   signedMessage:message,signature:nacl.sign.detached(message,kp.secretKey)};};
  p.connect=()=>assert.fail('second connect prompt');p.signMessage=()=>assert.fail('second sign prompt');
  const result=await combined.connectWalletWithCombinedSignIn({provider:p,
   request:async path=>({available:true,data:path.endsWith('/prepare')?c:{authenticated:false}}),
   complete:body=>auth.verifyCombined(body,origin,cluster),origin,cluster});
  assert.equal(result.authenticated,true);assert.equal(result.provider,p);assert.equal(prompts,1);
 }
});

test('raw Phantom SIWS rejects missing malformed and conflicting account addresses without fallback', async () => {
 const other=bs58.encode(nacl.sign.keyPair().publicKey);
 for (const fields of [{},{address:null},{address:{}},{address:{toString:()=>wallet}},
  {address:'1111'},{address:other},{address:{toBase58:()=>other}},
  {account:{address:wallet},address:other},{account:{address:other},address:wallet},
  {account:{},address:wallet},{account:null,address:wallet}]) {
  const p=provider(),output=await p.signIn();delete output.account;Object.assign(output,fields);
  p.signIn=async()=>output;
  await assert.rejects(combined.connectWalletWithCombinedSignIn({provider:p,request,
   complete:()=>assert.fail('invalid account reached verification'),connect:()=>assert.fail('fallback'),origin,cluster}));
 }
});

test('raw Phantom SIWS cannot authenticate a different signer or modified challenge', async () => {
 for (const tamper of ['signer','message']) {
  const records=new Map();let issued=0;
  const auth=createCombinedWalletAuth({authPut:async(_kind,key,value)=>records.set(key,value),
   authRead:async(_kind,key)=>records.get(key),authTake:async(_kind,key)=>{const value=records.get(key);records.delete(key);return value;}},
   async()=>{issued++;return verified();});
  const c=await auth.prepareCombined('siws',origin,cluster),i=c.input;
  const message=new TextEncoder().encode(`${i.domain} wants you to sign in with your Solana account:\n${wallet}\n\n${i.statement}\n\nURI: ${i.uri}\nVersion: ${i.version}\nChain ID: ${i.chainId}\nNonce: ${i.nonce}\nIssued At: ${i.issuedAt}\nExpiration Time: ${i.expirationTime}${tamper==='message'?' altered':''}`);
  const p=provider();p.signIn=async()=>({address:p.publicKey,signedMessage:message,
   signature:nacl.sign.detached(message,tamper==='signer'?nacl.sign.keyPair().secretKey:kp.secretKey)});
  let completed=0;
  await assert.rejects(combined.connectWalletWithCombinedSignIn({provider:p,
   request:async path=>({available:true,data:path.endsWith('/prepare')?c:{authenticated:false}}),
   complete:body=>{completed++;return auth.verifyCombined(body,origin,cluster);},origin,cluster}),/Wallet sign-in could not be completed/);
  assert.equal(completed,1);assert.equal(issued,0);assert.equal(records.size,1);
 }
});

test('genuine SIWS bytes from another realm reach real server signature verification', async () => {
 const foreignBytes=runInNewContext('(bytes) => new Uint8Array(bytes)');
 for (const field of ['publicKey','signature','signedMessage']) {
  const records=new Map();
  const auth=createCombinedWalletAuth({
   authPut:async (_kind,key,value)=>records.set(key,value),
   authRead:async (_kind,key)=>records.get(key),
   authTake:async (_kind,key)=>{const value=records.get(key);records.delete(key);return value;},
  },async address=>({...verified(),wallet:address}));
  const c=await auth.prepareCombined('siws',origin,cluster),i=c.input;
  const message=new TextEncoder().encode(`${i.domain} wants you to sign in with your Solana account:\n${wallet}\n\n${i.statement}\n\nURI: ${i.uri}\nVersion: ${i.version}\nChain ID: ${i.chainId}\nNonce: ${i.nonce}\nIssued At: ${i.issuedAt}\nExpiration Time: ${i.expirationTime}`);
  const output={account:{address:wallet,publicKey:kp.publicKey},signedMessage:message,signature:nacl.sign.detached(message,kp.secretKey),signatureType:'ed25519'};
  const bytes=field==='publicKey'?output.account:output;
  bytes[field]=foreignBytes(bytes[field]);
  const p=provider();p.signIn=async()=>output;
  const result=await combined.connectWalletWithCombinedSignIn({provider:p,
   request:async path=>({available:true,data:path.endsWith('/prepare')?c:{authenticated:false}}),
   complete:body=>auth.verifyCombined(body,origin,cluster),origin,cluster});
  assert.equal(result.authenticated,true,`${field} must retain its Uint8Array contract across realms`);
 }
});

test('SIWS byte validation rejects other views and forged Uint8Array tags before verification', async () => {
 const forgedView=new Uint16Array(32);Object.defineProperty(forgedView,Symbol.toStringTag,{value:'Uint8Array'});
 const invalid=[new DataView(new ArrayBuffer(64)),new Uint16Array(32),forgedView,
  {[Symbol.toStringTag]:'Uint8Array',length:64},Array(64).fill(0)];
 for (const field of ['publicKey','signature','signedMessage']) for (const value of invalid) {
  const p=provider(),output=await p.signIn();
  (field==='publicKey'?output.account:output)[field]=value;
  p.signIn=async()=>output;
  await assert.rejects(combined.connectWalletWithCombinedSignIn({provider:p,request,
   complete:()=>assert.fail('Invalid byte types reached verification.'),origin,cluster}),
   field==='publicKey'?/Wallet account changed/:/Invalid SIWS signature output/);
 }
});

test('cross-realm SIWS bytes retain account and signature size validation', async () => {
 const foreignBytes=runInNewContext('(bytes) => new Uint8Array(bytes)');
 const invalid=[
  ['publicKey',nacl.sign.keyPair().publicKey,/Wallet account changed/],
  ['signature',new Uint8Array(0),/Invalid SIWS signature output/],
  ['signature',new Uint8Array(63),/Invalid SIWS signature output/],
  ['signature',new Uint8Array(65),/Invalid SIWS signature output/],
  ['signedMessage',new Uint8Array(0),/Invalid SIWS signature output/],
  ['signedMessage',new Uint8Array(6145),/Invalid SIWS signature output/],
 ];
 for (const [field,value,error] of invalid) {
  const p=provider(),output=await p.signIn();
  (field==='publicKey'?output.account:output)[field]=foreignBytes(value);
  p.signIn=async()=>output;
  await assert.rejects(combined.connectWalletWithCombinedSignIn({provider:p,request,
   complete:()=>assert.fail('Invalid wallet proof reached verification.'),origin,cluster}),error);
 }
});

test('oversized SIWS arrays are rejected before copying despite forged own length', async () => {
 const NativeUint8Array=Uint8Array;
 for (const [field,size,error] of [
  ['publicKey',33,/Wallet account changed/],
  ['signature',65,/Invalid SIWS signature output/],
  ['signedMessage',6145,/Invalid SIWS signature output/],
 ]) {
  const p=provider(),output=await p.signIn(),oversized=new NativeUint8Array(size);
  Object.defineProperty(oversized,'length',{get:()=>field==='publicKey'?32:field==='signature'?64:1});
  (field==='publicKey'?output.account:output)[field]=oversized;
  let copies=0,completions=0,retries=0;
  p.signIn=async()=>output;
  globalThis.Uint8Array=class extends NativeUint8Array {
   constructor(value,...args) { if(value===oversized)copies++;super(value,...args); }
  };
  try {
   await assert.rejects(combined.connectWalletWithCombinedSignIn({provider:p,request,
    complete:()=>{completions++;},connect:()=>{retries++;},origin,cluster}),error);
  } finally {globalThis.Uint8Array=NativeUint8Array;}
  assert.equal(copies,0,`${field} must be bounded before allocating a copy`);
  assert.equal(completions,0);
  assert.equal(retries,0);
 }
});

test('combined SIWS uses exactly one signIn and sends only public proof',async()=>{
 const p=provider();let prompts=0,body;
 p.connect=async()=>assert.fail('second connection prompt');p.signMessage=async()=>assert.fail('second signature prompt');
 const signIn=p.signIn;p.signIn=async input=>{prompts++;assert.equal(input.domain,'funded.vip');return signIn();};
 const result=await combined.connectWalletWithCombinedSignIn({provider:p,request,complete:async input=>{body=input;return verified();},origin,cluster});
 assert.equal(prompts,1);assert.equal(result.authenticated,true);assert.equal(body.wallet,wallet);assert.equal(body.signatureType,'ed25519');assert.equal(body.signature,bs58.encode(new Uint8Array(64)));assert.equal(body.signedMessage,Buffer.from('signed message').toString('base64'));
});
test('reuses a verified same-wallet session without a prompt',async()=>{
 const p=provider();p.signIn=async()=>assert.fail('prompt on existing session');
 const result=await combined.connectWalletWithCombinedSignIn({provider:p,request:async()=>({available:true,data:verified()}),origin,cluster});assert.equal(result.authenticated,true);
});
test('SIWS cancellation never falls back or submits proof',async()=>{
 const p=provider();p.signIn=async()=>{throw Error('cancelled');};await assert.rejects(combined.connectWalletWithCombinedSignIn({provider:p,request,complete:()=>assert.fail(),connect:()=>assert.fail('fallback'),origin,cluster}),/cancelled/);
});
test('missing capability and unavailable preparation connect only; passive refresh never signs',async()=>{
 for(const mode of ['capability','offline','passive']){const p=provider();let connected=0;p.signIn=mode==='capability'?undefined:()=>assert.fail('prompt');const r=await combined.connectWalletWithCombinedSignIn({provider:p,request:mode==='offline'?async()=>{throw Error('offline');}:request,interactive:mode!=='passive',connect:async()=>{connected++;return {provider:p,publicKey:p.publicKey};},origin,cluster});assert.equal(r.authenticated,false);assert.equal(connected,1);}
});
test('malformed challenge fails before wallet approval',async()=>{
 for(const patch of [{origin:'https://evil.test'},{cluster:'mainnet-beta'},{kind:'phantom-connect'},{expiresAt:0},{input:{...challenge().input,uri:'https://evil.test/'}}]){const p=provider();p.signIn=()=>assert.fail('prompt');await assert.rejects(combined.connectWalletWithCombinedSignIn({provider:p,request:async()=>({available:true,data:{...challenge(),...patch}}),origin,cluster}));}
});
test('invalid SIWS wallet output and verified wallet response fail',async()=>{
 for(const mode of ['account','signature','message','verified']){const p=provider(),output=await p.signIn();if(mode==='account')output.account.address=bs58.encode(nacl.sign.keyPair().publicKey);if(mode==='signature')output.signature=new Uint8Array(63);if(mode==='message')output.signedMessage=new Uint8Array(8193);p.signIn=async()=>output;await assert.rejects(combined.connectWalletWithCombinedSignIn({provider:p,request,complete:async()=>({...verified(),wallet:mode==='verified'?'wrong':wallet}),origin,cluster}));}
});
const phantomSession=(c,patch={})=>({publicKey:wallet,session:bs58.encode(nacl.sign(new TextEncoder().encode(JSON.stringify({app_url:c.appUrl,timestamp:Math.floor(Date.now()/1000),chain:'solana',cluster,...patch})),kp.secretKey))});
test('Phantom redeems only fresh exact nonce-bound signed session with public proof',async()=>{
 const c=challenge('phantom-connect'),session=phantomSession(c);let body;
 assert.equal((await combined.redeemPhantomConnectSignIn({session,challenge:c,complete:async input=>{body=input;return verified();},origin,cluster})).wallet,wallet);assert.deepEqual(body,{challengeId:c.challengeId,kind:'phantom-connect',wallet,session:session.session});
 for(const app_url of [origin+'/',origin+'/?walletAuthNonce=other'])assert.equal(await combined.redeemPhantomConnectSignIn({session:phantomSession(c,{app_url}),challenge:c,complete:()=>assert.fail('ordinary session authenticated'),origin,cluster}),null);
});
test('Phantom rejects forged sessions and wrong network before redemption',async()=>{
 const c=challenge('phantom-connect');for(const session of [phantomSession(c,{cluster:'mainnet-beta'}),{...phantomSession(c),publicKey:bs58.encode(nacl.sign.keyPair().publicKey)}])await assert.rejects(combined.redeemPhantomConnectSignIn({session,challenge:c,complete:()=>assert.fail(),origin,cluster}));
});
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
test('combined completion serializes old legacy sign-in and later explicit logout',async()=>{
 const gate=deferred(),events=[];let current={authenticated:false};const p=provider();p.signMessage=async()=>{await gate.promise;return new Uint8Array(64);};
 const signIn=createWalletSignIn({assertCurrent:()=>{},encodeSignature:()=>'',request:async(path)=>{events.push(path);if(path.endsWith('/prepare'))return {available:true,data:{challengeId:'legacy',statement:'legacy'}};if(path.endsWith('/verify'))current=verified();return {available:true,data:current};}});
 const first=signIn.ensure({address:wallet,provider:p,version:1},{interactive:true});await new Promise(r=>setImmediate(r));
 const next=signIn.completeCombined({wallet,kind:'siws'});const logout=signIn.logout();gate.resolve();await Promise.all([first,next,logout]);assert.deepEqual(events,['/api/referrals/session','/api/referrals/session/prepare','/api/referrals/session/verify','/api/referrals/session','/api/referrals/session/combined/verify','/api/referrals/session/logout']);
});
test('combined completion logs out different wallet before verify and cleans wrong-wallet response',async()=>{
 const events=[];const signIn=createWalletSignIn({assertCurrent:()=>{},request:async path=>{events.push(path);return {available:true,data:{...verified(),wallet:'other'}};}});await assert.rejects(signIn.completeCombined({wallet}));assert.deepEqual(events,['/api/referrals/session','/api/referrals/session/logout','/api/referrals/session/combined/verify','/api/referrals/session/logout']);
});
test('cancellation during combined verify clears any newly set cookie before rejecting',async()=>{
 let cancelled=false;const events=[];const signIn=createWalletSignIn({assertCurrent:()=>{},request:async path=>{events.push(path);if(path.endsWith('/combined/verify')){cancelled=true;return {available:true,data:verified()};}return {available:true,data:{authenticated:false}};}});await assert.rejects(signIn.completeCombined({wallet},{assertCurrent:()=>{if(cancelled)throw Error('cancelled');}}),/cancelled/);assert.equal(events.at(-1),'/api/referrals/session/logout');
});


test('preparation returns null only for unavailable service and rejects malformed returned URL',async()=>{
 assert.equal(await combined.prepareCombinedWalletSignIn(async()=>({available:false}), 'phantom-connect', origin, cluster),null);
 for(const appUrl of ['https://evil.test/?walletAuthNonce=aaaaaaaa',origin+'/?walletAuthNonce=',origin+'/?walletAuthNonce=aaaaaaaa#redirect'])await assert.rejects(combined.prepareCombinedWalletSignIn(async(path,options)=>{assert.equal(path,'/api/referrals/session/combined/prepare');assert.deepEqual(options,{method:'POST',body:{kind:'phantom-connect',referralCode:null,referralSource:null}});return {available:true,data:{...challenge('phantom-connect'),appUrl}};},'phantom-connect',origin,cluster));
});

test('combined preparation sends selected referral context and leaves server wallet input unchanged', async () => {
 const c=challenge(),p=provider();let approvals=0,prepared=0;
 const originalSignIn=p.signIn;p.signIn=async input=>{assert.equal(input,c.input);approvals++;return originalSignIn(input);};
 const context={referralCode:'FND-AAAAAAAA',referralSource:'telegram'};
 const result=await combined.connectWalletWithCombinedSignIn({provider:p,referralContext:context,
  request:async(path,options)=>{if(path.endsWith('/prepare')){prepared++;assert.deepEqual(options,{method:'POST',body:{kind:'siws',...context}});return{available:true,data:c};}return{available:true,data:{authenticated:false}};},
  complete:async()=>verified(),origin,cluster});
 assert.equal(result.authenticated,true);assert.equal(approvals,1);assert.equal(prepared,1);
});

test('no invite sends explicit null context and preparation cleans invalid caller values', async () => {
 for(const [context,expected] of [[undefined,{referralCode:null,referralSource:null}],
  [{referralCode:' fnd-aaaaaaaa ',referralSource:' X '},{referralCode:'FND-AAAAAAAA',referralSource:'x'}],
  [{referralCode:'bad',referralSource:'telegram'},{referralCode:null,referralSource:null}]]) {
  let body;
  const result=await combined.prepareCombinedWalletSignIn(async(_path,options)=>{body=options.body;return{available:true,data:challenge('phantom-connect')};},'phantom-connect',origin,cluster,context);
  assert.ok(result);assert.deepEqual(body,{kind:'phantom-connect',...expected});
 }
});

test('v3 Phantom referral binding keeps the exact server URL through signed session redemption', async () => {
 const c=challenge('phantom-connect');c.appUrl=origin+'/?walletAuthNonce='+('a'.repeat(48))+'&walletReferralBinding='+('b'.repeat(64));
 const prepared=await combined.prepareCombinedWalletSignIn(async()=>({available:true,data:c}),'phantom-connect',origin,cluster);
 assert.equal(prepared,c);assert.equal(prepared.appUrl,c.appUrl);
 const result=await combined.redeemPhantomConnectSignIn({session:phantomSession(c),challenge:c,complete:async()=>verified(),origin,cluster});
 assert.equal(result.wallet,wallet);
});

test('v3 Phantom referral URL rejects malformed bindings, duplicates and extra parameters', async () => {
 const nonce='a'.repeat(48),binding='b'.repeat(64),base=origin+'/?walletAuthNonce='+nonce;
 for(const appUrl of [base+'&walletReferralBinding='+binding.toUpperCase(),base+'&walletReferralBinding='+binding.slice(1),
  base+'&walletReferralBinding='+binding+'g',base+'&walletReferralBinding='+binding+'&walletReferralBinding='+binding,
  base+'&walletAuthNonce='+nonce+'&walletReferralBinding='+binding,base+'&walletReferralBinding='+binding+'&extra=x',
  base+'&walletReferralBinding=',base+'&walletReferralBinding='+binding+'#fragment',
  origin+'/?walletAuthNonce=short123&walletReferralBinding='+binding,origin+'/?walletAuthNonce='+nonce.toUpperCase()+'&walletReferralBinding='+binding]) {
  await assert.rejects(combined.prepareCombinedWalletSignIn(async()=>({available:true,data:{...challenge('phantom-connect'),appUrl}}),'phantom-connect',origin,cluster),/Invalid Phantom challenge URL/);
 }
});
test('expired existing session cannot suppress fresh SIWS and single output array works',async()=>{
 const p=provider();let prompts=0;const output=await p.signIn();p.signIn=async()=>{prompts++;return [output];};
 const result=await combined.connectWalletWithCombinedSignIn({provider:p,request:async path=>({available:true,data:path.endsWith('/prepare')?challenge():{...verified(),expiresAt:Date.now()+4000}}),complete:async()=>verified(),origin,cluster});assert.equal(result.authenticated,true);assert.equal(prompts,1);
});
test('ordinary Phantom signed session is not authentication even when it predates the challenge',async()=>{
 const c=challenge('phantom-connect');assert.equal(await combined.redeemPhantomConnectSignIn({session:phantomSession(c,{app_url:origin+'/',timestamp:1}),challenge:c,complete:()=>assert.fail(),origin,cluster}),null);
});
test('Phantom same-origin binding still rejects bad timestamps and foreign origins',async()=>{
 const c=challenge('phantom-connect');for(const patch of [{timestamp:1},{timestamp:Math.floor(Date.now()/1000)+60},{app_url:'https://evil.test/'}])await assert.rejects(combined.redeemPhantomConnectSignIn({session:phantomSession(c,patch),challenge:c,complete:()=>assert.fail(),origin,cluster}));
});
test('cancelled guard before verification never changes cookies',async()=>{
 let cancel=false;const events=[];const signIn=createWalletSignIn({request:async path=>{events.push(path);cancel=true;return {available:true,data:{authenticated:false}};},assertCurrent:()=>{}});
 await assert.rejects(signIn.completeCombined({wallet},{assertCurrent:()=>{if(cancel)throw Error('cancelled');}}),/cancelled/);assert.deepEqual(events,['/api/referrals/session']);
});
test('combined completion cannot authenticate from a caller boolean without server proof',async()=>{
 const events=[];const signIn=createWalletSignIn({request:async path=>{events.push(path);return {available:true,data:{authenticated:false}};},assertCurrent:()=>{}});
 await assert.rejects(signIn.completeCombined({wallet,authenticated:true}));assert.deepEqual(events,['/api/referrals/session','/api/referrals/session/combined/verify','/api/referrals/session/logout']);
});

test('wallet changes during combined HTTP verification clear issued cookies before rejecting', async () => {
  for (const format of ['standard', 'raw']) for (const change of ['account', 'disconnect']) {
    const p = provider();
    if (format === 'raw') {
      const output = await p.signIn();
      delete output.account;
      output.address = p.publicKey;
      p.signIn = async () => output;
    }
    const started = deferred(), finish = deferred(), events = [];
    const api = async path => {
      events.push(path);
      if (path.endsWith('/combined/prepare')) return { available:true, data:challenge() };
      if (path.endsWith('/combined/verify')) {
        started.resolve();
        await finish.promise;
        return { available:true, data:verified() };
      }
      return { available:true, data:{ authenticated:false } };
    };
    const signIn = createWalletSignIn({ request:api, assertCurrent:() => {} });
    const connecting = combined.connectWalletWithCombinedSignIn({
      provider:p, request:api, complete:(body, options) => signIn.completeCombined(body, options), origin, cluster,
    });
    await started.promise;
    if (change === 'account') p.publicKey = { toBase58:() => bs58.encode(nacl.sign.keyPair().publicKey) };
    else p.isConnected = false;
    finish.resolve();
    await assert.rejects(connecting, /Wallet account changed/);
    assert.equal(events.at(-1), '/api/referrals/session/logout', `${change} must clear the issued cookie`);
  }
});
