import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createLedgerRepository} from '../../server/postgres/ledger.mjs';

const price={component:'custody',purpose:'price'};
const privateNames=['walletAttributionChallenges','walletAttributionRedemptions','custodyMonetaryCaptures',
 'custodyPreparations','custodyPreparationAliases','custodyWalletPartials','launchSetupSources',
 'launchSetupServiceQuotes','launchPromotionQuotes','launchPairedQuotes'];
const projections=['devnetGenerationLaunchPreparations','devnetGenerationSources'];
const funding=['launches','collections','v3Settlements','v3AgencyExecutions'];
const row=(bucket,payload,entity_key='saved')=>({bucket,entity_key,payload});

// Model the four existing SQL relations separately. A public lookalike can
// never supply a sealed source or generation marker.
function fixture(isolation,{empty=false}={}){
 const seen=[];
 const client={async query(sql,args=[]){
  seen.push(sql);const rows=[];
  if(sql.includes('FROM state_meta'))return {rows:[{version:4}]};
  const select=(list,n)=>list.filter(r=>!args[n]||args[n].includes(r.bucket));
  if(!empty){
   if(sql.includes('FROM public.state_entities'))rows.push(...select([
    ...funding.map(name=>row(name,{visible:name})),
    ...[...privateNames,'appTradeReferralScans','launchServiceQuotes',...projections,'devnetGenerations']
     .map(name=>row(name,{secret:'shadow'},'shadow'))
   ],0));
   if(sql.includes('funded_private.trade_referral_scans'))rows.push(row('appTradeReferralScans',{secret:'scan'}));
   if(sql.includes('funded_private.sealed_entities'))rows.push(...[...privateNames,...projections].map(name=>row(name,{secret:'raw'})));
   if(sql.includes('funded_private.app_sealed_state'))rows.push(...select(projections.map(name=>row(name,{visible:name})),1));
   if(/funded_private\.generation_(registry|history)/.test(sql))rows.push(row('devnetGenerations',{version:3},'active'));
  }
  return {rows};
 },release(){}};
 return {seen,repo:createLedgerRepository({pool:{connect:async()=>client},ensureReady:async()=>{},isolation})};
}
test('PRICE reads the sanitized launch projection and funding inputs without selecting private sealed rows or scans',async()=>{
 const {repo,seen}=fixture(price),state=await repo.read();
 for(const name of [...funding,...projections])assert.deepEqual(state[name].saved,{visible:name},name);
 assert.deepEqual(state.devnetGenerations,{active:{version:3}});
 assert(!JSON.stringify(state).includes('secret'));
 assert(seen.some(sql=>sql.includes('funded_private.app_sealed_state')));
 assert(!seen.some(sql=>/funded_private\.(sealed_entities|trade_referral_scans)/.test(sql)));
});
test('PRICE does not initialize or merge private maps when either SQL input is empty or contains shadows',async()=>{
 for(const empty of [true,false]){
  const state=await fixture(price,{empty}).repo.read();
  for(const name of [...privateNames,'appTradeReferralScans','launchServiceQuotes'])assert(!Object.hasOwn(state,name),name);
  for(const name of [...projections,'devnetGenerations'])assert(!Object.hasOwn(state[name],'shadow'),name);
 }
});
test('a PRICE label on an app reader cannot redirect its queries to the custody registry',async()=>{
 const {repo,seen}=fixture({component:'app',purpose:'price'});
 await assert.rejects(repo.read(),/isolated custody writer/);
 assert(!seen.some(sql=>sql.includes('funded_private.')));
});
test('primary custody keeps private evidence and the app keeps its existing public projection',async()=>{
 const primary=await fixture({component:'custody'}).repo.read();
 for(const name of privateNames)assert.deepEqual(primary[name].saved,{secret:'raw'});
 assert.deepEqual(primary.appTradeReferralScans.saved,{secret:'scan'});
 const app=await fixture({component:'app'}).repo.read();
 for(const name of projections)assert.deepEqual(app[name].saved,{visible:name});
 for(const name of privateNames)assert.equal(app[name]?.saved,undefined);
});
test('the writer receives only SELECT on the existing app sealed projection among the private views',async()=>{
 const sql=await readFile(new URL('../../db/devnet-isolation.sql',import.meta.url),'utf8');
 const grants=sql.match(/GRANT [^;]+ TO __WRITER__;/g);
 assert.deepEqual(grants.filter(s=>/\b(?:app_sealed_state|generation_history|custody_history)\b/.test(s)),
  ['GRANT SELECT ON funded_private.app_sealed_state TO __WRITER__;']);
});
