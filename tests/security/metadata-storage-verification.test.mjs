import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,writeFile,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve,sep} from 'node:path';
import {publishMetadataProbe,recheckMetadataProbe} from '../../scripts/verify-metadata-storage.mjs';
import {createMetadataPublisher,verifyPublishedMetadata} from '../../server/metadata-publication.mjs';
import {publicMetadata} from '../../server/devnet-metadata.mjs';
import {pinnedMetadataUri} from '../../metadata-publication.js';
import {Keypair} from '@solana/web3.js';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {metadataStatement} from '../../devnet-metadata.js';
import {SOLANA_GENESIS} from '../../solana-network.js';
import {createTokenMetadataRoutes} from '../../server/routes/devnet-metadata.mjs';
import {createPageDelivery} from '../../server/page-delivery.mjs';
import deletedMints from '../../config/deleted-devnet-mints.json' with {type:'json'};

async function fixture(t){
  const base=await realpath(tmpdir()),dir=await mkdtemp(join(base,'funded-metadata-probe-'));
  t.after(async()=>{const actual=await realpath(dir);assert.equal(actual,resolve(dir));assert(actual.startsWith(base+sep));await rm(actual,{recursive:true,force:true});});
  const credentialFile=join(dir,'test-auth');await writeFile(credentialFile,'synthetic-token');
  const files=new Map(),calls={upload:0,read:0};let unavailable=false;
  const request=async(url,options)=>{
    assert.equal(options.redirect,'error');
    if(options.method==='POST'){
      assert.equal(url,'https://uploads.pinata.cloud/v3/files');assert.equal(options.headers.Authorization,'Bearer synthetic-token');
      const file=options.body.get('file'),cid='b'+('a'.repeat(40))+(calls.upload++?'c':'b');
      files.set(pinnedMetadataUri(cid),{bytes:Buffer.from(await file.arrayBuffer()),mime:file.type});
      return Response.json({data:{cid}});
    }
    calls.read++;assert.equal(options.credentials,'omit');assert.equal(options.headers,undefined);
    const found=files.get(String(url));if(!found||unavailable)return new Response('unavailable',{status:403});
    return new Response(found.bytes,{headers:{'content-type':found.mime}});
  };
  return {dir,credentialFile,output:join(dir,'run'),files,calls,request,setUnavailable:value=>{unavailable=value;}};
}

