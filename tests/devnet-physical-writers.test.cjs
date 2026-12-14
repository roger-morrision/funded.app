const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const checker=path.resolve(__dirname,'../scripts/check-devnet-physical-writers.cjs');
function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'funded-writers-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return root;}
function run(root,manifest){return spawnSync(process.execPath,[checker,'--root',root,'--manifest',manifest],{encoding:'utf8'});}
// A maintained census must reject an added physical call, a removed call, changed
// bytes, and missing rationale. Fixtures contain no actual Solana/network code.
test('discovers separate same-line sends, remote calls and batch-wallet approvals',t=>{
 const root=fixture(t);fs.writeFileSync(path.join(root,'entry.js'),'rpc.sendRawTransaction(a); rpc.sendRawTransaction(b);\nhandle.remoteSign(bytes); wallet.signAllTransactions(rows); wallet.signMessage(statement);\n');
 const out=spawnSync(process.execPath,[checker,'--root',root,'--list'],{encoding:'utf8'});
 assert.equal(out.status,0,out.stderr);const sites=JSON.parse(out.stdout);
 assert.deepEqual(sites.map(s=>s.operation),['sendRawTransaction','sendRawTransaction','remoteSign','signAllTransactions','signMessage']);
 assert.notEqual(sites[0].id,sites[1].id);
});
test('requires reviewed exact-site evidence and rejects source drift and new or missing calls',t=>{
 const root=fixture(t),source=path.join(root,'entry.js'),manifest=path.join(root,'census.json');
 fs.writeFileSync(source,'export function pay(wallet, tx) { return wallet.signTransaction(tx); }\n');
 const listed=spawnSync(process.execPath,[checker,'--root',root,'--list'],{encoding:'utf8'});assert.equal(listed.status,0,listed.stderr);
 const site=JSON.parse(listed.stdout)[0];
 const entry={...site,classification:'wallet-only',callPath:['entry.js:pay -> wallet.signTransaction(tx)'],rationale:'The caller wallet signs the transaction; this fixture has no server signer.',evidence:[{file:'entry.js',text:'return wallet.signTransaction(tx);'}]};
 const write=entries=>fs.writeFileSync(manifest,JSON.stringify({schemaVersion:1,contextFiles:{'entry.js':contextDigest('export function pay(wallet, tx) { return wallet.signTransaction(tx); }\n')},sites:entries}));
 write([entry]);assert.equal(run(root,manifest).status,0);
 write([{...entry,rationale:''}]);assert.notEqual(run(root,manifest).status,0);
 write([{...entry,evidence:[{file:'entry.js',text:'missing guard'}]}]);assert.notEqual(run(root,manifest).status,0);
 write([entry]);fs.appendFileSync(source,'rpc.sendRawTransaction(wire);\n');assert.match(run(root,manifest).stderr,/uncatalogued/);
 fs.writeFileSync(source,'export function pay(wallet, tx) { return wallet.signTransaction(other); }\n');assert.match(run(root,manifest).stderr,/changed|uncatalogued/);
 fs.writeFileSync(source,'export function pay() { return null; }\n');assert.match(run(root,manifest).stderr,/missing/);
});
test('excludes fixtures, archives and dependencies while retaining ordinary scripts',t=>{
 const root=fixture(t);for(const name of ['tests','tmp','node_modules','dist','dist-mainnet-readonly','models','archives','.git']){fs.mkdirSync(path.join(root,name));fs.writeFileSync(path.join(root,name,'ignored.js'),'rpc.sendRawTransaction(wire);');}
 fs.mkdirSync(path.join(root,'scripts'));fs.writeFileSync(path.join(root,'scripts','worker.mjs'),'await signer.remoteSign(bytes);');
 const out=spawnSync(process.execPath,[checker,'--root',root,'--list'],{encoding:'utf8'});assert.equal(out.status,0,out.stderr);assert.deepEqual(JSON.parse(out.stdout).map(s=>s.file),['scripts/worker.mjs']);
 const gitRoot=fixture(t),git=(...args)=>{const result=spawnSync('git',['-C',gitRoot,...args],{encoding:'utf8'});assert.equal(result.status,0,result.stderr);};
 git('init','--quiet');fs.mkdirSync(path.join(gitRoot,'data/qa-evidence'),{recursive:true});fs.mkdirSync(path.join(gitRoot,'scripts'));
 fs.writeFileSync(path.join(gitRoot,'.gitignore'),'data/qa-evidence/\n');
 fs.writeFileSync(path.join(gitRoot,'data/qa-evidence/snapshot.js'),'rpc.sendRawTransaction(archived);');
 fs.writeFileSync(path.join(gitRoot,'data/qa-evidence/maintained.mjs'),'wallet.signTransaction(tracked);');
 fs.writeFileSync(path.join(gitRoot,'data/maintained.mjs'),'wallet.signTransaction(tx);');fs.writeFileSync(path.join(gitRoot,'scripts/worker.mjs'),'signer.remoteSign(bytes);');
 git('add','--','.gitignore','data/maintained.mjs');git('add','-f','--','data/qa-evidence/maintained.mjs');
 const listed=spawnSync(process.execPath,[checker,'--root',gitRoot,'--list'],{encoding:'utf8'});assert.equal(listed.status,0,listed.stderr);const maintained=JSON.parse(listed.stdout);
 assert.deepEqual(maintained.map(s=>s.file),['data/maintained.mjs','data/qa-evidence/maintained.mjs','scripts/worker.mjs'],'ignored archival snapshots stay outside the maintained inventory while tracked data source remains included');
 const manifest=path.join(gitRoot,'census.json');fs.writeFileSync(manifest,JSON.stringify({schemaVersion:1,contextFiles:Object.fromEntries(maintained.map(s=>[s.file,contextDigest(fs.readFileSync(path.join(gitRoot,s.file),'utf8'))])),sites:maintained.map(s=>({...s,classification:'unsupported-unverified',callPath:[s.file+':fixture -> '+s.operation],rationale:'This fixture has no approved signing boundary; every new physical site requires review.',evidence:[{file:s.file,text:s.source}]}))}));
 assert.equal(run(gitRoot,manifest).status,0);
 fs.writeFileSync(path.join(gitRoot,'data/new-writer.js'),'rpc.sendRawTransaction(fresh);');assert.match(run(gitRoot,manifest).stderr,/uncatalogued site: data\/new-writer\.js/);
 const nested=path.join(gitRoot,'standalone');fs.mkdirSync(nested);fs.writeFileSync(path.join(nested,'only.js'),'wallet.signTransaction(tx);');
 const standalone=spawnSync(process.execPath,[checker,'--root',nested,'--list'],{encoding:'utf8'});assert.equal(standalone.status,0,standalone.stderr);assert.deepEqual(JSON.parse(standalone.stdout).map(s=>s.file),['only.js'],'a standalone fixture must not inherit an enclosing Git inventory');
 const trackedParent=path.join(gitRoot,'linked-source');fs.mkdirSync(trackedParent);fs.writeFileSync(path.join(trackedParent,'tracked.mjs'),'wallet.signTransaction(original);');git('add','--','linked-source/tracked.mjs');
 fs.unlinkSync(path.join(trackedParent,'tracked.mjs'));fs.rmdirSync(trackedParent);
 const outside=fixture(t);fs.writeFileSync(path.join(outside,'tracked.mjs'),'wallet.signTransaction(outside);');fs.symlinkSync(outside,trackedParent,process.platform==='win32'?'junction':'dir');
 const linked=spawnSync(process.execPath,[checker,'--root',gitRoot,'--list'],{encoding:'utf8'});assert.notEqual(linked.status,0,'a tracked file beneath a replaced linked directory must not be followed');assert.match(linked.stderr,/symlink/);
});
const {createHash}=require('node:crypto');
const contextDigest=text=>createHash('sha256').update(text.replace(/\r\n/g,'\n')).digest('hex');
test('pins the whole source and guard context when the physical line and evidence remain unchanged',t=>{
 const root=fixture(t),source=path.join(root,'entry.js'),guard=path.join(root,'guard.js'),manifest=path.join(root,'census.json');
 const original='assertAllowed();\nwallet.signTransaction(tx);\nassertAllowed();\n',guardSource='export function assertAllowed() { return true; }\n';
 fs.writeFileSync(source,original);fs.writeFileSync(guard,guardSource);
 const listed=spawnSync(process.execPath,[checker,'--root',root,'--list'],{encoding:'utf8'});assert.equal(listed.status,0,listed.stderr);const site=JSON.parse(listed.stdout)[0];
 const entry={...site,classification:'selected-refused',callPath:['entry.js -> early assertAllowed -> wallet signature'],rationale:'The early fixture guard must remain before the exact physical signature site.',evidence:[{file:'entry.js',text:'assertAllowed();'},{file:'guard.js',text:'export function assertAllowed()'}],guard:{file:'guard.js',symbol:'assertAllowed'}};
 fs.writeFileSync(manifest,JSON.stringify({schemaVersion:1,contextFiles:{'entry.js':contextDigest(original),'guard.js':contextDigest(guardSource)},sites:[entry]}));
 assert.equal(run(root,manifest).status,0);
 fs.writeFileSync(source,'// early guard removed\nwallet.signTransaction(tx);\nassertAllowed();\n');
 assert.notEqual(run(root,manifest).status,0,'unchanged physical line and later matching guard text cannot hide removal of the early guard');
 fs.writeFileSync(source,original);fs.writeFileSync(guard,'export function assertAllowed() { return false; }\n');
 assert.notEqual(run(root,manifest).status,0,'guard implementation drift must fail even when its cited declaration remains');
 fs.writeFileSync(source,original.replace(/\n/g,'\r\n'));fs.writeFileSync(guard,guardSource.replace(/\n/g,'\r\n'));assert.equal(run(root,manifest).status,0,'CRLF and LF represent the same normalized context');
});
