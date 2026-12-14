import assert from 'node:assert/strict';
import test from 'node:test';
import {Keypair,SystemProgram,TransactionMessage,VersionedTransaction} from '@solana/web3.js';
import {NATIVE_MINT,TOKEN_PROGRAM_ID} from '@solana/spl-token';
import {PUMP_PROGRAM_ID} from '@pump-fun/pump-sdk';
import {startApiFinancialWorkerServices} from '../server/api-financial-workers.mjs';
import {createAutomaticRewardChain} from '../server/automatic-reward-chain.mjs';
import {startCommunityClaimIndex,startShareVisitCleanup,startV3HolderRewardWorker} from '../server/background-maintenance.mjs';
import {createCommunityDeliveryRuntime} from '../server/community-delivery-runtime.mjs';
import {createDailyBonusRuntime} from '../server/daily-bonus-runtime.mjs';
import {loadFinalizedPairedBonusConversion} from '../server/daily-bonus-paired-conversion.mjs';
import {createDeveloperAutoRelease} from '../server/developer-auto-release.mjs';
import {executeDeveloperRelease} from '../server/developer-release-journal.mjs';
import {startFinancialFlowMonitor} from '../server/financial-flow-monitor.mjs';
import {createHolderRewardQuoteReader} from '../server/holder-reward-quote.mjs';
import {readProgramDataEvidence} from '../server/program-data-evidence.mjs';
import {createWorkerLifecycle} from '../server/worker-lifecycle.mjs';
import {startTradeFinancialWakeWorker} from '../server/trade-financial-wakeup.mjs';
import {startXFundingReconciler} from '../server/x-funding-reconciler.mjs';
import {startV3PairedTokenWorker} from '../server/v3-paired-token-worker.mjs';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {abandonUnsignedAutomaticRewardStoreArchive,commitAutomaticRewardStoreTransaction,createAutomaticRewardFileRepository,
  drainAutomaticRewardTransactions,installAutomaticRewardStoreBoundary,reserveAutomaticRewardStoreArchive} from '../server/automatic-reward-file-repository.mjs';

const logger={log(){},error(){},warn(){}};
const authority=Keypair.generate(), mint=Keypair.generate().publicKey.toBase58();
const env={FUNDED_V3_FEE_ROUTER_PROGRAM_ID:mint,FUNDED_V3_PROGRAM_DATA_SHA256:'a'.repeat(64),
  FUNDED_DAILY_BONUS_ENABLED:'true',FUNDED_COMMUNITY_AUTO_DELIVERY_ENABLED:'true',
  FUNDED_DEVELOPER_AUTO_RELEASE_ENABLED:'true',FUNDED_V3_CREATOR_REWARD_FUNDING_ENABLED:'true',
  FUNDED_V3_HOLDER_WORKER_ENABLED:'true',FUNDED_V3_PAIRED_TOKEN_WORKER_ENABLED:'true'};
const base={env,logger,solanaCluster:'devnet',solanaRpcUrl:'http://127.0.0.1:1',
  fundedTokenMint:mint,v3AuthorityKeypair:()=>authority,createConnection:()=>({})};
const turn = () => new Promise(resolve => setImmediate(resolve));

function fakeTimers(){
  const timers=[];
  function schedule(callback,delay,repeat) {
    const timer={delay,active:true,unref(){},callback(){
      if(!repeat)timer.active=false;
      return callback();
    }};
    timers.push(timer);
    return timer;
  }
  const cancel=timer=>{timer.active=false;};
  return {timers,scheduleTimeout:(callback,delay)=>schedule(callback,delay,false),
    scheduleInterval:(callback,delay)=>schedule(callback,delay,true),cancelTimeout:cancel,cancelInterval:cancel};
}

