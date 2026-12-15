import test from 'node:test';
import assert from 'node:assert/strict';
import {pairedCoins,pairedTotals,claimAllPaired,combinedClaimMessage,loadPairedClaims} from '../src/features/shared/paired-claims.js';
import {claimAllGroups,lamportsToSol} from '../src/features/shared/claim-all-loop.js';
import {createClaimTogether} from '../src/features/shared/wallet-claim.js';

const session={address:'AVAILABILITY-WALLET'};
const row=(mint,kind='creator',extra={})=>({mint,kind,symbol:'USDC',decimals:6,earnedUnits:'123456789012345678901',claimedUnits:'1000001',claimableUnits:'123456789012344678893',pendingUnits:'7',...extra});
const listing=(claims,extra={})=>({wallet:session.address,enabled:true,claims,...extra});
const unavailableMessage='Pair-token payouts are temporarily unavailable. Check your unpaid rewards again later.';
const base={session,assertCurrent:current=>assert.equal(current,session)};

test('known unavailable creator referral and X payouts keep exact balances without wallet prompts or POSTs',async()=>{
 for(const kind of ['creator','referral','x']){
  const data=listing([row('AAA',kind)],{kinds:{[kind]:false}}),before=structuredClone(data),coins=pairedCoins(data,kind);
  let prompts=0,posts=0;
  const result=await claimAllPaired({...base,kind,load:async()=>data,ensureSession:async()=>{prompts++;return true;},request:async()=>{posts++;throw Error('Unexpected POST');}});
  assert.equal(prompts,0);assert.equal(posts,0);assert.equal(result.paidLamports,0n);assert.equal(result.paidCoins,0);assert.equal(result.pending,0);assert.deepEqual(result.paidText,[]);
  assert.deepEqual(result.failures,[{mint:'AAA',key:'AAA',error:unavailableMessage}]);assert.equal(result.unavailable,true);
  assert.equal(coins[0].earned,123456789012345678901n);assert.equal(coins[0].paid,1000001n);assert.equal(coins[0].claimable,123456789012344678893n);assert.equal(coins[0].pending,7n);
  assert.deepEqual(pairedTotals(coins),['123456789012344.678893 USDC']);assert.deepEqual(data,before);
 }
});

test('global execution-unavailable and disabled listings stop positive claims even if a kind says available',async()=>{
 for(const extra of [{executionUnavailable:{code:'PAIRED_CLAIM_ARCHIVE_UNAVAILABLE',error:'Internal archive detail'},kinds:{creator:true}},{enabled:false}]){
  const result=await claimAllPaired({...base,kind:'creator',load:async()=>listing([row('AAA')],extra),ensureSession:()=>assert.fail('No wallet prompt'),request:()=>assert.fail('No unavailable POST')});
  assert.equal(result.failures.length,1);assert.equal(result.failures[0].error,unavailableMessage);assert.equal(result.paidCoins,0);
 }
});

test('known unavailable empty listings never turn missing execution into a zero-entitlement message',async()=>{
 const result=await claimAllPaired({...base,kind:'x',load:async()=>listing([],{kinds:{x:false}}),ensureSession:()=>assert.fail('No wallet prompt'),request:()=>assert.fail('No POST')});
 assert.equal(result.unavailable,true);assert.equal(result.paidCoins,0);assert.deepEqual(result.paidText,[]);
 assert.equal(combinedClaimMessage(null,result,lamportsToSol,'X rewards'),unavailableMessage);
 const sol={paidLamports:1n,paidCoins:1,pending:0,failures:[]};
 assert.equal(combinedClaimMessage(sol,result,lamportsToSol,'X rewards'),'0.000000001 SOL paid from 1 coin. '+unavailableMessage);
});

