import test from 'node:test';
import assert from 'node:assert/strict';
import * as policy from '../server/devnet-generation-policy.mjs';
import {loadServerEnvironment} from '../server/environment.mjs';
import {startApplicationServices} from '../server/application-services.mjs';
import {requireApplicationShutdown,APPLICATION_SHUTDOWN_ROLES} from '../server/application-shutdown.mjs';
import {requireDevnetResetPreview} from '../server/devnet-reset-preview.mjs';
const env=()=>({SOLANA_CLUSTER:'devnet',VITE_SOLANA_CLUSTER:'devnet',FUNDED_API_ONLY:'true',FUNDED_SKIP_LOCAL_ENV:'true',FUNDED_DEVNET_GENERATION_POLICY_FILE:'/run/funded-devnet-generation/policy.json',FUNDED_DEVNET_GENERATION_POLICY_SHA256:'a'.repeat(64),FUNDED_DEVNET_GENERATION_CUSTODY_API:'true',FUNDED_SIGNER_URL:'http://custody:9000',FUNDED_SIGNER_TOKEN_FILE:'/run/app-custody/token'});

test('explicit custody API selection accepts only the separate pinned client mode and leaves preview unchanged',()=>{
 assert.equal(typeof policy.validateDevnetGenerationCustodyAPISelection,'function');
 assert.equal(policy.validateDevnetGenerationCustodyAPISelection({}),false);
 assert.equal(policy.validateDevnetGenerationCustodyAPISelection(env()),true);
 assert.equal(policy.assertDevnetGenerationRuntimeMode({env:env()}),'custody-api');
 assert.equal(requireDevnetResetPreview(env()),false);
 assert.throws(()=>requireDevnetResetPreview({...env(),FUNDED_DEVNET_RESET_PREVIEW:'true'}),/preview/i);
 for(const patch of [{FUNDED_DEVNET_GENERATION_CUSTODY_API:'false'},{FUNDED_DEVNET_GENERATION_POLICY_FILE:undefined,FUNDED_DEVNET_GENERATION_POLICY_SHA256:undefined},{SOLANA_CLUSTER:'mainnet-beta'},{FUNDED_API_ONLY:'false'},{FUNDED_SKIP_LOCAL_ENV:'false'},{FUNDED_DEVNET_RESET_PREVIEW:'true'},{FUNDED_DEVNET_RESET_PREVIEW:'False'},{FUNDED_SIGNER_URL:undefined},{FUNDED_SIGNER_TOKEN_FILE:undefined},{FUNDED_SIGNER_URL:'http://user:pass@custody/'},{FUNDED_SIGNER_URL:'http://custody/?token=bad'},{FUNDED_SIGNER_TOKEN_FILE:'/run/../secret'}])assert.throws(()=>policy.assertDevnetGenerationRuntimeMode({env:{...env(),...patch}}),/generation|custody API/i);
});

test('custody API rejects mixed roles and all private monetary reference names without evaluating accessors',()=>{
 for(const name of ['FUNDED_DEVNET_GENERATION_RESIDENT','FUNDED_DEVNET_GENERATION_PRICE_RESIDENT','FUNDED_DEVNET_GENERATION_OPERATOR','FUNDED_CUSTODY_DATABASE_URL_FILE','FUNDED_DEVNET_GENERATION_OPERATOR_DATABASE_URL_FILE','PRICE_SIGNER_CONFIG_FILE','FUNDED_PRICE_PEER_TOKEN_FILE','SOLANA_KEEPER_SECRET_KEY_FILE','FUNDED_COMMUNITY_APP_OWNER_KEYPAIR_FILE','FUNDED_ADMIN_OPERATIONS_SIGNER_FILE','FUNDED_SIGNER_TOKEN','FUNDED_SIGNER_KEYS','FUNDED_SIGNER_REWARD_ROOTS_FILE']){
  let reads=0;const value=env();Object.defineProperty(value,name,{enumerable:true,get(){reads++;throw Error('private reference getter');}});
  assert.throws(()=>policy.assertDevnetGenerationRuntimeMode({env:value}),/custody API|generation/i);assert.equal(reads,0,name);
 }
 let reads=0;const value=env();Object.defineProperty(value,'FUNDED_DEVNET_GENERATION_CUSTODY_API',{enumerable:true,get(){reads++;throw Error('selector getter');}});assert.throws(()=>policy.assertDevnetGenerationRuntimeMode({env:value}),/selector|generation/i);assert.equal(reads,0);
});

test('custody API endpoint refuses nonroot paths before eager token file access',()=>{
 for(const endpoint of ['http://custody:9000/legacy-sign','http://custody:9000/private/']){
  let reads=0;assert.throws(()=>loadServerEnvironment({env:{...env(),FUNDED_SIGNER_URL:endpoint},readFile:()=>{reads++;throw Error('token accessed');}}),/custody API.*endpoint/i);assert.equal(reads,0);
 }
});

test('selected app environment preserves separate identity/session auth and never eagerly loads token or local files',()=>{
 const value={...env(),FUNDED_WALLET_IDENTITY_URL:'http://identity:9010',FUNDED_WALLET_IDENTITY_TOKEN_FILE:'/run/app-identity/token',FUNDED_ADMIN_JWT_SECRET:'existing-session-auth',X_CLIENT_SECRET:'existing-oauth-auth'};let reads=0;
 assert.doesNotThrow(()=>loadServerEnvironment({env:value,readFile:()=>{reads++;throw Error('file access');}}));assert.equal(reads,0);assert.equal(value.FUNDED_SIGNER_TOKEN,undefined);
});

test('selected app services require an actual app generation before financial dependency getters',async()=>{
 let touches=0;await assert.rejects(startApplicationServices({env:env(),generationAdmission:{},get store(){touches++;throw Error('store accessed');},get v3AuthorityKeypair(){touches++;throw Error('key constructor accessed');}}),/actual.*generation|generation.*admission/i);assert.equal(touches,0);
});

test('application shutdown joins the optional custody client and retains every required named role',async()=>{
 const idle=()=>({stop(){},async drain(){}}),services=Object.fromEntries(APPLICATION_SHUTDOWN_ROLES.map(name=>[name,idle()]));let stopped=0,drained=0;const client={stop(){stopped++;},async drain(){drained++;}};services.custodyClient=client;
 const controllers=requireApplicationShutdown({services,store:{close(){}}});for(const controller of controllers)controller.stop();await Promise.all(controllers.map(controller=>controller.drain()));assert.equal(stopped,1);assert.equal(drained,1);
 const missing={...services};delete missing.financialWorkers;assert.throws(()=>requireApplicationShutdown({services:missing,store:{close(){}}}),/complete/i);
 assert.throws(()=>requireApplicationShutdown({services:{...services,other:idle()},store:{close(){}}}),/complete/i);
});
