import {readFile} from 'node:fs/promises';

// Read the same durable status as the observer without loading chain clients or
// cloning the entire holder history in every Docker health-check process.
export async function holderIndexerHealthy(path,{now=Date.now()}={}) {
  try {
    const state=JSON.parse(await readFile(path,'utf8'));
    const status=state.holderIndexerStatus,age=now-Date.parse(status?.checkedAt);
    return [1,2].includes(state.version)&&status?.status==='active'&&age>=0&&age<120000;
  } catch {return false;}
}
