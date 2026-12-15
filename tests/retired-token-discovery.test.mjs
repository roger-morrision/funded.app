import test from 'node:test';
import assert from 'node:assert/strict';
import {PublicKey, Connection} from '@solana/web3.js';
import {createDiscoveryRoutes} from '../server/routes/discovery.mjs';
import {createDirectoryRoutes} from '../server/routes/directory.mjs';
import {createDiscoveryRepository} from '../server/postgres/discovery.mjs';
import {eligibleSupportLaunches,creatorDirectoryRecords} from '../server/creator-directory.mjs';
import {buildCreatorSupport} from '../server/creator-support.mjs';
import {featuredTokens} from '../src/features/home/featured-data.js';
import {createFollowingController} from '../src/app/controllers/following.js';
import {createWatchlistSync} from '../watchlist-sync.js';
import {portfolioTokenCardMarkup} from '../src/features/portfolio/token-card-view.js';
import deletedMints from '../config/deleted-devnet-mints.json' with {type:'json'};

const key=byte=>new PublicKey(Buffer.alloc(32,byte)).toBase58();
const current=key(21), retired=key(22), standalone=key(23), paired=key(24), unscoped=key(25), removed=deletedMints[0], wallet=key(26), unverified=key(27), malformed=key(28);
const endpoint=path=>new URL(path,'http://localhost');
function fixture(cluster) {
  const listedAt=new Date(Date.now()-60_000).toISOString();
  const launch=(mint,scope='per-mint-v3')=>({mint,name:mint,symbol:'FIX',cluster,chain:'solana',onchainVerified:true,
    pumpFeeRoute:{scope},blockTime:Math.floor(Date.parse(listedAt)/1000)});
  const listing=(mint,index)=>({mint,name:mint,symbol:'FIX',cluster,onchainVerified:true,status:'listed',serviceFeeVersion:1,
    signature:String(index+2).repeat(88),wallet,amountTokens:index+1,listedAt});
  return {launches:{[current]:launch(current),[retired]:launch(retired,'per-mint-v2'),[unscoped]:launch(unscoped,null),[removed]:launch(removed),
      [unverified]:{...launch(unverified,'per-mint-v2'),onchainVerified:false},
      [`historical:${current}`]:{...launch(current,'per-mint-v2'),archivedAt:listedAt},
      [`unverified-current:${retired}`]:{...launch(retired),onchainVerified:false,archivedAt:listedAt}},
    listings:Object.fromEntries([current,retired,unscoped,removed,standalone,unverified].map((mint,index)=>[mint,listing(mint,index)])),
    launchReviews:Object.fromEntries([current,retired,unscoped,removed,standalone,unverified].map(mint=>[mint,{mint,creatorWallet:wallet,policy:{immutable:true}}])),
    alerts:{...Object.fromEntries([current,retired,unscoped,removed,standalone,unverified].map(mint=>[mint,{id:mint,mint,wallet,status:'active'}])),
      walletOnly:{id:'wallet-only',wallet,status:'active'},otherWallet:{id:'other-wallet',wallet:key(29),status:'active'}},
    pairLaunches:{[paired]:{mint:paired,cluster,name:'Pair'},[removed]:{mint:removed,cluster}},
    burnReceipts:Object.fromEntries([current,retired,unscoped,removed,standalone].map((projectMint,index)=>[projectMint,
      {projectMint,cluster,wallet,signature:String(index+2).repeat(88),status:'verified',onchainVerified:true,
        instruction:'BurnChecked',amountTokens:index+1,verifiedAt:listedAt}]))};
}
async function request(route,path) {
  const response={};
  assert.equal(await route({method:'GET'},response,endpoint(path)),true);
  assert.equal(response.code,200,path);
  return response.body;
}
const respond=(res,code,body)=>Object.assign(res,{code,body});