for(const [name, makeWorker, timersBeforeStop, startWork] of [
  ['community index', (timers, work)=>startCommunityClaimIndex({...base,...timers,
    indexClaims:async()=>({drops:[],payments:[]}),closeExpired:work}), 2, (_worker, timers)=>timers[0].callback()],
  ['share cleanup', async(timers,work)=>{
    let reads=0;
    const state={shareVisits:{old:{day:'2000-01-01'}}};
    return startShareVisitCleanup({...timers,logger,store:{
      read:()=>++reads===1?{}:state,
      update:async prune=>{assert.equal(prune(state),1);await work();},
    }});
  }, 1, (_worker,timers)=>timers[0].callback()],
  ['holder heartbeat', (timers,work)=>startV3HolderRewardWorker({...base,...timers,
    automaticRewardStore:{transaction:work}}), 3, (_worker,timers)=>timers[2].callback()],
  ['Daily bonus', (timers,work)=>{
    const worker=createDailyBonusRuntime({...base,...timers,serviceFactory:()=>({}),
      store:{read:async()=>({})},rewardStore:{read:async()=>({}),transaction:work}});
    assert.equal(worker.start(),true);
    return worker;
  }, 1, (_worker,timers)=>timers[0].callback()],
  ['community delivery prepare and deliver', (timers,work)=>{
    const worker=createCommunityDeliveryRuntime({...base,...timers,connection:{},
      store:{read:async()=>({})},automaticRewardStore:{read:async()=>({}),transaction:work}});
    worker.start();
    return worker;
  }, 2, (_worker,timers)=>Promise.all(timers.map(timer=>timer.callback()))],
  ['developer release', (timers,work)=>{
    const worker=createDeveloperAutoRelease({...base,...timers,connection:{getGenesisHash:async()=>'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'},
      store:{read:async()=>({}),update:work}});
    worker.start();
    return worker;
  }, 1, (_worker,timers)=>timers[0].callback()],
  ['X funding', (timers,work)=>startXFundingReconciler({...base,...timers,store:{read:work}}),
    1, worker=>worker.tick()],
  ['paired token', (timers,work)=>startV3PairedTokenWorker({...base,...timers,store:{read:work},
    automaticRewardStore:{read:async()=>({})}}), 2, (_worker,timers)=>timers[0].callback()],
  ['trade wake', (timers,work)=>startTradeFinancialWakeWorker({...timers,logger,store:{read:async()=>({})},run:work}),
    1, ()=>{}],
  ['financial flow', (timers,work)=>startFinancialFlowMonitor({...timers,logger,
    store:{read:async()=>({})},automaticRewardStore:{read:async()=>({}),transaction:work}}),1, ()=>{}],
]){
  test(name+' cancels timers and drains accepted work through its final await',async()=>{
    const clock=fakeTimers();
    const pending=[];
    const worker=await makeWorker(clock,()=>new Promise(resolve=>pending.push(resolve)));
    assert.equal(typeof worker?.stop,'function');
    assert.equal(clock.timers.length,timersBeforeStop);
    const running=startWork(worker,clock.timers);
    await turn();
    assert.equal(pending.length,name==='community delivery prepare and deliver'?2:1);
    worker.stop();
    worker.stop();
    let drained=false;
    const drain=worker.drain().then(()=>{drained=true;});
    await turn();
    assert.equal(drained,false);
    const originalCount=pending.length;
    if(worker.tick)assert.equal(await worker.tick(),false);
    worker.start?.();
    for(const timer of clock.timers) {
      assert.equal(timer.active,false);
      await timer.callback();
    }
    assert.equal(pending.length,originalCount);
    pending.shift()({});
    if(pending.length){
      await turn();
      assert.equal(drained,false);
      pending.shift()({});
    }
    await running;
    await drain;
    assert.equal(clock.timers.length,timersBeforeStop);
  });
}

