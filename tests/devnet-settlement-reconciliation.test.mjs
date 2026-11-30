import test from 'node:test';
import assert from 'node:assert/strict';
import {reconcileNativeBudgets} from '../scripts/devnet-e2e/settlement-reconciliation.mjs';
const categories=[202878n,20287n,1521n,633n,380n,10143n,12679n,5071n];
const fixture=()=>({collected:253598n,categoryLamports:[...categories],settled:253598n,paidLamports:[...categories],routerSpendable:6n,creditBase:Array(8).fill(0n)});
test('all eight native categories plus carry dust reconcile even when UI receiver totals omit agency and directed dust',()=>{
 const result=reconcileNativeBudgets(fixture());assert.equal(result.allocatedLamports,'253592');assert.equal(result.routerRoundingDustLamports,'6');assert.equal(result.categoryLamports[7],'5071');
});
test('a missing agency allocation cannot pass reconciliation',()=>{const input=fixture();input.categoryLamports[7]=0n;assert.throws(()=>reconcileNativeBudgets(input),/Claim totals/);});
test('unsettled collection and changed cumulative credits fail closed',()=>{const input=fixture();input.settled-=1n;assert.throws(()=>reconcileNativeBudgets(input),/Not every/);const changed=fixture();changed.paidLamports[0]+=1n;assert.throws(()=>reconcileNativeBudgets(changed),/Claim totals/);});
test('excess dust, missing router funds and conversion credits cannot be counted as native success',()=>{
 for(const patch of [{collected:253600n,settled:253600n,routerSpendable:8n},{routerSpendable:5n},{creditBase:[1n,...Array(7).fill(0n)]}])assert.throws(()=>reconcileNativeBudgets({...fixture(),...patch}));
});