test('combined SOL success survives unavailable paired groups without another approval or a rejected Promise.all',async()=>{
 let approvals=0,auth=0,pairedPosts=0,solPosts=0;
 const together=createClaimTogether(async prepared=>{approvals++;assert.deepEqual(prepared,[{status:'awaiting-wallet-signature',transaction:'synthetic SOL approval'}]);return[{walletSignedTransaction:'synthetic signed SOL'}];},2);
 const [sol,tokens]=await Promise.all([
  claimAllGroups({together,load:async()=>[{key:'SOL',mint:'SOL',amountLamports:500000000n}],claimGroup:async(group,wrap)=>{
   const response=await wrap(async(path,options)=>{solPosts++;return{data:options.body?.walletSignedTransaction?{status:'paid'}:{status:'awaiting-wallet-signature',transaction:'synthetic SOL approval'}};} )('/sol',{method:'POST',body:{}});
   return response.data.status==='paid'?'paid':'pending';
  }}),
  claimAllPaired({...base,together,kind:'creator',load:async()=>listing([row('AAA')],{kinds:{creator:false}}),ensureSession:async()=>{auth++;return true;},request:async()=>{pairedPosts++;throw Error('Unexpected paired POST');}}),
 ]);
 assert.equal(approvals,1);assert.equal(auth,0);assert.equal(pairedPosts,0);assert.equal(solPosts,2);
 assert.equal(sol.paidLamports,500000000n);assert.equal(tokens.paidCoins,0);assert.equal(tokens.failures.length,1);
 assert.equal(combinedClaimMessage(sol,tokens,lamportsToSol,'creator fees'),'0.5 SOL paid from 1 coin. 1 could not be paid now: '+unavailableMessage);
});

test('fresh reloads stop newly unavailable paired coins while keeping prior verified token payments',async()=>{
 let data=listing([row('AAA','creator',{earnedUnits:'4000000',claimableUnits:'4000000'}),row('BBB')],{kinds:{creator:true}}),loads=0,prompts=0;
 const paths=[];
 const result=await claimAllPaired({...base,kind:'creator',load:async()=>{loads++;return data;},ensureSession:async()=>{prompts++;return true;},request:async path=>{
  paths.push(path);data=listing([row('BBB')],{kinds:{creator:false}});return{data:{mint:'AAA',kind:'creator',status:'paid',amountUnits:'4000000'}};
 }});
 assert.deepEqual(paths,['/api/tokens/AAA/paired-claim/creator']);assert.equal(prompts,1);assert.equal(loads,3);
 assert.deepEqual(result.paidText,['4 USDC']);assert.equal(result.paidCoins,1);assert.equal(result.failures.length,1);assert.equal(result.failures[0].mint,'BBB');
 assert.equal(combinedClaimMessage(null,result,lamportsToSol,'creator fees'),'4 USDC paid from 1 coin. 1 could not be paid now: '+unavailableMessage);
});

test('per-kind availability keeps another kind claimable and selected-mint failures stay scoped',async()=>{
 let data=listing([row('AAA')],{kinds:{creator:true,referral:false}}),prompts=0,posts=0;
 const result=await claimAllPaired({...base,kind:'creator',load:async()=>data,ensureSession:async()=>{prompts++;return true;},request:async()=>{
  posts++;data=listing([],{kinds:{creator:true,referral:false}});return{data:{mint:'AAA',kind:'creator',status:'paid',amountUnits:'123456789012344678893'}};
 }});
 assert.equal(prompts,1);assert.equal(posts,1);assert.equal(result.paidCoins,1);assert.deepEqual(result.paidText,['123456789012344.678893 USDC']);
 const selected=await claimAllPaired({...base,kind:'referral',mint:'BBB',load:async()=>listing([row('AAA','referral'),row('BBB','referral')],{kinds:{referral:false}}),ensureSession:()=>assert.fail('No wallet prompt'),request:()=>assert.fail('No POST')});
 assert.deepEqual(selected.failures,[{mint:'BBB',key:'BBB',error:unavailableMessage}]);
});

test('wallet changes and mismatched listing wallets never authorize a paired POST',async()=>{
 let prompts=0,posts=0;
 const result=await claimAllPaired({...base,kind:'creator',load:async()=>listing([row('AAA')],{kinds:{creator:true}}),assertCurrent:()=>{throw Error('Wallet changed');},ensureSession:async()=>{prompts++;return true;},request:async()=>{posts++;}});
 assert.equal(prompts,0);assert.equal(posts,0);assert.equal(result.failures[0].error,'Wallet changed');
 const data=await loadPairedClaims({apiRequest:async()=>({data:listing([row('AAA')],{wallet:'OTHER-WALLET',kinds:{creator:true}})})},session,{fresh:true});
 assert.equal(data,null);
});