test('API-only role JSON excludes retained controllers and cannot start financial schedulers',async()=>{
  const lines=[];
  let stopped=false;
  const result=startApiFinancialWorkerServices({...base,env:{FUNDED_API_ONLY:'true',FUNDED_OUTFLOW_ALERTS_ENABLED:'false'},
    logger:{...logger,log:line=>lines.push(JSON.parse(line))},
    appTradeReferrals:{secret:'sentinel',start(){},stop(){stopped=true;},async drain(){}},
    dailyBonusRuntime:{start:()=>assert.fail('API-only instance must not start Daily bonus'),stop(){},async drain(){}}});
  assert.deepEqual(lines,[{event:'api-financial-worker-role',mode:'api-only',started:[]}]);
  assert.equal(JSON.stringify(result),'{"mode":"api-only","started":[]}');
  result.stop();
  assert.equal(stopped,true);
  await result.drain();
});

test('bootstrap refuses an active participant that cannot be drained',()=>{
  assert.throws(()=>startApiFinancialWorkerServices({...base,
    env:{FUNDED_API_ONLY:'true',FUNDED_OUTFLOW_ALERTS_ENABLED:'false'},
    appTradeReferrals:{start:()=>assert.fail('An unowned worker must not be started'),stop(){}},
  }),{message:'Financial worker lifecycle is unavailable.'});
});

test('Mainnet role remains read-only without loading a scheduled worker authority',async()=>{
  const result=startApiFinancialWorkerServices({...base,solanaCluster:'mainnet-beta',
    env:{...env,FUNDED_OUTFLOW_ALERTS_ENABLED:'false'},
    v3AuthorityKeypair:()=>assert.fail('Mainnet must not load the Devnet worker authority'),
    dailyBonusRuntime:{start:()=>assert.fail('Mainnet must not start Daily bonus'),stop(){},async drain(){}},
  });
  assert.equal(JSON.stringify(result),'{"mode":"mainnet-read-only","started":[]}');
  result.stop();
  await result.drain();
});

test('community index drain joins a pending network read after program evidence fails',async()=>{
  const clock=fakeTimers();
  const genesis=Promise.withResolvers();
  let calls=0;
  const worker=startCommunityClaimIndex({...base,...clock,automaticRewardStore:{read:async()=>({})},
    createConnection:()=>({
      getGenesisHash:()=>++calls===1?'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG':genesis.promise,
      getAccountInfo:async()=>{throw new Error('Program evidence unavailable');},
    }),
  });
  await clock.timers[0].callback();
  assert.equal(calls,2);
  worker.stop();
  let drained=false;
  const drain=worker.drain().then(()=>{drained=true;});
  await turn();
  try{assert.equal(drained,false);}
  finally{genesis.resolve('EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG');}
  await drain;
});

test('developer journal drain joins a pending balance read after fee verification fails',async()=>{
  const balance=Promise.withResolvers();
  const worker=createWorkerLifecycle({name:'developer-journal-test'});
  const state={};
  const transaction=new VersionedTransaction(new TransactionMessage({payerKey:authority.publicKey,recentBlockhash:mint,
    instructions:[SystemProgram.transfer({fromPubkey:authority.publicKey,toPubkey:Keypair.generate().publicKey,lamports:1})],
  }).compileToV0Message());
  const keeper={publicKey:authority.publicKey,remoteSign:()=>assert.fail('The failed quote cannot sign')};
  const reason=await worker.run(async()=>{
    try{
      await executeDeveloperRelease({authority:keeper,
        store:{update:async update=>update(state)},prepare:async()=>({transaction,lastValidBlockHeight:100,rentLamports:0}),
        intent:{cluster:'devnet',programId:mint,mint,payer:authority.publicKey.toBase58(),approvedHash:'a'.repeat(64)},
        connection:{getGenesisHash:async()=>'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',getBalanceAndContext:()=>balance.promise,
          isBlockhashValid:async()=>({value:true}),getFeeForMessage:async()=>{throw new Error('Fee unavailable');}},
      });
    }catch(error){return error.message;}
  });
  assert.equal(reason,'Fee unavailable');
  worker.stop();
  let drained=false;
  const drain=worker.drain().then(()=>{drained=true;});
  await turn();
  try{assert.equal(drained,false);}
  finally{balance.resolve({context:{slot:1000},value:9_000_000_000});}
  await drain;
});

