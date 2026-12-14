import test from 'node:test';import assert from 'node:assert/strict';
test('global per-payer policy preserves authority three SOL and distinct app-owner half SOL without charging wallet fees',async()=>{
 const {custodyQuotePayers,requireCustodyPayerBudgets}=await import('../server/custody-budget-policy.mjs');
 const authority='authority',owner='owner',native={family:'community',phase:'approve',quote:{maximumAuthorityDebitLamports:'0',maximumWalletDebitLamports:'10000'},policy:{authorityFloorLamports:'3000000000',authorityFloorComparison:'gte'},additionalCustodyPayers:[{role:'community-app-owner',payer:owner,maximumDebitLamports:'2000000'}]},payers=custodyQuotePayers({authority,native});assert.equal(payers[0].maximumDebitLamports,'0');
 const banks=[{authority,slot:100,lamports:'3000000000'},{authority:owner,slot:100,lamports:'502000000'}];assert.doesNotThrow(()=>requireCustodyPayerBudgets({liabilities:payers,balances:banks,metadata:[],includeNew:true}));
 const shared=[{authority:'another-primary',terminalSlot:null,maximumAuthorityDebitLamports:'0',payerLiabilities:[{payer:owner,maximumDebitLamports:'1'}]}];assert.throws(()=>requireCustodyPayerBudgets({liabilities:payers,balances:banks,metadata:shared,includeNew:true}),/payer.*floor/i);
 const wallet=native.quote.maximumWalletDebitLamports;assert.equal(wallet,'10000');assert.equal(payers.length,2);assert(!payers.some(p=>p.payer==='user-wallet'));
 native.additionalCustodyPayers[0].role='wallet';assert.throws(()=>custodyQuotePayers({authority,native}),/fixed|payer|policy/i);
});

test('immutable community mint cap charges native actual expenses and all unresolved maxima without age-out',async()=>{
 const {requireCustodyCommunityMintBudget}=await import('../server/custody-budget-policy.mjs'),budget={mint:'mint',authority:'authority',programId:'program',approvedHash:'a'.repeat(64),configurationHash:'b'.repeat(64),limitLamports:'10000000'},request={family:'community',phase:'deliver',authority:'authority',sources:[{mint:'mint'}],adapter:{input:{programId:'program',programDataSha256:'a'.repeat(64)}}},policy={communityMintBudget:budget},metadata=[{family:'community',mint:'mint',phase:'open',communityMintBudget:budget,terminalSlot:500,actualAuthorityDebitLamports:'2000000',maximumAuthorityDebitLamports:'6000000'},{family:'community',mint:'mint',phase:'deliver',communityMintBudget:budget,terminalSlot:null,reservedAt:0,maximumAuthorityDebitLamports:'7000000'}];
 assert.doesNotThrow(()=>requireCustodyCommunityMintBudget({request,policy,metadata,maximumDebitLamports:'1000000'}));assert.throws(()=>requireCustodyCommunityMintBudget({request,policy,metadata,maximumDebitLamports:'1000001'}),/per-mint.*cap/i);assert.throws(()=>requireCustodyCommunityMintBudget({request,policy:{},metadata,maximumDebitLamports:'1'}),/disappear/i);
 const changed={communityMintBudget:{...budget,configurationHash:'c'.repeat(64)}};assert.throws(()=>requireCustodyCommunityMintBudget({request,policy:changed,metadata,maximumDebitLamports:'1'}),/cannot change/i);
});

test('fresh native payer costs may decrease within retained maxima but cannot add a payer or raise expense',async()=>{
 const {requireCustodyPayerCompatibility}=await import('../server/custody-budget-policy.mjs'),saved=[{payer:'owner',maximumDebitLamports:'6325',floorLamports:'500000000',floorComparison:'gte'}];
 assert.doesNotThrow(()=>requireCustodyPayerCompatibility(saved,[{...saved[0],maximumDebitLamports:'6000'}]));for(const fresh of [[{...saved[0],maximumDebitLamports:'6326'}],[{...saved[0],payer:'other'}],[{...saved[0],floorComparison:'gt'}]])assert.throws(()=>requireCustodyPayerCompatibility(saved,fresh),/payer|maximum|policy/i);
});

test('independent price policy charges principal across authorities and keeps unknown originals beyond the day window',async()=>{
 const {requireCustodyAgencyPriceBudget}=await import('../server/custody-budget-policy.mjs'),budget={priceSigner:'price',policyHash:'d'.repeat(64),maximumOrderLamports:'10000000',maximumDailyLamports:'50000000',principalLamports:'10000000'},rows=[{authority:'different',reservedAt:1,terminalSlot:null,agencyPriceBudget:{...budget,principalLamports:'40000000'}}];
 assert.doesNotThrow(()=>requireCustodyAgencyPriceBudget({budget,metadata:rows,databaseNow:999999999}));assert.throws(()=>requireCustodyAgencyPriceBudget({budget:{...budget,principalLamports:'10000001'},metadata:[],databaseNow:999999999}),/order|principal/i);rows[0].agencyPriceBudget.principalLamports='40000001';assert.throws(()=>requireCustodyAgencyPriceBudget({budget,metadata:rows,databaseNow:999999999}),/daily|principal/i);rows[0].terminalSlot=10;assert.doesNotThrow(()=>requireCustodyAgencyPriceBudget({budget,metadata:rows,databaseNow:999999999}));
});
