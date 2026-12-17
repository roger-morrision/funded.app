import test from 'node:test';
import assert from 'node:assert/strict';
import {createClaimProgress} from '../src/features/rewards/claim-progress.js';

// Minimal DOM: enough for the progress component's element building.
function node(tag){
 const n={tag,className:'',textContent:'',children:[],dataset:{},hidden:true,attrs:{},
  append(...items){for(const item of items)n.children.push(item);},replaceChildren(){n.children=[];},setAttribute(k,v){n.attrs[k]=v;}};
 return n;
}
const text=n=>[n.textContent,...n.children.map(text)].join('');
function harness(){
 const doc={createElement:node},root=node('div');root.ownerDocument=doc;let clock=1000;
 const progress=createClaimProgress(root,{explorerHref:s=>`https://explorer.solana.com/tx/${s}`,now:()=>clock,schedule:()=>1,cancel:()=>{}});
 return{root,progress,advance(ms){clock+=ms;}};
}

test('a confirmed payout shows paid at once, and the final verification replaces it',()=>{
 const h=harness();h.progress.start();h.progress.step('server');h.advance(4000);
 h.progress.paid({amountLamports:'255016',signature:'sig1'});
 assert.match(text(h.root),/Paid 0\.000255 SOL in 4s\. Confirmed on Solana/);
 assert.match(text(h.root),/View payout transaction/);
 assert.equal(h.root.dataset.running,'false');
 h.progress.paid({amountLamports:'1',signature:'sig2'});
 assert.equal(text(h.root).match(/Paid /g).length,1,'a second paid call changes nothing');
 h.advance(20000);h.progress.success({amountLamports:'255016',signature:'sig1'});
 assert.match(text(h.root),/Claimed 0\.000255 SOL in 24s\. Finalized on Solana and verified\./);
 assert.doesNotMatch(text(h.root),/Paid /);
});

test('without a root every progress call is a no-op, paid included',()=>{
 const progress=createClaimProgress(null);
 assert.doesNotThrow(()=>{progress.start();progress.paid({amountLamports:'1'});progress.success({});});
});