test('missing failed or foreign-wallet listings remain unavailable instead of implying no entitlement',async()=>{
 const failed=await loadPairedClaims({apiRequest:async()=>{throw Error('Offline');}},session,{fresh:true});
 const foreign=await loadPairedClaims({apiRequest:async()=>({data:listing([row('AAA')],{wallet:'OTHER-WALLET'})})},session,{fresh:true});
 for(const data of [null,undefined,{},listing(undefined),listing(null),failed,foreign]){
  const result=await claimAllPaired({...base,kind:'creator',load:async()=>data,ensureSession:()=>assert.fail('No prompt without a listing'),request:()=>assert.fail('No POST without a listing')});
  assert.equal(result.unavailable,true);assert.deepEqual(result.paidText,[]);assert.equal(result.paidCoins,0);
  assert.equal(combinedClaimMessage(null,result,lamportsToSol,'creator fees'),unavailableMessage);
 }
});

test('positive partial token receipts count each paid coin once and keep unresolved payouts pending',async()=>{
 let loads=0;
 const result=await claimAllPaired({...base,kind:'creator',load:async()=>{loads++;return listing([row('AAA'),row('BBB')],{kinds:{creator:true}});},ensureSession:async()=>true,
  request:async path=>({data:{mint:path.split('/')[3],kind:'creator',status:'partial',amountUnits:'1000001'}})});
 assert.equal(loads,3);assert.equal(result.paidCoins,2);assert.equal(result.pending,2);assert.deepEqual(result.paidText,['2.000002 USDC']);assert.deepEqual(result.failures,[]);
 assert.equal(combinedClaimMessage(null,result,lamportsToSol,'creator fees'),'2.000002 USDC paid from 2 coins. 2 payouts are still being verified; check again shortly.');
});

test('missing malformed or noncanonical paid amounts never become a payment or a zero-amount receipt',async()=>{
 for(const status of ['paid','partial'])for(const amount of [undefined,null,123,{},'', ' 1','+1','01','-1','1.5','1e6']){
  let calls=0;
  const result=await claimAllPaired({...base,kind:'creator',load:async()=>calls?listing([]):listing([row('AAA')]),ensureSession:async()=>true,request:async()=>{
   calls++;return{data:{mint:'AAA',kind:'creator',status,...(amount===undefined?{}:{amountUnits:amount})}};
  }});
  assert.equal(result.paidCoins,0,`${status}: ${String(amount)}`);assert.deepEqual(result.paidText,[]);assert.equal(result.pending,0);assert.equal(result.failures.length,1);
  assert.match(result.failures[0].error,/amount.*verified/i);
 }
});

test('verification-pending and exact zero partial amounts never invent paid tokens or paid coins',async()=>{
 for(const proof of [{status:'verification-pending'},{status:'partial',amountUnits:'0'}]){
  const result=await claimAllPaired({...base,kind:'creator',load:async()=>listing([row('AAA')]),ensureSession:async()=>true,
   request:async()=>({data:{mint:'AAA',kind:'creator',...proof}})});
  assert.equal(result.paidCoins,0);assert.deepEqual(result.paidText,[]);assert.equal(result.pending,1);assert.deepEqual(result.failures,[]);
 }
});

test('malformed or rejected paired listings preserve concurrent SOL success without prompts or POSTs',async()=>{
 const badRows=[null,row('AAA','creator',{earnedUnits:'invalid'}),row(null),row(123),row('AAA','creator',{claimableUnits:'-1'}),row('AAA','creator',{claimedUnits:1}),row('AAA','creator',{decimals:-1})];
 const loaders=[...badRows.map(value=>async()=>listing([value])),async()=>{throw Error('Paired listing offline');}];
 for(const load of loaders){
  const together=createClaimTogether(()=>assert.fail('No wallet approval needed'),2);
  const [sol,tokens]=await Promise.all([
   claimAllGroups({together,load:async()=>[{key:'SOL',mint:'SOL',amountLamports:500000000n}],claimGroup:async()=> 'paid'}),
   claimAllPaired({...base,together,kind:'creator',load,ensureSession:()=>assert.fail('No paired wallet prompt'),request:()=>assert.fail('No malformed-listing POST')}),
  ]);
  assert.equal(sol.paidLamports,500000000n);assert.equal(tokens.unavailable,true);assert.equal(tokens.paidCoins,0);assert.deepEqual(tokens.paidText,[]);
  assert.equal(combinedClaimMessage(sol,tokens,lamportsToSol,'creator fees'),'0.5 SOL paid from 1 coin. '+unavailableMessage);
 }
});

