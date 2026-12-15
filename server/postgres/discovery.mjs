import deletedMints from '../../config/deleted-devnet-mints.json' with {type:'json'};
import {isDeletedDevnetMint} from '../deleted-devnet-mints.mjs';

export function createDiscoveryRepository({ pool, ensureReady }) {
  return {
    async readDiscoveryRegistry(cluster, { limit = 40, offset = 0, sort = 'market_cap' } = {}) {
      await ensureReady();
      limit = Math.min(100, Math.max(1, Math.trunc(Number(limit)) || 40));
      offset = Math.max(0, Math.trunc(Number(offset)) || 0);
      const excluded = deletedMints.filter(mint => isDeletedDevnetMint(mint, cluster));
      // Apply eligibility before both ranking and counting. A paid listing cannot
      // restore a mint whose saved first-party launch has a different scope.
      const eligible = `WITH eligible AS (
        SELECT d.* FROM discovery_entries d WHERE d.cluster=$1 AND NOT (d.mint = ANY($2::text[]))
          AND d.payload->>'cluster'=d.cluster AND d.payload->>'mint'=d.mint
          AND (d.bucket='launches' AND d.payload->'onchainVerified'='true'::jsonb AND d.payload#>>'{pumpFeeRoute,scope}'='per-mint-v3'
            OR d.bucket IN ('listings','pairLaunches') AND (d.bucket='pairLaunches' OR d.payload->'onchainVerified'='true'::jsonb)
              AND NOT EXISTS (SELECT 1 FROM state_entities l WHERE l.bucket='launches' AND l.payload->>'cluster'=d.cluster AND l.payload->>'mint'=d.mint
                AND l.payload#>>'{pumpFeeRoute,scope}' IS DISTINCT FROM 'per-mint-v3'
                AND NOT EXISTS (SELECT 1 FROM state_entities c WHERE c.bucket='launches' AND c.payload->>'cluster'=d.cluster AND c.payload->>'mint'=d.mint
                  AND c.payload->'onchainVerified'='true'::jsonb AND c.payload#>>'{pumpFeeRoute,scope}'='per-mint-v3')))
      )`;
      const order = sort === 'created_timestamp' ? 'r.created_at' : sort === 'market_cap' ? 't.market_cap' : 't.volume_24h';
      // Rank only registered mints, then retrieve at most three entries per mint.
      // The token cache is display-only; it never supplies transaction quotes.
      const { rows } = await pool.query(`${eligible}, registry AS (
        SELECT mint, max(created_at) AS created_at FROM eligible GROUP BY mint
      ), page AS (
        SELECT r.mint, row_number() OVER(ORDER BY ${order} DESC NULLS LAST,r.mint) AS position
        FROM registry r LEFT JOIN discovered_tokens t ON t.cluster=$1 AND t.mint=r.mint
        ORDER BY ${order} DESC NULLS LAST,r.mint LIMIT $3 OFFSET $4
      ) SELECT p.position,d.bucket,d.entity_key,d.payload,(SELECT count(*) FROM registry)::integer AS total
        FROM page p JOIN eligible d ON d.mint=p.mint ORDER BY p.position,d.bucket`, [cluster,excluded,limit,offset]);
      const state = { launches:{}, listings:{}, pairLaunches:{} };
      for (const row of rows) state[row.bucket][row.entity_key] = row.payload;
      let total = rows[0]?.total;
      if (total == null) total = (await pool.query(`${eligible} SELECT count(DISTINCT mint)::integer AS total FROM eligible`,[cluster,excluded])).rows[0]?.total || 0;
      return { state, total, mints: [...new Set(rows.map(row => row.payload.mint))] };
    },
  };
}