test('browser favorites hide permanently removed Devnet rows and counts while preserving shared storage across network switches',()=>{
  const guestKey='richpad.favorites.guest',values=new Map(),keys=['localStorage','document','location'];
  const prior=keys.map(key=>Object.getOwnPropertyDescriptor(globalThis,key));
  const count={textContent:''},empty={hidden:false},root={isConnected:false},items={childNodes:[],get firstChild(){return this.childNodes[0]??null;},
    insertBefore(node,cursor){node.parentElement=this;this.childNodes.splice(cursor?this.childNodes.indexOf(cursor):this.childNodes.length,0,node);}};
  const document={querySelector:selector=>({'#watch-count':count,'#watchlist-empty':empty,'#watchlist-items':items,'#community':root})[selector]??null,
    querySelectorAll:()=>[],createElement(tag){assert.equal(tag,'template');return {set innerHTML(markup){const node={markup,contains:()=>false,
      remove(){items.childNodes.splice(items.childNodes.indexOf(this),1);},get nextSibling(){return items.childNodes[items.childNodes.indexOf(this)+1]??null;}};
      this.content={firstElementChild:node};}};}};
  try {
    Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{getItem:key=>values.get(key)??null,
      setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)}});
    Object.defineProperty(globalThis,'document',{configurable:true,value:document});
    Object.defineProperty(globalThis,'location',{configurable:true,value:{pathname:'/',search:'',hash:'#community'}});
    for(const saved of [[...deletedMints,current],[...deletedMints]]) {
      const original=JSON.stringify(saved);values.set(guestKey,original);
      const sync=createWatchlistSync({request:async()=>assert.fail('Browser favorite projection must not request remote data')});
      const state={watchlistSync:sync,watchlistUnavailable:false,assets:saved.map(address=>({address})),loadVerifiedTokenLogos(){},showWatchlistStatus(){},renderFollowedWallets(){},
        verifiedLaunchPolicyForMint:()=>null,portfolioTokenCardMarkup:row=>portfolioTokenCardMarkup(row,{assets:[],EXPLORE_CLUSTER:state.EXPLORE_CLUSTER},
          {portfolioHolderCount:()=> '—',exploreBoostAmountMarkup:()=>'',tokenCardWatchMarkup:()=>'',tokenCardShareMarkup:()=>''})};
      const controller=createFollowingController(state);state.getWatchlist=controller.getWatchlist;
      for(const cluster of ['devnet','mainnet-beta','devnet']) {
        state.EXPLORE_CLUSTER=cluster;
        const expected=cluster==='devnet'?(saved.includes(current)?[current]:[]):saved;
        controller.renderWatchlist();
        assert.deepEqual(controller.getWatchlist(),expected);
        assert.deepEqual(state.lastKnownWatchlist,expected);
        assert.equal(count.textContent,`${expected.length} favorite${expected.length===1?'':'s'}`);
        assert.equal(empty.hidden,expected.length>0);
        assert.equal(items.childNodes.length,expected.length);
        assert.deepEqual(items.childNodes.map(node=>node.markup.match(/data-mint="([^"]+)"/)[1]),expected);
        assert.equal(values.get(guestKey),original,'Projection must preserve favorites shared with Mainnet');
        assert.deepEqual(sync.get(),saved);
      }
    }
  } finally {keys.forEach((key,index)=>{if(prior[index])Object.defineProperty(globalThis,key,prior[index]);else delete globalThis[key];});}
});

test('registry excludes noncurrent first-party launches even through paid listings while retaining Mainnet and paired assets',async t=>{
  const state=fixture('mainnet-beta'),requested=[];
  state.launches[malformed]={...state.launches[current],mint:malformed,onchainVerified:'true'};
  const route=createDiscoveryRoutes({solanaCluster:'mainnet-beta',store:{read:async()=>state},respond,
    freeMarketData:{dexTokens:async mints=>{requested.push(...mints);return new Map();}}});
  t.after(async()=>{route.stop();await route.drain();});
  const body=await request(route,'/api/pump/explore');
  assert.deepEqual(body.items.map(row=>row.mint).sort(),[current,removed,standalone,paired].sort());
  assert.deepEqual(requested.sort(),[current,removed,standalone,paired].sort());
  assert.equal(body.total,4);
  assert.equal(body.items.find(row=>row.mint===current).listingPayment.verified,true);
  assert.equal(body.items.find(row=>row.mint===paired).registry,'pair-launch');
});

