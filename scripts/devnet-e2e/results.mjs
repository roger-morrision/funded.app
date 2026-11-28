import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// Dry runs keep results in memory only; files are written in live mode.
export function createResults({ outDir, dryRun, runId = new Date().toISOString().replace(/[:.]/g, '-'), fs = { mkdir, writeFile } }) {
  const entries = [];
  return {
    entries,
    async record(flowId, result) {
      entries.push({ flowId, ...result });
      if (dryRun) return null;
      const dir = join(outDir, runId);
      await fs.mkdir(dir, { recursive: true });
      const file = join(dir, `${flowId}.json`);
      await fs.writeFile(file, JSON.stringify({ flowId, ...result }, (_k, v) => typeof v === 'bigint' ? String(v) : v, 2));
      return file;
    },
  };
}