test('bootstrap stops already scheduled workers if a later worker fails startup',()=>{
  const clock=fakeTimers();
  const stopped=[];
  assert.throws(()=>startApiFinancialWorkerServices({...base,...clock,
    env:{...env,FUNDED_OUTFLOW_ALERTS_ENABLED:'false'},
    automaticRewardStore:{async transaction(){}},
    appTradeReferrals:{start(){},stop(){stopped.push('referrals');},async drain(){}},
    dailyBonusRuntime:{start(){throw new Error('Daily startup failed');},stop(){stopped.push('daily');},async drain(){}},
  }),/Daily startup failed/);
  assert.deepEqual(stopped.sort(),['daily','referrals']);
  assert.equal(clock.timers.length,5);
  assert.ok(clock.timers.every(timer=>!timer.active));
});

test('bootstrap propagates outflow startup errors and stops retained participants',()=>{
  let stopped=false;
  const context={...base,env:{FUNDED_API_ONLY:'true',
    get FUNDED_OUTFLOW_ALERTS_ENABLED(){throw new Error('Outflow startup failed');}},
    appTradeReferrals:{start(){},stop(){stopped=true;},async drain(){}},
  };
  assert.throws(()=>startApiFinancialWorkerServices(context),/Outflow startup failed/);
  assert.equal(stopped,true);
});

for(const [name,read] of [
  ['holder quote',pending=>createHolderRewardQuoteReader({connection:{
    getParsedAccountInfo:async()=>{throw new Error('Mint read failed');},getAccountInfo:async()=>null,
  },readSolUsd:()=>pending})(mint)],
  ['holder chain readiness',pending=>createAutomaticRewardChain({programId:mint,authority,cluster:'devnet',
    expectedProgramDataSha256:'a'.repeat(64),connection:{getGenesisHash:async()=>'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
      getAccountInfo:address=>String(address)===mint?Promise.reject(new Error('Program read failed')):pending,
    },
  }).readiness()],
]){
  test(name+' drain joins a sibling after a handled RPC failure',async()=>{
    const sibling=Promise.withResolvers();
    const worker=createWorkerLifecycle({name});
    assert.match(await worker.run(()=>read(sibling.promise).catch(error=>error.message)),/read failed/);
    worker.stop();
    let drained=false;
    const drain=worker.drain().then(()=>{drained=true;});
    await turn();
    try{assert.equal(drained,false);}
    finally{sibling.resolve(null);}
    await drain;
  });
}