test('public metadata and artwork exclude deleted Devnet mints before stored reads while token pages keep the app shell',async t=>{
  const f=await fixture(t),deleted=deletedMints[0],ordinary='So11111111111111111111111111111111111111111';
  await writeFile(join(f.dir,'index.html'),'<html><head><title>App</title></head><body>App shell<!-- public-discovery-items:start --><!-- public-discovery-items:end --></body></html>');
  for(const solanaCluster of ['devnet','mainnet-beta']){
    const reads=[];let response;
    const launch=mint=>({mint,cluster:solanaCluster,name:`Stored ${mint.slice(0,8)}`,symbol:'TEST',creatorWallet:ordinary,creator:ordinary,
      onchainVerified:true,policySignature:'registered',pumpFeeRoute:{scope:'per-mint-v3',verified:true,router:ordinary,programId:ordinary}});
    const other='11111111111111111111111111111111';
    const store={
      readMetadata:async mint=>{reads.push(['metadata',mint]);return {mint,cluster:solanaCluster,name:`Stored ${mint.slice(0,8)}`,symbol:'TEST',creatorWallet:ordinary};},
      readMetadataImage:async mint=>{reads.push(['image',mint]);return {mime:'image/png',bytes:Buffer.from('image')};},
      readMetadataBanner:async mint=>{reads.push(['banner',mint]);return {mime:'image/png',bytes:Buffer.from('banner')};},
      readLaunch:async mint=>{reads.push(['launch',mint]);return launch(mint);},
      readLaunches:async options=>{assert.deepEqual(options,{limit:80});return [{...launch(ordinary),createdTimestamp:100},
        ...deletedMints.slice(0,6).map((mint,index)=>({...launch(mint),createdTimestamp:90-index})),{...launch(other),createdTimestamp:1}];},
    };
    const delivery=createPageDelivery({staticRoot:f.dir,store,solanaCluster,respond:(_res,status,data)=>{response={status,data};},
      readTokenName:async mint=>{reads.push(['indexed',mint]);return {name:'Indexed',symbol:'INDEX'};}});
    const res={writeHead(status,headers){response={status,headers};},end(body){response.body=String(body||'');}};
    const url=path=>new URL(path,'https://app.invalid');
    for(const mint of [deleted,ordinary])for(const method of ['GET','HEAD']){
      const excluded=solanaCluster==='devnet'&&mint===deleted;
      const statuses=[];reads.length=0;
      for(const prefix of ['devnet-metadata','m','devnet-images','devnet-banners']){
        assert.equal(await delivery.handlePublicMetadata({method},res,url(`/${prefix}/${mint}`),true),true);
        statuses.push(response.status);
      }
      if(solanaCluster==='devnet'){
        assert.equal(await delivery.handlePublicMetadata({method},res,url(`/api/tokens/${mint}/logo`),false),true);
        statuses.push(response.status);
        for(const prefix of ['devnet-metadata','m']){
          assert.equal(await delivery.handlePages({method},res,url(`/${prefix}/${mint}`)),true);statuses.push(response.status);
        }
      }else assert.equal(await delivery.handlePublicMetadata({method},res,url(`/api/tokens/${mint}/logo`),false),false);
      assert.deepEqual(statuses,Array(statuses.length).fill(excluded?404:200));
      if(excluded)assert.deepEqual(reads,[]);
      for(const prefix of ['token','launch/coin']){
        reads.length=0;
        assert.equal(await delivery.handlePages({method},res,url(`/${prefix}/${mint}`)),true);
        assert.equal(response.status,200);assert.match(response.body,/App shell/);
        if(excluded){assert.deepEqual(reads,[]);assert.ok(!response.body.includes('Stored ')&&!response.body.includes('Indexed'));}
        else assert.ok(response.body.includes(`Stored ${mint.slice(0,8)}`));
      }
    }
    reads.length=0;
    assert.equal(await delivery.handlePublicMetadata({method:'GET'},res,url('/m/not-a-mint'),true),false);
    assert.equal(await delivery.handlePublicMetadata({method:'POST'},res,url(`/m/${deleted}`),true),false);
    assert.deepEqual(reads,[]);
    for(const method of ['GET','HEAD']){
      assert.equal(await delivery.handlePages({method},res,url('/')),true);
      assert.equal(response.status,200);assert.match(response.body,/App shell/);
      assert.ok(response.body.includes(`href="/token/${ordinary}"`));
      assert.equal(response.body.includes(`href="/token/${deleted}"`),solanaCluster==='mainnet-beta');
      if(solanaCluster==='devnet'){
        assert.ok(response.body.includes(`href="/token/${other}"`));
        assert.equal((response.body.match(/<li>/g)||[]).length,2);
      }else assert.equal((response.body.match(/<li>/g)||[]).length,6);
    }
  }
});

