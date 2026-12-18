import test from 'node:test';
import assert from 'node:assert/strict';
import {createConfirmedBoosts} from '../src/features/boost/confirmed-boosts.js';

const MINT='EuncRbVJVoXpN24L8dkBe8xUEVuQR4TsRuwy6bihJXzt',at=Date.parse('2026-12-18T06:35:00Z');
const active=(startsAt='2026-12-18T06:34:56Z')=>({mint:MINT,multiplier:10,count:1,
  packages:[{packageId:'10x',multiplier:10,startsAt,expiresAt:'2026-12-18T18:34:56Z'}]});

test('a fresh per-mint total shows while the shared boost list is still stale', ()=>{
  const boosts=createConfirmedBoosts({now:()=>at});
  assert.equal(boosts.rememberActive(MINT,active(),'devnet'),true);
  assert.equal(boosts.merge({},'devnet')[MINT].multiplier,10,'stale empty list still shows the paid boost');
  assert.equal(boosts.merge({},'mainnet-beta')[MINT],undefined,'never crosses clusters');
});

test('a browser clock slightly behind the server still counts the boost as started', ()=>{
  const boosts=createConfirmedBoosts({now:()=>at});
  assert.equal(boosts.rememberActive(MINT,active('2026-12-18T06:37:00Z'),'devnet'),true);
  assert.equal(boosts.merge({},'devnet')[MINT].multiplier,10);
});

test('mismatched, expired or malformed totals are ignored', ()=>{
  const boosts=createConfirmedBoosts({now:()=>Date.parse('2026-12-19T00:00:00Z')});
  assert.equal(boosts.rememberActive(MINT,active(),'devnet'),false,'expired');
  assert.equal(boosts.rememberActive(MINT,{...active(),mint:'So11111111111111111111111111111111111111112'},'devnet'),false);
  assert.equal(boosts.rememberActive('not-a-mint',active(),'devnet'),false);
  assert.equal(boosts.rememberActive(MINT,undefined,'devnet'),false);
});

test('the remembered total expires after two minutes', ()=>{
  const clock={at};
  const boosts=createConfirmedBoosts({now:()=>clock.at});
  boosts.rememberActive(MINT,active(),'devnet');
  clock.at+=120_001;
  assert.equal(boosts.merge({},'devnet')[MINT],undefined);
});
