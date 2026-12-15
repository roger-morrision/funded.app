import test from 'node:test';import assert from 'node:assert/strict';
test('fixed developer release quotes actual native lock fee rent and exact strict policy',async()=>{
 const {custodyNativeDeveloperFixture}=await import('./helpers/custody-native-developer-fixture.mjs');
 const {verifyCustodyDeveloperQuote}=await import('../server/custody-native-developer-adapter.mjs');const {decodeCustodyWire}=await import('../server/custody-native-costs.mjs');
 const f=custodyNativeDeveloperFixture(),native=await verifyCustodyDeveloperQuote({context:{connection:f.connection,generation:null},request:f.request,wire:decodeCustodyWire(f.request.transactionBase64)});
 assert.equal(native.quote.maximumAuthorityDebitLamports,'6170');assert.equal(native.policy.authorityFloorComparison,'gt');assert.equal(native.policy.developerRollingCapLamports,'20000000');
 for(const change of ['fee','lock','custody','clock','code','message']){const bad=custodyNativeDeveloperFixture();bad.mutate(change);await assert.rejects(verifyCustodyDeveloperQuote({context:{connection:bad.connection,generation:null},request:bad.request,wire:decodeCustodyWire(bad.request.transactionBase64)}),undefined,change);}
});

test('developer release reserves immutable-owner ATA rent even when present and proves historical actual payer and credit',async()=>{
 const {custodyNativeDeveloperFixture}=await import('./helpers/custody-native-developer-fixture.mjs');
 const {verifyCustodyDeveloperQuote,verifyCustodyDeveloperTerminal}=await import('../server/custody-native-developer-adapter.mjs');
 const {decodeCustodyWire}=await import('../server/custody-native-costs.mjs');
 const quote=f=>verifyCustodyDeveloperQuote({context:{connection:f.connection},request:f.request,wire:decodeCustodyWire(f.request.transactionBase64)});
 for(const [existing,close,rent] of [[true,true,1170],[true,false,0],[false,false,1170]]){
  const f=custodyNativeDeveloperFixture({existing}),native=await quote(f);
  assert.equal(native.quote.maximumAuthorityDebitLamports,'6170');
  assert.deepEqual(native.quote.rentItems,[{address:f.source,payer:f.request.authority,kind:'destination-ata',space:170,lamports:'1170'}]);
  if(close)f.rows.delete(f.source);
  const original=f.land(),descriptor={request:f.request,original,quote:{nativeSource:native.source,quote:native.quote}};
  const verify=()=>verifyCustodyDeveloperTerminal({context:{connection:f.connection},descriptor});
  const result=await verify();assert.equal(result.actualAuthorityDebitLamports,String(5000+rent));
  assert.equal(result.nativeEvidence.rentLamports,String(rent));
  const account=f.rows.get(f.source);account.data.writeBigUInt64LE(0n,64);
  assert.equal((await verify()).outcome,'succeeded');
  account.data.writeUInt32LE(1,72);account.data.fill(1,76,108);
  assert.equal((await verify()).outcome,'succeeded');
  f.rows.delete(f.source);assert.equal((await verify()).outcome,'succeeded');
  const {meta}=original.native,row=meta.postTokenBalances[1],source=row.accountIndex,post=meta.postBalances;
  for(const [obj,k,v] of [[row,'owner',f.request.authority],[row,'programId',f.request.authority],[row.uiTokenAmount,'decimals',9],[row.uiTokenAmount,'amount','99'],[post,0,post[0]+1]]){
   const old=obj[k];obj[k]=v;await assert.rejects(verify());obj[k]=old;
  }
  post[0]-=1171-rent;post[source]+=1171-rent;await assert.rejects(verify());
 }
 for(const rent of [0,-1,10000001,NaN]){
  const f=custodyNativeDeveloperFixture({existing:true});f.connection.getMinimumBalanceForRentExemption=async()=>rent;
  await assert.rejects(quote(f));
 }
});
