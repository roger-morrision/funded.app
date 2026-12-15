// Read-only provider configuration. No credential is returned to a caller.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {constants,lstatSync,realpathSync,openSync,closeSync,fstatSync,readSync,readFileSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {PublicKey} from '@solana/web3.js';
import {SOLANA_GENESIS} from '../solana-network.js';
import {readCustodyResidentToken} from './custody-resident-token.mjs';

const fields=['version','cluster','genesisHash','generationId','programId','programDataSha256','apiOrigin','publicOrigin','accountId','handle','outboxAccount','credentialFile'];
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
export function validateAgencyDeliveryConfiguration(value){
  assert(value&&Object.getPrototypeOf(value)===Object.prototype,'Exact agency provider configuration required.');
  const descriptors=Object.getOwnPropertyDescriptors(value);
  assert.deepEqual(Reflect.ownKeys(descriptors).sort(),[...fields].sort());
  for(const field of fields)assert(descriptors[field].enumerable&&Object.hasOwn(descriptors[field],'value'),'Provider configuration accepts data only.');
  assert(value.version===1&&value.cluster==='devnet'&&value.genesisHash===SOLANA_GENESIS.devnet,'Provider network differs.');
  assert(typeof value.generationId==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(value.generationId));
  assert(typeof value.programId==='string'&&String(new PublicKey(value.programId))===value.programId&&/^[a-f0-9]{64}$/.test(value.programDataSha256));
  assert(value.apiOrigin==='https://api.x.com'&&value.publicOrigin==='https://funded.vip'&&value.outboxAccount==='fundedvip','Fixed provider and publication target required.');
  assert(typeof value.accountId==='string'&&/^[1-9]\d{0,29}$/.test(value.accountId)&&typeof value.handle==='string'&&/^[A-Za-z0-9_]{1,15}$/.test(value.handle));
  assert(value.credentialFile==='/run/secrets/agency-x-read-token','Dedicated provider read credential reference required.');
  return Object.freeze({...value});
}

function pinnedPath(path,{privateFile=false}={}){
  assert(process.platform==='linux'&&typeof path==='string'&&resolve(path)===path&&!path.includes('\\')&&!path.includes('\0')&&!path.split('/').some(part=>part==='.'||part==='..'),'Linux exact provider reference required.');
  for(let parent=dirname(path);;parent=dirname(parent)){
    const info=lstatSync(parent);assert(info.isDirectory()&&!info.isSymbolicLink()&&info.uid===0&&(info.mode&0o022)===0&&realpathSync(parent)===parent,'Provider reference parent differs.');if(parent==='/')break;
  }
  const unescape=value=>value.replace(/\\([0-7]{3})/g,(_,octal)=>String.fromCharCode(parseInt(octal,8)));
  const mounts=readFileSync('/proc/self/mountinfo','utf8').trim().split('\n').map(row=>row.split(' ')).filter(row=>{const mount=unescape(row[4]);return path===mount||path.startsWith(mount==='/'?'/':mount+'/');}).sort((a,b)=>unescape(b[4]).length-unescape(a[4]).length);
  assert(mounts.length&&mounts[0][5].split(',').includes('ro'),'Provider reference must be an actual readonly mount.');
  const info=lstatSync(path);assert(info.isFile()&&!info.isSymbolicLink()&&(privateFile?[0,process.getuid()].includes(info.uid):info.uid===0)&&info.nlink===1&&realpathSync(path)===path,'Provider regular reference ownership differs.');return info;
}

export function readAgencyDeliveryConfiguration(env){
  const path=env.FUNDED_DEVNET_AGENCY_DELIVERY_CONFIG_FILE,expected=env.FUNDED_DEVNET_AGENCY_DELIVERY_CONFIG_SHA256;
  assert(typeof expected==='string'&&/^[a-f0-9]{64}$/.test(expected),'Pinned provider configuration required.');
  const before=pinnedPath(path);assert((before.mode&0o777)===0o444&&before.size>0&&before.size<=16384,'Public provider configuration mode or size differs.');
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);let bytes;
  try{
    const start=fstatSync(fd);assert(start.dev===before.dev&&start.ino===before.ino&&start.size===before.size);
    const buffer=Buffer.alloc(16385),size=readSync(fd,buffer,0,buffer.length,0),after=fstatSync(fd),named=pinnedPath(path);
    assert(size===start.size&&after.size===start.size&&after.mtimeMs===start.mtimeMs&&after.ctimeMs===start.ctimeMs&&named.dev===start.dev&&named.ino===start.ino,'Provider configuration changed during read.');bytes=buffer.subarray(0,size);
  }finally{closeSync(fd);}
  assert.equal(sha(bytes),expected,'Provider public configuration hash differs.');return validateAgencyDeliveryConfiguration(JSON.parse(bytes.toString('utf8')));
}

export function readAgencyDeliveryCredential(config){
  const before=pinnedPath(config.credentialFile,{privateFile:true});
  // Reuse the existing fixed-reference file reader, never its app token value.
  // Its private owner/mode, nofollow and descriptor-stability checks still apply.
  const token=readCustodyResidentToken({FUNDED_SIGNER_TOKEN_FILE:config.credentialFile}),after=pinnedPath(config.credentialFile,{privateFile:true});
  assert(before.dev===after.dev&&before.ino===after.ino&&before.size===after.size&&before.mtimeMs===after.mtimeMs&&before.ctimeMs===after.ctimeMs&&!/\s/.test(token),'Provider credential changed or is invalid.');
  return token;
}