test('Devnet discovery excludes permanently removed mints before verification enrichment and pagination',async t=>{
  const state=fixture('devnet'),verified=[],snapshots=[];
  state.launches[removed].onchainVerified=false;
  state.launches[retired].archivedAt=new Date().toISOString();
  const route=createDiscoveryRoutes({solanaCluster:'devnet',solanaRpcUrl:'http://localhost',store:{read:async()=>state,
    readLaunches:async()=>Object.values(state.launches).filter(row=>!row.archivedAt),chargeRpcRate:async()=>true,
    update:async mutate=>mutate(state)},Connection:class {},clientKey:()=>'',respond,
    verifyPumpLaunch:async ({mint})=>{verified.push(mint);return {onchainVerified:true};},
    readAccountSnapshot:async mints=>{snapshots.push(mints);return null;}});
  t.after(async()=>{route.stop();await route.drain();});
  const body=await request(route,'/api/pump/explore?limit=1&offset=1&sort=created_timestamp');
  assert.equal(body.total,2);
  assert.equal(body.items.length,1);
  assert([current,standalone].includes(body.items[0].mint));
  assert.deepEqual(verified,[]);
  assert.deepEqual(snapshots,[[body.items[0].mint]]);
  const complete=await request(route,'/api/pump/explore');
  assert.deepEqual(complete.items.map(row=>row.mint).sort(),[current,standalone].sort());
});

test('directory projects current tokens and burn displays without mutating originals or removing same-address Mainnet assets',async t=>{
  // A removed mint must be rejected before constructing an RPC-backed lookup.
  t.mock.method(Connection.prototype,'getGenesisHash',()=>assert.fail('Excluded mint reached RPC'));
  for(const cluster of ['devnet','mainnet-beta']) {
    const state=fixture(cluster),creatorId='8801';
    for(const mint of [current,removed])Object.assign(state.launches[mint],{xUserId:creatorId,creator:wallet,creatorWallet:wallet,
      policySignature:'2'.repeat(88),pumpFeeRoute:{...state.launches[mint].pumpFeeRoute,verified:true,router:wallet},
      feeDistribution:{creatorDirected:{shares:{solClaimPercent:80},recipients:{xAccount:'cleanup_creator'}}}});
    const before=structuredClone(state);
    const route=createDirectoryRoutes({store:{read:async()=>state,readLaunches:async()=>Object.values(state.launches),readLaunch:async mint=>state.launches[mint]},
      solanaCluster:cluster,respond,route:()=>null,walletKey:value=>value});
    const allowed=cluster==='devnet'?[current]:[current,removed];
    assert.deepEqual(eligibleSupportLaunches(state,cluster).map(row=>row.mint).sort(),allowed.sort());
    assert.deepEqual(creatorDirectoryRecords(state,cluster),[{id:creatorId,handle:'@cleanup_creator',name:'@cleanup_creator',
      identityVerified:false,coinCount:allowed.length}]);
    assert.deepEqual(buildCreatorSupport(state,creatorId,null,cluster).coins.map(row=>row.mint).sort(),allowed.sort());
    const removedOnly={launches:{[removed]:state.launches[removed]}};
    assert.deepEqual(creatorDirectoryRecords(removedOnly,cluster).map(row=>row.id),cluster==='devnet'?[]:[creatorId]);
    assert.deepEqual(buildCreatorSupport(removedOnly,creatorId,null,cluster)?.coins.map(row=>row.mint)??[],cluster==='devnet'?[]:[removed]);
    assert.deepEqual(featuredTokens({launches:Object.values(state.launches),listings:Object.values(state.listings),cluster})
      .map(row=>row.mint).sort(),[...allowed,standalone].sort());
    const promotions=Object.values(state.launches).map((launch,index)=>({...launch,creatorLaunchBurn:{tier:'pro',status:'verified',
      receipt:{verified:true,confirmedBeforeLaunch:true,signature:String(index+2).repeat(88)}}}));
    assert.deepEqual(featuredTokens({launches:promotions,cluster}).map(row=>row.mint).sort(),allowed.sort());
    assert.deepEqual((await request(route,'/api/launches')).map(row=>row.mint).sort(),allowed.sort());
    assert.deepEqual((await request(route,'/api/terminal/signals')).items.map(row=>row.mint).sort(),allowed.sort());
    assert.deepEqual((await request(route,'/api/listings')).listings.map(row=>row.mint).sort(),[...allowed,standalone].sort());
    assert.deepEqual((await request(route,'/api/home/featured')).items.map(row=>row.mint).sort(),[...allowed,standalone].sort());
    const reviews=await request(route,'/api/launch-reviews');
    assert.deepEqual(reviews.map(row=>row.mint).sort(),[...allowed,standalone].sort());
    assert(reviews.every(row=>row.policy===undefined));
    assert.deepEqual((await request(route,'/api/alerts')).map(row=>row.id).sort(),[...allowed,standalone,'wallet-only','other-wallet'].sort());
    assert.deepEqual((await request(route,`/api/alerts?wallet=${wallet}`)).map(row=>row.id).sort(),[...allowed,standalone,'wallet-only'].sort());
    assert.deepEqual((await request(route,'/api/leaderboard/burn-board')).projects.map(row=>row.mint).sort(),allowed.sort());
    assert.deepEqual((await request(route,'/api/burn-receipts')).receipts.map(row=>row.projectMint).sort(),
      [...allowed,standalone,...allowed,standalone].sort());
    assert.deepEqual((await request(route,`/api/burn-receipts?wallet=${wallet}`)).receipts.map(row=>row.projectMint).sort(),[...allowed,standalone].sort());
    assert.equal((await request(route,'/api/leaderboard/burners')).wallets[0].burnedTokens,cluster==='devnet'?6:10);
    if(cluster==='devnet') {
      const response={};
      await route({method:'GET'},response,endpoint(`/api/listings/mint/${removed}`));
      assert.equal(response.code,410);
      assert.deepEqual((await request(route,`/api/tokens/metadata?mints=${removed}`)).items,[]);
    }
    assert.deepEqual(state,before,'display filtering changed saved originals');
  }
});

