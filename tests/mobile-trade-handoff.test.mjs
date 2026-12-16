import test from 'node:test';
import assert from 'node:assert/strict';
import bs58 from 'bs58';
import nacl from 'tweetnacl';
import BN from 'bn.js';
import {ComputeBudgetProgram,Keypair,PublicKey,SystemProgram,Transaction} from '@solana/web3.js';
import {NATIVE_MINT} from '@solana/spl-token';
import {submitTrade} from '../pump-trading.js';
import {createMobileWalletController} from '../src/features/wallet/mobile-controller.js';
import {createMobileWalletRelay} from '../server/mobile-wallet-relay.mjs';
import {mainnetMutationBlocked} from '../server/network-write-policy.mjs';

test('Mainnet nonprogram mobile trade status accepts the existing signed-original relay notification',()=>{
  const path='/api/mobile-wallet/trade-status/'+'a'.repeat(48);
  assert.equal(mainnetMutationBlocked('mainnet-beta','POST',path,{FUNDED_MAINNET_NON_PROGRAM_WRITES:'true'}),false);
  assert.equal(mainnetMutationBlocked('mainnet-beta','POST',path,{}),true);
  assert.equal(mainnetMutationBlocked('mainnet-beta','POST',path+'x',{FUNDED_MAINNET_NON_PROGRAM_WRITES:'true'}),true);
  assert.equal(mainnetMutationBlocked('mainnet-beta','POST','/api/launches',{FUNDED_MAINNET_NON_PROGRAM_WRITES:'true'}),true);
});