test('malformed or rejected fresh reloads preserve earlier paired payments and report remaining availability honestly',async()=>{
 for(const badReload of [async()=>listing([null]),async()=>{throw Error('Paired reload offline');}]){
  let loads=0,posts=0,prompts=0;
  const result=await claimAllPaired({...base,kind:'creator',load:async()=>++loads===1?listing([row('AAA')]):badReload(),ensureSession:async()=>{prompts++;return true;},request:async()=>{
   posts++;return{data:{mint:'AAA',kind:'creator',status:'paid',amountUnits:'1000001'}};
  }});
  assert.equal(posts,1);assert.equal(prompts,1);assert.equal(loads,2);assert.equal(result.paidCoins,1);assert.deepEqual(result.paidText,['1.000001 USDC']);assert.equal(result.unavailable,true);
  assert.equal(combinedClaimMessage(null,result,lamportsToSol,'creator fees'),'1.000001 USDC paid from 1 coin. '+unavailableMessage);
 }
});

const original={generationId:'devnet_test',intentId:'a'.repeat(64),quoteMint:'B'.repeat(44),decimals:6,amountUnits:'1000001'};
const retained=(kind='x',extra={})=>listing([row('AAA',kind,{quoteMint:original.quoteMint,claimableUnits:'0',recovery:{...original},...extra})],
  {kinds:{[kind]:false},executionUnavailable:{code:'PAIRED_CLAIM_ARCHIVE_UNAVAILABLE'}});
const noPrompt=()=>assert.fail('Receipt checks must not ask for approval or interactive sign-in.');

test('restart checks only the listed paired original without allowing a new claim or double counting a stale listing',async()=>{
 for(const kind of ['x','creator','referral']){
  const data=retained(kind),requests=[];
  const run=async status=>claimAllPaired({...base,kind,load:async()=>structuredClone(data),ensureSession:noPrompt,
   request:async(path,options)=>{
    requests.push({path,...options});
    return{data:{mint:'AAA',kind,wallet:session.address,...original,status,originalOnly:true,financialAdmission:false}};
   }});
  const pending=await run('verification-pending');
  assert.equal(pending.pending,1);assert.equal(pending.paidCoins,0);assert.deepEqual(pending.failures,[]);
  const paid=await run('paid');
  assert.equal(paid.paidCoins,1);assert.deepEqual(paid.paidText,['1.000001 USDC']);assert.deepEqual(paid.failures,[]);
  assert.deepEqual(requests,Array(2).fill({path:'/api/tokens/AAA/paired-claim/'+kind,method:'POST',
   body:{generationId:original.generationId,intentId:original.intentId,recoveryOnly:true}}));
 }
});

test('paired receipt refuses a changed original, account, asset, units or execution mode',async()=>{
 for(const change of [{intentId:'b'.repeat(64)},{generationId:'other'},{wallet:'OTHER'},{mint:'BBB'},{kind:'creator'},
   {quoteMint:'C'.repeat(44)},{decimals:8},{amountUnits:'1'},{originalOnly:false},{financialAdmission:true},{status:'awaiting-wallet-signature'}]){
  let posts=0;
  const result=await claimAllPaired({...base,kind:'x',load:async()=>retained(),ensureSession:noPrompt,request:async()=>{
   posts++;return{data:{mint:'AAA',kind:'x',wallet:session.address,...original,status:'paid',originalOnly:true,financialAdmission:false,...change}};
  }});
  assert.equal(posts,1);assert.equal(result.paidCoins,0);assert.equal(result.failures.length,1);
 }
});

test('a missing or malformed X original cannot fall through to an empty claim or an approval',async()=>{
 for(const recovery of [undefined,{...original,intentId:'short'},{...original,decimals:8},{...original,quoteMint:'changed'}]){
  const data=retained('x',{claimableUnits:'1',recovery});delete data.executionUnavailable;data.kinds.x=true;
  let posts=0,prompts=0;
  const result=await claimAllPaired({...base,kind:'x',load:async()=>data,ensureSession:async()=>{prompts++;return true;},request:async()=>{posts++;throw Error('No POST');}});
  assert.equal(posts,0);assert.equal(prompts,0);assert.equal(result.paidCoins,0);assert.equal(result.unavailable,true);
 }
});