test('publication failures leave the ticker available and verified retries reserve it',async()=>{
  for(const failure of ['publish','write','verify']){
    const creator=Keypair.generate(),mint=String(Keypair.generate().publicKey);
    const record={mint,creatorWallet:String(creator.publicKey),name:'Fixture',symbol:'FIX',
      description:'',tagline:'',roadmap:'',website:'',x:'',telegram:'',discord:'',imageSha256:''};
    const input={...record,signature:bs58.encode(nacl.sign.detached(new TextEncoder().encode(metadataStatement(record)),creator.secretKey))};
    let state={},saved=null,response,fail=true,publishes=0;
    const store={read:async()=>structuredClone(state),readMetadata:async address=>saved?.mint===address?saved:null,
      update:async update=>{const next=structuredClone(state),result=update(next);state=next;return result;},
      writeMetadata:async value=>{if(fail&&failure==='write')throw Error('Storage unavailable');saved=value;return value;}};
    const handle=createTokenMetadataRoutes({store,solanaCluster:'devnet',solanaRpcUrl:'https://rpc.invalid',
      devnetMetadataOrigin:'https://metadata.invalid',body:async()=>input,respond:(_res,status,data)=>{response={status,data};},
      connectionFactory:()=>({getGenesisHash:async()=>SOLANA_GENESIS.devnet,getAccountInfo:async()=>null}),
      publish:async({record:value})=>{publishes++;if(fail&&failure==='publish')throw Error('Publisher unavailable');return value;},
      verifyPublication:async()=>{if(fail&&failure==='verify')throw Error('Gateway unavailable');return {uri:pinnedMetadataUri('b'+'a'.repeat(41))};}});
    const request=()=>handle({method:'POST'},{},new URL('https://app.invalid/api/token-metadata'));
    await request();assert.equal(response.status,503);assert.deepEqual(state,{});
    fail=false;await request();assert.equal(response.status,201);
    assert.equal(state.launchSymbolReservations.FIX.mint,mint);
    assert.equal(state.launchSymbolReservations.FIX.creatorWallet,String(creator.publicKey));
    assert(Number.isFinite(Date.parse(response.data.symbolReservationExpiresAt)));
    const prior=structuredClone(state);await request();assert.equal(response.status,201);assert.deepEqual(state,prior);
    const next={...record,mint:String(Keypair.generate().publicKey)};
    Object.assign(input,next,{signature:bs58.encode(nacl.sign.detached(new TextEncoder().encode(metadataStatement(next)),creator.secretKey))});
    const before=publishes;await assert.rejects(request(),/reserved until/);assert.equal(publishes,before);
  }
});

test('metadata route retains completed pins through gateway failure and retries without uploading',async t=>{
  const f=await fixture(t),creator=Keypair.generate();
  const record={mint:String(Keypair.generate().publicKey),creatorWallet:String(creator.publicKey),name:'Fixture',symbol:'RETRY',
    description:'',tagline:'',roadmap:'',website:'',x:'',telegram:'',discord:'',imageSha256:''};
  const input={...record,signature:bs58.encode(nacl.sign.detached(new TextEncoder().encode(metadataStatement(record)),creator.secretKey))};
  let state={},saved=null,response;
  const store={read:async()=>structuredClone(state),readMetadata:async()=>saved,
    update:async update=>{const next=structuredClone(state),result=update(next);state=next;return result;},
    writeMetadata:async value=>{saved ||= value;return saved;}};
  const handle=createTokenMetadataRoutes({store,solanaCluster:'devnet',solanaRpcUrl:'https://rpc.invalid',
    devnetMetadataOrigin:'https://metadata.invalid',body:async()=>input,respond:(_res,status,data)=>{response={status,data};},
    connectionFactory:()=>({getGenesisHash:async()=>SOLANA_GENESIS.devnet,getAccountInfo:async()=>null}),
    publisherFactory:options=>createMetadataPublisher({...options,env:{METADATA_STORAGE:'pinata',PINATA_JWT_FILE:f.credentialFile},fetchImpl:f.request}),
    verifyPublication:value=>verifyPublishedMetadata(value,{fetchImpl:f.request})});
  const request=()=>handle({method:'POST'},{},new URL('https://app.invalid/api/token-metadata'));
  f.setUnavailable(true);await request();assert.equal(response.status,503);assert.match(response.data.error,/uploaded.*public access is not ready/);
  assert(saved.pinnedMetadata.uri);assert.equal(f.calls.upload,2);assert.deepEqual(state,{});
  f.setUnavailable(false);await request();assert.equal(response.status,201);
  assert.equal(f.calls.upload,2);assert.equal(state.launchSymbolReservations.RETRY.mint,record.mint);
  assert.equal(response.data.publication.verified,true);assert.equal(response.data.uri,saved.pinnedMetadata.uri);
});

