import test from 'node:test';
import assert from 'node:assert/strict';
import {createTradeExecutionController} from '../src/app/controllers/trade-execution.js';
import {assessTradeCompletion} from '../trade-completion.js';
import {rememberTokenIdentity} from '../src/features/shared/token-identity.js';

let sequence=0;
const flush=()=>new Promise(resolve=>setTimeout(resolve,30));
function fixture(t){
  const mint='So11111111111111111111111111111111111111112',wallet='11111111111111111111111111111111';
  const signature=String(++sequence).padStart(88,'2');
  const pending={mint,walletAddress:wallet,signature,side:'buy',symbol:'TEST'};
  let prompts=0,indexed=false,current=true,visibleMint=mint;
  const share={hidden:true,dataset:{}},field={value:'Just bought TEST',focus(){},setSelectionRange(){},addEventListener(){}};
  const oldDocument=globalThis.document,oldWindow=globalThis.window;
  globalThis.document={body:{append(){}},getElementById:()=>null,
    querySelector:selector=>selector==='#trade-share'?share:null,
    createElement:()=>({setAttribute(){},querySelector:()=>field,addEventListener(){},showModal(){prompts++;}})};
  globalThis.window={dispatchEvent(){}};
  t.after(()=>{globalThis.document=oldDocument;globalThis.window=oldWindow;});
  rememberTokenIdentity(mint,{symbol:'TEST'});
  const receipt={transaction:{signatures:[signature],message:{accountKeys:[{pubkey:wallet,signer:true}]}},
    meta:{err:null,preTokenBalances:[],postTokenBalances:[{owner:wallet,mint,uiTokenAmount:{amount:'1'}}]}};
  const app={pendingTradeVerifications:new Map([[signature,pending]]),
    captureWalletSession:()=>({address:wallet}),isWalletSessionCurrent:()=>current,
    getCoinMintAddress:()=>visibleMint,tradeInputs:()=>({mint}),setTradeStatus(){},invalidateTradePreview(){},queueTradeQuote(){},
    assessTradeCompletion,apiRequest:async path=>path.startsWith('/api/tokens/')?{available:true,data:{cluster:'devnet',mint,
      source:'confirmed-pump-trade-events',recentTrades:indexed?[{signature,trader:wallet,side:'buy'}]:[]}}:{},
    setTradeReceiptStatus(){},updateTradeActionState(){},rememberRoundTripReceipt(){},productEvent(){},renderRoundTripAction(){},
    showToast(){},refreshWalletInfo(){},refreshPortfolioHoldings(){},loadCoinOnChain(){},clearTradeReceiptStatus(){},
  };
  const controller=createTradeExecutionController(app);
  return{pending,receipt,share,app,prompts:()=>prompts,index:()=>{indexed=true;},disconnect:()=>{current=false;},
    navigate:()=>{visibleMint='different';},run:async()=>{await controller.verifyPendingTrade({getParsedTransaction:async()=>receipt},signature);await flush();}};
}

test('finalized buy prompts once while indexing stays pending and eventual indexing does not reprompt',async t=>{
  const f=fixture(t);await f.run();
  assert.equal(f.pending.progress,'indexing');assert.equal(f.app.pendingTradeVerifications.has(f.pending.signature),true);
  assert.equal(f.prompts(),1,'verified purchase should offer its call without waiting for the history index');
  assert.equal(f.share.hidden,true,'existing share-button timing remains unchanged');
  await f.run();assert.equal(f.prompts(),1);
  await createTradeExecutionController(f.app).verifyPendingTrade({getParsedTransaction:async()=>f.receipt},f.pending.signature);
  await flush();assert.equal(f.prompts(),1,'recreating the controller does not repeat a receipt offer');
  f.index();await f.run();assert.equal(f.prompts(),1);
  assert.equal(f.app.pendingTradeVerifications.has(f.pending.signature),false);
});

for(const kind of ['failed','unfinalized','wrong-wallet','wrong-mint','no-increase','disconnected'])test(`${kind} buy never opens a purchase prompt`,async t=>{
  const f=fixture(t);
  if(kind==='failed')f.receipt.meta.err={InstructionError:[0,1]};
  if(kind==='unfinalized')delete f.receipt.meta;
  if(kind==='wrong-wallet')f.receipt.transaction.message.accountKeys[0].signer=false;
  if(kind==='wrong-mint')f.receipt.meta.postTokenBalances[0].mint='different';
  if(kind==='no-increase')f.receipt.meta.postTokenBalances[0].uiTokenAmount.amount='0';
  if(kind==='disconnected')f.disconnect();
  await f.run();assert.equal(f.prompts(),0);
});

test('navigation changes during verification suppress the delayed popup',async t=>{
  const f=fixture(t);f.app.apiRequest=async()=>{f.navigate();return{available:false};};
  await f.run();assert.equal(f.prompts(),0);
});

test('wallet changes while evidence is pending suppress the popup',async t=>{
  const f=fixture(t);f.app.apiRequest=async()=>{f.disconnect();return{available:false};};
  await f.run();assert.equal(f.prompts(),0);
});

test('a buy whose history is already indexed still offers exactly one call',async t=>{
  const f=fixture(t);f.index();await f.run();assert.equal(f.prompts(),1);
  assert.equal(f.app.pendingTradeVerifications.has(f.pending.signature),false);
});
