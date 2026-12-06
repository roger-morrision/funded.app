import test from 'node:test';
import assert from 'node:assert/strict';
import {formatUnits,pairedCoins,pairedTotals,claimAllPaired,combinedClaimMessage} from '../src/features/shared/paired-claims.js';
import {lamportsToSol} from '../src/features/shared/claim-all-loop.js';

const row=(mint,kind,units,extra={})=>({mint,kind,symbol:'USDC',decimals:6,earnedUnits:String(units.earned),claimedUnits:String(units.claimed),
  claimableUnits:String(units.claimable),pendingUnits:String(units.pending||0),...extra});

test('pair-token amounts are shown in their own token with its decimals', () => {
  assert.equal(formatUnits('12500000',6),'12.5');
  assert.equal(formatUnits('7',6),'0.000007');
  assert.equal(formatUnits('3',null),'3');
});

test('pair-token rows become one coin per mint, with the referral level split', () => {
  const data={claims:[row('AAA','referral',{earned:5_000_000,claimed:1_000_000,claimable:4_000_000},{level:1}),
    row('AAA','referral',{earned:2_000_000,claimed:0,claimable:2_000_000},{level:2}),
    row('BBB','creator',{earned:9_000_000,claimed:0,claimable:9_000_000}),
    row('CCC','referral',{earned:0,claimed:0,claimable:0},{level:1})],coins:{AAA:{symbol:'AAA'}}};
  const coins=pairedCoins(data,'referral');
  assert.equal(coins.length,1);
  assert.equal(coins[0].label,'$AAA');
  assert.equal(coins[0].earned,7_000_000n);
  assert.equal(coins[0].claimable,6_000_000n);
  assert.equal(coins[0].detail,'L1 5 USDC · L2 2 USDC');
  assert.equal(coins[0].format(6_000_000n),'6 USDC');
  assert.deepEqual(pairedTotals([...coins,...pairedCoins(data,'creator')]),['15 USDC']);
  assert.deepEqual(pairedCoins(null,'x'),[]);
});

test('claim all pair-token coins pays each coin once, or only the chosen coin', async () => {
  let data={claims:[row('AAA','x',{earned:4_000_000,claimed:0,claimable:4_000_000}),row('BBB','x',{earned:1_000_000,claimed:0,claimable:1_000_000})]};
  const paths=[];
  const request=async path=>{
    paths.push(path);
    const mint=path.split('/')[3];
    data={claims:data.claims.map(item=>item.mint===mint?{...item,claimableUnits:'0',claimedUnits:item.earnedUnits}:item)};
    return {data:{mint,kind:'x',status:'paid',amountUnits:mint==='AAA'?'4000000':'1000000'}};
  };
  const shared={session:{address:'W'},kind:'x',load:async()=>data,request,ensureSession:async()=>true,assertCurrent:()=>{}};
  const all=await claimAllPaired(shared);
  assert.deepEqual(paths,['/api/tokens/AAA/paired-claim/x','/api/tokens/BBB/paired-claim/x']);
  assert.deepEqual(all.paidText,['5 USDC']);
  assert.equal(all.paidCoins,2);

  data={claims:[row('AAA','x',{earned:4,claimed:0,claimable:4}),row('BBB','x',{earned:1,claimed:0,claimable:1})]};
  paths.length=0;
  await claimAllPaired({...shared,mint:'BBB'});
  assert.deepEqual(paths,['/api/tokens/BBB/paired-claim/x']);
});

test('a pending or refused pair-token claim is reported, not counted as paid', async () => {
  const data={claims:[row('AAA','creator',{earned:4,claimed:0,claimable:4}),row('BBB','creator',{earned:2,claimed:0,claimable:2})]};
  const request=async path=>{
    const mint=path.split('/')[3];
    if(mint==='BBB')throw new Error('Vault busy');
    return {data:{mint,kind:'creator',status:'verification-pending'}};
  };
  const result=await claimAllPaired({session:{address:'W'},kind:'creator',load:async()=>data,request,ensureSession:async()=>true,assertCurrent:()=>{}});
  assert.deepEqual(result.paidText,[]);
  assert.equal(result.pending,1);
  assert.equal(result.failures[0].error,'Vault busy');
  const sol={paidLamports:1_500_000_000n,paidCoins:1,pending:0,failures:[]};
  assert.equal(combinedClaimMessage(sol,{...result,paidText:['3 USDC'],paidCoins:1},lamportsToSol,'creator fees'),
    '1.5 SOL + 3 USDC paid from 2 coins. 1 payout is still being verified; check again shortly. 1 could not be paid now: Vault busy');
  assert.equal(combinedClaimMessage(null,{paidText:[],paidCoins:0,pending:0,failures:[]},lamportsToSol,'X rewards'),'No unclaimed X rewards right now.');
});
