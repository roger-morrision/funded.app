import assert from'node:assert/strict';
import{lstatSync,readFileSync}from'node:fs';
import{qaSourceFenceConfiguration,QA_SOURCE_MINT}from'./devnet-qa-source-fence.mjs';
import{getQaRootControl}from'./devnet-qa-root-control.mjs';

// This boundary only denies unsupported native work. It creates no actor,
// permission, proof, or exception to the typed X transport's admission rules.
export function assertQaRewardFileNativeSupported(mint){
 if(process.env.FUNDED_DEVNET_QA_SOURCE_FENCE_ENABLED!=='true'){getQaRootControl();return;}
 if(process.env.FUNDED_DEVNET_QA_SOURCE_CONTROL_DIR!==undefined){const control=getQaRootControl();if(mint!==QA_SOURCE_MINT)return;control.read();const error=Error('Selected native FILE phase requires a reviewed original-only adapter.');error.code='QA_REWARD_FILE_NATIVE_UNSUPPORTED';throw error;}
 const path=process.env.FUNDED_DEVNET_QA_SOURCE_FENCE_MANIFEST_FILE;
 assert(typeof path==='string'&&/^\/app\/data\/qa\/source-fence-v4-[a-f0-9]{16}\.json$/.test(path),'Fixed reviewed QA source manifest required.');
 const stat=lstatSync(path);assert(stat.isFile()&&!stat.isSymbolicLink()&&stat.uid===0&&(stat.mode&0o022)===0&&stat.size>0&&stat.size<=32768,'Unsafe QA source manifest.');
 const manifest=JSON.parse(readFileSync(path,'utf8')),configuration=qaSourceFenceConfiguration({manifest});
 assert(configuration&&path.endsWith('-'+configuration.manifest.descriptor.caseId+'.json'),'QA source manifest identity changed.');
 if(mint===configuration.manifest.descriptor.mint){const error=Error('Selected native FILE phase requires a reviewed original-only adapter.');error.code='QA_REWARD_FILE_NATIVE_UNSUPPORTED';throw error;}
}