// Engineering-only chain responses. The real controller, relay, exact-message
// verifier and submitter exchange real Ed25519 signatures without spending funds.
async function fixture(t,{tamper=false,uncertain=false}={}){
  const origin='https://funded.vip',wallet=Keypair.generate(),mint=Keypair.generate().publicKey;
  const recipient=Keypair.generate().publicKey,feeRecipient=Keypair.generate().publicKey;
  const blockhash=String(Keypair.generate().publicKey),fresh=String(Keypair.generate().publicKey);
  const relay=createMobileWalletRelay({appOrigin:origin,getLatestBlockhash:async()=>({blockhash:fresh,lastValidBlockHeight:999})});
  let provider,registered,approved=0;const sent=[],prepared=[],fields=new Map();
  const field=id=>{if(!fields.has(id))fields.set(id,{});return fields.get(id);};
  const dialog={open:false,querySelector:()=>field('heading'),querySelectorAll:()=>[],showModal(){this.open=true;}};
  async function call(path,body,method='POST',headers={}){
    let status,data;
    await relay.handle({method,headers:{origin,...headers}},{writeHead(value){status=value;},end(value){data=JSON.parse(String(value));}},new URL(path,origin),async()=>body);
    assert.ok(status>=200&&status<300,JSON.stringify(data));return data;
  }
  t.mock.method(globalThis,'fetch',async(path,options)=>{
    assert.equal(path,`/api/mobile-wallet/trade-status/${registered.id}`);
    const data=await call(path,JSON.parse(options.body),'POST',options.headers);
    return{ok:true,json:async()=>data};
  });
  const session={publicKey:String(wallet.publicKey),session:bs58.encode(nacl.sign(Buffer.from(JSON.stringify({app_url:origin,chain:'solana',cluster:'devnet'})),wallet.secretKey)),
    secretKey:bs58.encode(new Uint8Array(32).fill(1)),phantomPublicKey:bs58.encode(new Uint8Array(32).fill(2))};
  const controller=createMobileWalletController({
    apiRequest:async(path,options={})=>{
      if(path==='/api/mobile-wallet/relay'){registered=options.body;return{available:true,data:await call(path,options.body)};}
      const request=await call(`/api/mobile-wallet/trade-request/${registered.id}`,null,'GET');
      assert.equal(request.summary.mint,String(mint));assert.equal(request.summary.maximumTotalSol,'0.102000000');
      assert.equal(request.summary.tokenSymbol,'TEST');assert.equal(request.summary.minimumTokenAmount,'0.990000');
      const refreshed=await call(`/api/mobile-wallet/trade-refresh/${registered.id}`,{});
      const transaction=Transaction.from(Buffer.from(refreshed.transaction,'base64'));
      if(tamper)transaction.instructions[0]=SystemProgram.transfer({fromPubkey:wallet.publicKey,toPubkey:feeRecipient,lamports:100000000});
      transaction.instructions.unshift(ComputeBudgetProgram.setComputeUnitLimit({units:200000}),ComputeBudgetProgram.setComputeUnitPrice({microLamports:1000}));
      transaction.partialSign(wallet);approved++;
      await call(`/api/mobile-wallet/trade/${registered.id}`,{transaction:transaction.serialize().toString('base64')});
      return{available:true,data:await call(path,null,'GET',options.headers)};
    },getSolana:async()=>({PublicKey}),getWallet:()=>null,activateWallet:value=>{provider=value;},
    allowWalletReconnect(){},wasWalletManuallyDisconnected:()=>false,closeDialog:()=>{dialog.open=false;},showToast(){},
    window:{location:{origin,protocol:'https:'}},document:{querySelector:id=>id==='#mobile-wallet-dialog'?dialog:field(id)},
    sessionStorage:{getItem:()=>JSON.stringify(session),setItem(){},removeItem(){}}
  });
  assert.equal(await controller.restore(),true);
  const trade={side:'buy',mint,user:wallet.publicKey,inputAmount:0.1,slippagePercent:1,tokenDecimals:6,outputAmount:new BN(1000000),
    quoteAmount:100000000n,quoteMint:String(NATIVE_MINT),quoteSymbol:'SOL',feeLamports:1000000,feePolicy:{},
    instructions:[SystemProgram.transfer({fromPubkey:wallet.publicKey,toPubkey:recipient,lamports:100000000}),SystemProgram.transfer({fromPubkey:wallet.publicKey,toPubkey:feeRecipient,lamports:1000000})]};
  const connection={getLatestBlockhash:async()=>({blockhash,lastValidBlockHeight:100}),getBlockHeight:async()=>500,
    sendRawTransaction:async wire=>{const tx=Transaction.from(wire);assert.equal(tx.verifySignatures(),true);assert.equal(tx.recentBlockhash,fresh);
      const signature=bs58.encode(tx.signature);assert.equal(prepared.at(-1).signature,signature);sent.push(wire);
      if(uncertain)throw Error('RPC response lost after accepted send');return signature;},
    getSignatureStatuses:async()=>({value:[{confirmationStatus:'finalized',err:null,slot:9}]})};
  return{sent,prepared,approved:()=>approved,run:()=>submitTrade({connection,provider,side:'buy',mint,user:wallet.publicKey,amount:0.1,
    preparedTrade:trade,tokenSymbol:'TEST',onPrepared:row=>prepared.push(row)})};
}

test('native mobile trade verifies a refreshed Phantom original and records it before one send',async t=>{
  const f=await fixture(t),result=await f.run();
  assert.equal(f.approved(),1);assert.equal(f.sent.length,1);assert.equal(result.signature,f.prepared[0].signature);
  assert.equal(result.lastValidBlockHeight,999);
});
test('mobile trade refuses changed transfer instructions before transport',async t=>{
  const f=await fixture(t,{tamper:true});await assert.rejects(f.run(),/instruction|changed|match|original/i);
  assert.equal(f.approved(),1);assert.equal(f.sent.length,0);assert.equal(f.prepared.length,0);
});
test('mobile accepted-send uncertainty retains the exact signature and refreshed expiry',async t=>{
  const f=await fixture(t,{uncertain:true});
  await assert.rejects(f.run(),error=>error.signature===f.prepared[0]?.signature&&error.lastValidBlockHeight===999&&/response lost/.test(error.message));
  assert.equal(f.approved(),1);assert.equal(f.sent.length,1);assert.equal(f.prepared.length,1);
});