test('discovery repository binds network exclusions and applies the same eligible registry to pages and empty-page totals',async()=>{
  const calls=[];
  const repository=createDiscoveryRepository({ensureReady:async()=>{},pool:{query:async(sql,params)=>{
    calls.push({sql,params});
    return {rows:sql.includes('row_number()')?[]:[{total:3}]};
  }}});
  const page=await repository.readDiscoveryRegistry('devnet',{limit:2,offset:9});
  assert.deepEqual(page,{state:{launches:{},listings:{},pairLaunches:{}},total:3,mints:[]});
  assert.equal(calls.length,2);
  assert.deepEqual(calls[0].params,['devnet',deletedMints,2,9]);
  assert.deepEqual(calls[1].params,['devnet',deletedMints]);
  for(const {sql} of calls) {
    assert.match(sql,/WITH eligible AS/);
    assert.match(sql,/NOT\s*\(d\.mint\s*=\s*ANY\(\$2::text\[\]\)\)/);
    assert.match(sql,/pumpFeeRoute,scope/);
    assert.match(sql,/NOT EXISTS/);
    assert.match(sql,/payload->'onchainVerified'='true'::jsonb/);
    assert.match(sql,/d\.payload->>'cluster'=d\.cluster/);
    assert.match(sql,/FROM state_entities l/);
    assert.match(sql,/FROM state_entities c/);
    assert.match(sql,/c\.payload->'onchainVerified'='true'::jsonb/);
  }
  assert.match(calls[0].sql,/FROM eligible GROUP BY mint/);
  assert.match(calls[0].sql,/JOIN eligible d/);
  assert.match(calls[1].sql,/count\(DISTINCT mint\).*FROM eligible/s);
  calls.length=0;
  await repository.readDiscoveryRegistry('mainnet-beta');
  assert.deepEqual(calls[0].params,['mainnet-beta',[],40,0]);
});
