import assert from'node:assert/strict';import{requireQaSourceAdmission}from'./devnet-qa-source-admission.mjs';
const requests=new WeakMap();
export function rememberQaSourceRequestV4(req,entry){requireQaSourceAdmission(entry.admission);assert(req&&typeof req==='object'&&!requests.has(req),'Source request already bound.');assert(entry.mint===entry.admission.mint&&['collection','settlement','buyback','disbursement'].includes(entry.kind));requests.set(req,Object.freeze({...entry,ticket:entry.ticket?Object.freeze(structuredClone(entry.ticket)):null}));}
export function qaSourceRequestV4(req){return requests.get(req)||null;}