test('holder heartbeat can retire after a known-unsent FILE capacity refusal',{timeout:5000},async t=>{
  const directory=await mkdtemp(join(tmpdir(),'heartbeat-capacity-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const automaticRewardStore=createAutomaticRewardFileRepository(join(directory,'ledger.json'));
  const blocked=Promise.withResolvers();
  const queued=Array.from({length:64},()=>automaticRewardStore.transaction(()=>blocked.promise));
  const clock=fakeTimers();
  const worker=startV3HolderRewardWorker({...base,...clock,automaticRewardStore});
  try{
    await clock.timers[2].callback();
    worker.stop();
    await worker.drain();
  }finally{
    blocked.resolve();
    await Promise.all(queued);
  }
  assert.equal((await automaticRewardStore.read()).serviceStatus,undefined);
});

test('a guarded heartbeat capacity refusal still latches when its outer permit remains unresolved',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'heartbeat-guarded-capacity-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const automaticRewardStore=createAutomaticRewardFileRepository(join(directory,'ledger.json'));
  let outstandingPermit=false;
  const capability=installAutomaticRewardStoreBoundary(automaticRewardStore,async mutator=>{
    outstandingPermit=true;
    await commitAutomaticRewardStoreTransaction(automaticRewardStore,capability,mutator);
    outstandingPermit=false;
  });
  const slots=Array.from({length:64},()=>reserveAutomaticRewardStoreArchive(automaticRewardStore,capability));
  const clock=fakeTimers();
  const worker=startV3HolderRewardWorker({...base,...clock,automaticRewardStore});
  try{
    await assert.rejects(clock.timers[2].callback(),/write queue is busy/);
    assert.equal(outstandingPermit,true);
    worker.stop();
    await assert.rejects(worker.drain(),{code:'PROCESS_DRAIN_UNCONFIRMED'});
  }finally{
    for(const slot of slots)abandonUnsignedAutomaticRewardStoreArchive(automaticRewardStore,capability,slot);
  }
});

test('a genuine holder heartbeat FILE publication failure still latches durability and worker retirement',{timeout:5000},async t=>{
  const directory=await mkdtemp(join(tmpdir(),'heartbeat-publication-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const path=join(directory,'ledger.json');
  const store=createAutomaticRewardFileRepository(path);
  const clock=fakeTimers();
  const worker=startV3HolderRewardWorker({...base,...clock,
    automaticRewardStore:{transaction:mutate=>store.transaction(async state=>{
      mutate(state);
      await mkdir(path); // Replace the destination with a directory before the real atomic rename.
    })}});
  await assert.rejects(clock.timers[2].callback());
  worker.stop();
  await assert.rejects(worker.drain(),{code:'PROCESS_DRAIN_UNCONFIRMED'});
  await assert.rejects(drainAutomaticRewardTransactions(),{code:'REWARD_DURABILITY_UNCONFIRMED'});
});

test('program evidence drain joins the optional provider after its response deadline',async()=>{
  const account=Promise.withResolvers();
  const worker=createWorkerLifecycle({name:'program-evidence-test'});
  const getGenesisHash=async()=>'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
  const result=await worker.run(()=>readProgramDataEvidence({getGenesisHash},authority.publicKey,{
    rpcUrl:'https://fixture.invalid',timeoutMs:5,fallbackTimeoutMs:0,
    connectionFactory:()=>({getGenesisHash,getAccountInfo:()=>account.promise}),
  }).catch(error=>error.code));
  assert.equal(result,'PROGRAM_EVIDENCE_TIMEOUT');
  worker.stop();
  let drained=false;
  const drain=worker.drain().then(()=>{drained=true;});
  await turn();
  try{assert.equal(drained,false);}
  finally{account.resolve(null);}
  await drain;
});

for(const [name,read] of [
  ['paired Daily conversion',pending=>loadFinalizedPairedBonusConversion({programId:mint,mint,
    quoteMint:'4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',conversionId:Buffer.alloc(32),maxSpentQuoteRaw:'10',
    connection:{getAccountInfo:async()=>{throw new Error('Conversion read failed');},getSignaturesForAddress:()=>pending},
  })],
  ['migrated holder eligibility',pending=>createHolderRewardQuoteReader({connection:{
    getParsedAccountInfo:async()=>({value:{owner:TOKEN_PROGRAM_ID,data:{parsed:{info:{decimals:6}}}}}),
    getAccountInfo:async()=>({owner:PUMP_PROGRAM_ID}),
    getMultipleAccountsInfo:async()=>{throw new Error('Pool read failed');},
    getSlot:()=>pending,
  },decodeCurve:()=>({quoteMint:NATIVE_MINT,complete:true}),readSolUsd:async()=>null})(mint)],
]){
  test(name+' drain joins pending proof inputs after a handled failure',async()=>{
    const sibling=Promise.withResolvers();
    const worker=createWorkerLifecycle({name});
    assert.match(await worker.run(()=>read(sibling.promise).catch(error=>error.message)),/read failed/);
    worker.stop();
    let drained=false;
    const drain=worker.drain().then(()=>{drained=true;});
    await turn();
    try{assert.equal(drained,false);}
    finally{sibling.resolve(null);}
    await drain;
  });
}
