import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,chmod,symlink,rm} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readCustodyPricePeerToken} from '../../server/custody-price-peer-token.mjs';
test('independent peer token opens only a private regular stable reference without symlink FIFO or token fallback',async t=>{
 assert.equal(process.platform,'linux');const directory=await mkdtemp(join(tmpdir(),'price-peer-token-'));t.after(()=>rm(directory,{recursive:true,force:true}));const path=join(directory,'peer'),token='p'.repeat(48),env={FUNDED_PRICE_PEER_TOKEN_FILE:path};
 await writeFile(path,token+'\n',{mode:0o400});assert.equal(readCustodyPricePeerToken(env),token);
 await chmod(path,0o644);assert.throws(()=>readCustodyPricePeerToken(env));await chmod(path,0o400);
 const alias=join(directory,'alias');await symlink(path,alias);assert.throws(()=>readCustodyPricePeerToken({FUNDED_PRICE_PEER_TOKEN_FILE:alias}));
 const fifo=join(directory,'fifo');execFileSync('mkfifo',['-m','400',fifo]);assert.throws(()=>readCustodyPricePeerToken({FUNDED_PRICE_PEER_TOKEN_FILE:fifo}));
 for(const [name,value] of [['short','p'.repeat(31)],['large','p'.repeat(4097)],['newline','p'.repeat(32)+'\n'+'q'.repeat(32)]]){const invalid=join(directory,name);await writeFile(invalid,value,{mode:0o400});assert.throws(()=>readCustodyPricePeerToken({FUNDED_PRICE_PEER_TOKEN_FILE:invalid}));}
 assert.throws(()=>readCustodyPricePeerToken({FUNDED_SIGNER_TOKEN_FILE:path,FUNDED_WALLET_IDENTITY_TOKEN_FILE:path}));
});
