import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {SOLANA_GENESIS} from '../solana-network.js';
import {quoteSelectedMainnetBudget,writeBudgetQuote} from '../scripts/mainnet-contract-budget.mjs';
import {quoteMainnetContractBudget} from '../scripts/quote-mainnet-contract-budget.mjs';
const binary=Buffer.from('7f454c46010203','hex');
const candidate={schemaVersion:1,deployEligible:false,sourceRevision:'a'.repeat(40),contractTree:'b'.repeat(40),
  programId:'ExUNAWehW776wp6Aw8noYkuGDMvgdHYKdk7jGm6PXghZ',
  binary:{bytes:binary.length,sha256:createHash('sha256').update(binary).digest('hex')}};
const authority='5ThgFz4yFPX6fQ8mdaPjtKXeYYA6RwEMjkC2vaPMA6oi';
const plan={cluster:'mainnet-beta',genesisHash:SOLANA_GENESIS['mainnet-beta'],mainnetActivationAuthorized:false,
  upgradeable:true,mainnetProgramId:candidate.programId,upgradeAuthority:authority,
  selectedPublicIdentities:{program:candidate.programId,adminUpgrade:authority,
    deploymentPayer:'E9tQpKSi29HczaYdJKbiPLf2uhYEbNhq19muExsRdmgL'},minimumOperatingReserveLamports:'3000000000'};
function input(extra={}){
  return {candidate,plan,binary,maximumFundingLamports:'15000000000',
    connection:{getGenesisHash:async()=>SOLANA_GENESIS['mainnet-beta'],
      getBalanceAndContext:async()=>({context:{slot:123},value:15_000_000_000}),
      getMinimumBalanceForRentExemption:async bytes=>bytes===36?1_000_000:bytes===45+binary.length?5_800_000_000:5_799_000_000},
    now:()=>new Date('2026-12-13T00:00:00Z'),...extra};
}
const budgets={feeAllowanceLamports:'25000000',retryAllowanceLamports:'250000000',
  initializationBudgetLamports:'50000000',lookupTableBudgetLamports:'10000000',
  liquidityBudgetLamports:'0',canaryBudgetLamports:'50000000'};

test('selected-candidate budget leaves unknown setup, fees and canary costs incomplete',async()=>{
  const report=await quoteSelectedMainnetBudget(input());
  assert.equal(report.status,'incomplete');
  assert.equal(report.candidate.binary.sha256,candidate.binary.sha256);
  assert.equal(report.funding.knownFundingIncludingReserveLamports,'8801000000');
  assert.equal(report.funding.completeFundingLamports,null);
  assert.equal(report.funding.payerCoversCompleteFunding,null);
  assert.equal(report.funding.completeFundingWithinCeiling,null);
  assert.deepEqual(report.funding.missingEstimates,Object.keys(budgets));
  assert.equal(report.ready,false);assert.equal(report.mainnetActivationAuthorized,false);
  assert.equal(report.finalTransactionFeesVerified,false);
  assert.equal(report.transactionsSigned,0);assert.equal(report.transactionsSubmitted,0);
});

test('funding quote includes reserve and buffer reuse without doubling permanent rent',async()=>{
  const report=await quoteSelectedMainnetBudget(input({budgets}));
  assert.equal(report.status,'estimated-within-ceiling');
  assert.equal(report.funding.completeFundingLamports,'9186000000');
  assert.equal(report.funding.payerCoversCompleteFunding,true);
  assert.equal(report.funding.remainingUnderCeilingLamports,'5814000000');
  assert.equal(report.rent.samePayerDeploymentPeakBeforeFeesLamports,'5801000000');
  assert.equal(report.ready,false);
});

test('cap and payer checks include the protected operating reserve',async()=>{
  const report=await quoteSelectedMainnetBudget(input({budgets:{...budgets,canaryBudgetLamports:'6000000000'}}));
  assert.equal(report.status,'over-funding-ceiling');
  assert.equal(report.funding.completeFundingWithinCeiling,false);
  assert.equal(report.funding.payerCoversCompleteFunding,false);
});

test('bad candidate and invalid or excessive funding ceiling refuse before RPC',async()=>{
  let reads=0;const connection={getGenesisHash:async()=>{reads++;throw Error('must not read');}};
  await assert.rejects(quoteSelectedMainnetBudget(input({connection,binary:Buffer.from('bad')})),/candidate ELF/);
  for(const maximumFundingLamports of ['15000000001','0','-1','1.5',15000000000])
    await assert.rejects(quoteSelectedMainnetBudget(input({connection,maximumFundingLamports})),/funding ceiling/);
  await assert.rejects(quoteSelectedMainnetBudget(input({connection,budgets:{...budgets,feeAllowanceLamports:'-1'}})),/feeAllowanceLamports/);
  assert.equal(reads,0);
});

test('wrong-genesis and unavailable RPC never produce a funding approval',async()=>{
  const report=await quoteSelectedMainnetBudget(input({connection:{getGenesisHash:async()=>SOLANA_GENESIS.devnet}}));
  assert.equal(report.status,'unavailable');assert.equal(report.funding,null);assert.equal(report.ready,false);
});

test('fresh quote writer refuses to overwrite retained historical evidence',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'funded-budget-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const output=join(directory,'quote.json');
  await writeBudgetQuote(output,{marker:'original'});
  await assert.rejects(writeBudgetQuote(output,{marker:'replacement'}),{code:'EEXIST'});
  assert.deepEqual(JSON.parse(await readFile(output,'utf8')),{marker:'original'});
});

test('quote CLI requires explicit inputs and rejects duplicate or unknown flags before reading files',async()=>{
  for(const args of [[],['--output','retained.json'],['--unknown','value'],['--elf','a','--elf','b']])
    await assert.rejects(quoteMainnetContractBudget(args),/required|Use/);
});

test('funding quote retains the selected reserve budgets and payer through asynchronous reads',async()=>{
  const selected=input({candidate:structuredClone(candidate),plan:structuredClone(plan),binary:Buffer.from(binary),budgets:{...budgets}});
  const pending=quoteSelectedMainnetBudget(selected);
  selected.plan.minimumOperatingReserveLamports='0';
  selected.plan.selectedPublicIdentities.deploymentPayer='11111111111111111111111111111111';
  selected.candidate.binary.bytes=1000;
  for(const field of Object.keys(selected.budgets))selected.budgets[field]='0';
  const report=await pending;
  assert.equal(report.funding.protectedOperatingReserveLamports,'3000000000');
  assert.equal(report.funding.completeFundingLamports,'9186000000');
  assert.deepEqual(report.funding.budgets,budgets);
  assert.equal(report.observation.payer,'E9tQpKSi29HczaYdJKbiPLf2uhYEbNhq19muExsRdmgL');
  assert.equal(report.ready,false);assert.equal(report.mainnetActivationAuthorized,false);
});

test('funding quote refuses reserves below the protected three SOL before RPC reads',async()=>{
  let reads=0;const connection={getGenesisHash:async()=>{reads++;throw Error('must not read');}};
  for(const reserve of ['0','2999999999'])await assert.rejects(quoteSelectedMainnetBudget(input({
    plan:{...plan,minimumOperatingReserveLamports:reserve},connection,
  })),/reserve.*at least 3 SOL/);
  assert.equal(reads,0);
  const report=await quoteSelectedMainnetBudget(input({budgets,plan:{...plan,minimumOperatingReserveLamports:'4000000000'}}));
  assert.equal(report.funding.completeFundingLamports,'10186000000');
});
