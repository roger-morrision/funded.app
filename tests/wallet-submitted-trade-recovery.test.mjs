import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import bs58 from 'bs58';
import {Keypair,SystemProgram} from '@solana/web3.js';
import {recordPreparedTradeRecovery,readTradeRecovery} from '../src/features/experience/trade-recovery-store.js';

// Exercise the public dispatcher with the browser's Mainnet build selection.
// The provider signs locally. No transaction is ever sent to an RPC endpoint.
const entry=new URL('../src/features/trade/lazy-trading.js',import.meta.url);
const source=(await readFile(entry,'utf8'))
  .replace('import.meta.env?.VITE_SOLANA_CLUSTER',JSON.stringify('mainnet-beta'))
  .replace(/import\('([^']+)'\)/g,(_,name)=>'import('+JSON.stringify(name.startsWith('.')?new URL(name,entry).href:import.meta.resolve(name))+')');
const {submitTrade}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));

function fixture(route){
  const owner=Keypair.generate(),user=owner.publicKey,other=Keypair.generate().publicKey;
  const mint=String(Keypair.generate().publicKey),blockhash=String(Keypair.generate().publicKey);
  const instructions=[SystemProgram.transfer({fromPubkey:user,toPubkey:other,lamports:1})];
  const lifetime={blockhash,lastValidBlockHeight:410},side='buy',amount=0.1;
  const preparedTrade={route,user,instructions,side,inputAmount:amount,
    jupiter:{instructions,lookupTables:[],builtAt:Date.now(),...lifetime}};
  let stored='[]';
  const storage={getItem:()=>stored,setItem:(_,value)=>{stored=value;}};
  const f={calls:0,current:true,read:()=>readTradeRecovery(storage),lifetime,owner:String(user),mint};
  const provider={publicKey:user,signTransaction(){assert.fail('No second signing request.');},
    async signAndSendTransaction(tx){
      f.calls++;
      if(route==='jupiter')tx.sign([owner]);else tx.sign(owner);
      const bytes=route==='jupiter'?tx.signatures[0]:tx.signature;
      f.signature=bs58.encode(bytes);
      f.current=false;provider.publicKey=other;
      return route==='jupiter'||f.byteReceipt?{signature:bytes}:f.signature;
    }};
  const connection={getLatestBlockhash:async()=>lifetime,getSignatureStatuses:()=>assert.fail('Switched wallet must not continue confirmation.')};
  f.run=overrides=>submitTrade({connection,provider,user,mint,side,amount,preparedTrade,
    assertWalletCurrent(){if(!f.current)throw Error('Wallet changed');},
    async onPrepared(receipt){
      await Promise.resolve();
      recordPreparedTradeRecovery({...receipt,walletAddress:String(user),mint,side,broadcastUncertain:true},provider,storage);
    },...overrides});
  return f;
}

for(const route of ['pump','jupiter']){
  test(route+' records a returned wallet-send signature under the original owner before rejecting a session switch',async()=>{
    const f=fixture(route);
    const error=await f.run().then(()=>null,e=>e);
    assert.equal(error?.message,'Wallet changed');assert.equal(f.calls,1);
    const rows=f.read();assert.equal(rows.length,1);
    assert.equal(rows[0].signature,f.signature);assert.equal(rows[0].walletAddress,f.owner);assert.equal(rows[0].mint,f.mint);
    assert.equal(rows[0].lastValidBlockHeight,410);assert.equal(rows[0].state,'pending');
    assert.equal(error.signature,f.signature);assert.equal(error.lastValidBlockHeight,410);
  });
  test(route+' preserves a known provider receipt on journal failure and refuses a stale wallet before submission',async()=>{
    const f=fixture(route);f.current=false;
    await assert.rejects(f.run(),/Wallet changed/);assert.equal(f.calls,0);assert.deepEqual(f.read(),[]);
    f.current=true;f.byteReceipt=true;
    const error=await f.run({onPrepared(){throw Object.defineProperty(Error('Storage unavailable'),'signature',{value:'stale'});}}).then(()=>null,e=>e);
    assert.equal(error?.message,'Storage unavailable');assert.equal(error.signature,f.signature);
    assert.equal(error.lastValidBlockHeight,410);assert.equal(f.calls,1);
  });
}
