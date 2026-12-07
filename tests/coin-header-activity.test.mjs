import test from 'node:test';
import assert from 'node:assert/strict';
import { renderHeaderActivity } from '../src/features/coin/header-activity.js';

const page = () => {
  const nodes = { 'coin-strip-volume':{ textContent:'', title:'' }, 'coin-strip-trades':{ textContent:'', title:'' } };
  return { nodes, document:{ getElementById:id => nodes[id] || null } };
};

test('header volume from the trade scan names SOL; trades stay a plain count', () => {
  const { nodes, document } = page();
  renderHeaderActivity({ status:'ready', coverage:'complete', volume24hSol:0.0086, tradeCount:1 }, { document });
  assert.match(nodes['coin-strip-volume'].textContent, /^0\.0086 SOL$/);
  assert.equal(nodes['coin-strip-trades'].textContent, '1');
});

test('partial scans keep the ≥ marker and missing data stays unavailable', () => {
  const { nodes, document } = page();
  renderHeaderActivity({ status:'ready', coverage:'partial', volume24hSol:2, tradeCount:3 }, { document });
  assert.match(nodes['coin-strip-volume'].textContent, /^≥2(\.0+)? SOL$/);
  renderHeaderActivity({ status:'failed' }, { document });
  assert.equal(nodes['coin-strip-volume'].textContent, 'Unavailable');
});