test('new public pins retry gateway timeouts and propagation failures without uploading again',async t=>{
  const f=await fixture(t);await publishMetadataProbe({...f,fetchImpl:f.request});
  const record=JSON.parse(await readFile(join(f.output,'record.json'),'utf8')),attempts=new Map();
  const request=async(url,options)=>{
    assert.notEqual(options.method,'POST');const count=(attempts.get(url)||0)+1;attempts.set(url,count);
    if(count===1)throw new DOMException('Gateway timed out','TimeoutError');
    if(count===2)return new Response('Propagating',{status:503});
    return f.request(url,options);
  };
  const publication=await verifyPublishedMetadata(record,{fetchImpl:request});
  assert.equal(publication.verified,true);assert.equal(f.calls.upload,2);
  assert.equal(attempts.get(record.pinnedMetadata.uri),3);assert.equal(attempts.get(record.pinnedMetadata.image),3);
});

test('metadata probe rechecks identical public bytes without credentials or repeat uploads',async t=>{
  const f=await fixture(t),result=await publishMetadataProbe({...f,fetchImpl:f.request});
  assert.equal(result.publication.verified,true);assert.equal(f.calls.upload,2);
  const record=join(f.output,'record.json');
  await rm(f.credentialFile);
  assert.equal((await recheckMetadataProbe({file:record,fetchImpl:f.request})).publication.uri,result.publication.uri);
  assert.equal(f.calls.upload,2);
  await assert.rejects(publishMetadataProbe({...f,fetchImpl:f.request}));assert.equal(f.calls.upload,2);
});

test('metadata probe saves public CIDs before gateway failure and resumes verification without upload',async t=>{
  const f=await fixture(t);f.setUnavailable(true);
  await assert.rejects(publishMetadataProbe({...f,fetchImpl:f.request}));
  const file=join(f.output,'record.json'),saved=JSON.parse(await readFile(file,'utf8'));assert(saved.pinnedMetadata.uri);
  f.setUnavailable(false);assert.equal((await recheckMetadataProbe({file,fetchImpl:f.request})).publication.verified,true);
  assert.equal(f.calls.upload,2);
});

test('metadata verification rejects changed JSON, images, banners and missing pinned checksums',async t=>{
  const f=await fixture(t);await publishMetadataProbe({...f,fetchImpl:f.request});
  const record=JSON.parse(await readFile(join(f.output,'record.json'),'utf8'));
  const original=structuredClone(record),json=f.files.get(record.pinnedMetadata.uri),image=f.files.get(record.pinnedMetadata.image);
  for(const mutate of [()=>{json.bytes=Buffer.from('{}');},()=>{image.bytes=Buffer.from('wrong image');},
    ()=>{delete record.pinnedMetadata.fallbackImageSha256;},()=>{image.mime='text/plain';}]){
    const jsonBytes=json.bytes,imageBytes=image.bytes,mime=image.mime;mutate();
    await assert.rejects(verifyPublishedMetadata(record,{fetchImpl:f.request}));
    json.bytes=jsonBytes;image.bytes=imageBytes;image.mime=mime;record.pinnedMetadata={...original.pinnedMetadata};
  }
  record.bannerSha256=createHash('sha256').update('expected banner').digest('hex');
  record.pinnedMetadata.banner=pinnedMetadataUri('b'+'d'.repeat(41));
  json.bytes=Buffer.from(JSON.stringify(publicMetadata(record)));f.files.set(record.pinnedMetadata.banner,{mime:'image/png',bytes:Buffer.from('different banner')});
  await assert.rejects(verifyPublishedMetadata(record,{fetchImpl:f.request}));
  record.cluster='mainnet-beta';record.pinnedMetadata.uri='https://example.invalid/mutable.json';
  await assert.rejects(verifyPublishedMetadata(record,{fetchImpl:f.request}),/content-addressed/);
});
