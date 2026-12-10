const own=(value,key)=>{try{const d=Object.getOwnPropertyDescriptor(value,key);return d&&Object.hasOwn(d,'value')?d.value:undefined;}catch{return undefined;}};
const phases=new Set(['unknown','capture','capture-start','fund','launch','register','seal','buy','verify','reconcile','sell','refund','abort-sell','abort-refund','migration-read-start','migration-verified','migration-status-read','base-frozen','indexed-base-fallback','largest-base-fallback','split-bank-fallback','replay-start','replay-block','block-retained','replay-verified','base-persist','block-persist','progress-persist']);
const phaseName=value=>phases.has(value)?value:'unknown';
const names=new Set(['Error','AggregateError','TypeError','RangeError','ReferenceError','SyntaxError','AbortError','TimeoutError','AssertionError','DOMException']);
function errorName(value){const n=own(value,'name');if(names.has(n))return n;try{return value instanceof AggregateError?'AggregateError':value instanceof Error?'Error':'NonError';}catch{return'NonError';}}
export function captureErrorMessage(value){
 let text=typeof value==='string'?value:'Error message unavailable';
 text=text.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s'"<>]+/gi,'[redacted-uri]')
  .replace(/\bbearer\s+[^\s,;]+/gi,'[redacted-credential]')
  .replace(/\b(?:api[-_]?key|secret|token|authorization|password|private[-_ ]?key|keypair)\s*['"]?\s*[:=]\s*['"]?[^\s,;'"}]+/gi,'[redacted-credential]')
  .replace(/\[(?:\s*\d{1,3}\s*,){31,}\s*\d{1,3}\s*\]/g,'[redacted-key-array]')
  .replace(/[A-Za-z0-9+/_=-]{64,}/g,'[redacted-encoded]');
 let result='';for(const point of text){if(Buffer.byteLength(result+point)>300)break;result+=point;}return result;
}
export function captureErrorGraph(error,{phase}={}){
 const result={version:1,phase:phaseName(phase),root:0,nodes:[],truncated:false},seen=new WeakMap();
 function visit(value,depth){
  const object=value!==null&&(typeof value==='object'||typeof value==='function');if(object&&seen.has(value))return seen.get(value);
  if(depth>5||result.nodes.length>=16){result.truncated=true;return null;}
  const id=result.nodes.length,node={id,name:errorName(value),message:captureErrorMessage(object?own(value,'message'):typeof value==='string'?value:undefined)};
  result.nodes.push(node);if(object)seen.set(value,id);const code=object?own(value,'code'):undefined;if(typeof code==='string'&&/^(?:ERR_|RPC_|HTTP_|ECONN|ETIMEDOUT|ENOENT|EEXIST|EACCES|EPERM|ECANCELED|ABORT_)[A-Z0-9_-]{0,32}$/.test(code)||Number.isSafeInteger(code)&&code>=-2147483648&&code<=2147483647)node.code=code;
  const capturePhase=object?own(value,'capturePhase'):undefined;if(capturePhase!==undefined)node.phase=phaseName(capturePhase);
  const cause=object?own(value,'cause'):undefined;if(cause!==undefined)node.cause=visit(cause,depth+1);
  const errors=object?own(value,'errors'):undefined,length=errors&&own(errors,'length');if(Array.isArray(errors)&&Number.isSafeInteger(length)){node.errors=[];if(length>8)result.truncated=true;for(let i=0;i<Math.min(8,length);i++){const entry=own(errors,String(i));if(entry!==undefined)node.errors.push(visit(entry,depth+1));}}
  return id;
 }
 visit(error,0);return result;
}
