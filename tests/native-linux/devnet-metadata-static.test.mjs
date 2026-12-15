import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,realpath,rm,open,stat,chmod} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve,sep} from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {Keypair} from '@solana/web3.js';
import bs58 from 'bs58';
import nacl from 'tweetnacl';
import {metadataStatement} from '../../devnet-metadata.js';
import {createDevnetMetadataPacket,persistDevnetMetadataPacket,loadDevnetMetadataPacket} from '../../scripts/funded-vip-devnet/metadata-static.mjs';

const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
async function fixture(t){
  assert.equal(process.platform,'linux','POSIX archive verification requires the isolated Linux runner');
  const base=await realpath(tmpdir()),parent=await mkdtemp(join(base,'fd-metadata-posix-'));
  t.after(async()=>{const actual=await realpath(parent);assert.equal(actual,resolve(parent));assert(actual.startsWith(base+sep));await rm(actual,{recursive:true,force:true});});
  const creator=Keypair.generate(),image=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lS8AAAAASUVORK5CYII=','base64');
  const record={mint:String(Keypair.generate().publicKey),creatorWallet:String(creator.publicKey),name:'POSIX QA',symbol:'POSIXQA',description:'Devnet QA only',
    tagline:'',roadmap:'',website:'',x:'',telegram:'',discord:'',imageSha256:digest(image)};
  const input={...record,imageType:'image/png',imageBase64:image.toString('base64'),signature:bs58.encode(nacl.sign.detached(Buffer.from(metadataStatement(record)),creator.secretKey))};
  return{parent,directory:join(parent,'packet'),packet:createDevnetMetadataPacket({signedPayloadJson:JSON.stringify(input)})};
}

test('POSIX metadata retry repeats a failed publication directory sync before claiming durability',async t=>{
  const {parent,directory,packet}=await fixture(t),identity=await stat(parent),probe=await open(join(parent,'probe'),'w');
  const prototype=Object.getPrototypeOf(probe),original=prototype.sync;await probe.close();let parentSyncs=0;
  t.mock.method(prototype,'sync',async function(){
    const current=await this.stat();
    if(current.isDirectory()&&current.ino===identity.ino&&current.dev===identity.dev){
      parentSyncs++;if(parentSyncs<=2)throw Error('Synthetic interrupted parent sync');
    }
    return Reflect.apply(original,this,[]);
  });
  await assert.rejects(persistDevnetMetadataPacket({packet,directory}),/Synthetic interrupted parent sync/);
  assert.equal((await loadDevnetMetadataPacket({directory,expectedManifestSha256:packet.manifestSha256})).mint,packet.mint);
  await assert.rejects(persistDevnetMetadataPacket({packet,directory}),/Synthetic interrupted parent sync/);
  await persistDevnetMetadataPacket({packet,directory});assert.equal(parentSyncs,3);
});

test('POSIX metadata archive serves as an unprivileged process without signing or database files',async t=>{
  const {parent,directory,packet}=await fixture(t);await persistDevnetMetadataPacket({packet,directory});
  assert.equal((await stat(directory)).mode&0o777,0o755);await chmod(parent,0o755);
  const root=process.getuid()===0;
  const child=spawn(process.execPath,[resolve('scripts/funded-vip-devnet/metadata-static-cli.mjs'),'serve','--directory',directory,
    '--manifest-sha256',packet.manifestSha256,'--port','0'],{stdio:['ignore','pipe','pipe'],...(root?{uid:1000,gid:1000}:{})});
  const exit=once(child,'exit');t.after(async()=>{if(child.exitCode===null){child.kill('SIGTERM');await exit;}});
  let text='';const ready=await new Promise((resolveReady,reject)=>{
    const timer=setTimeout(()=>reject(Error('Metadata listener did not become ready')),10_000);
    child.once('error',error=>{clearTimeout(timer);reject(error);});
    child.once('exit',()=>{clearTimeout(timer);reject(Error('Metadata listener exited before readiness'));});
    child.stdout.on('data',chunk=>{text+=chunk;if(text.includes('\n')){clearTimeout(timer);resolveReady(JSON.parse(text.split('\n')[0]));}});
  });
  assert.equal(ready.host,'127.0.0.1');const response=await fetch(`http://127.0.0.1:${ready.port}/m/${packet.mint}`);
  assert.equal(response.status,200);assert.equal(digest(Buffer.from(await response.arrayBuffer())),packet.files[0].sha256);
  child.kill('SIGTERM');const [code,signal]=await exit;assert.equal(code,0);assert.equal(signal,null);
});
