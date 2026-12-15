import assert from 'node:assert/strict';
import {request} from 'node:https';
import {rootCertificates,checkServerIdentity} from 'node:tls';
const roots=Object.freeze([...rootCertificates]),limit=32768;
const unavailable=()=>new Error('Authenticated agency provider readback is unavailable.');

// This returns ordinary observations, never a private delivery proof. There is
// no URL, fetch, TLS, proxy, deadline or response-size override surface.
export async function readAgencyProviderJSON({token,resource}){
  assert(typeof token==='string'&&token.length>=32&&token.length<=4096&&!/\s/.test(token),'Private provider read credential required.');
  assert(resource==='account'||typeof resource==='string'&&/^[1-9]\d{0,19}$/.test(resource),'Fixed provider read resource required.');
  const path=resource==='account'?'/2/users/me':`/2/tweets/${resource}?tweet.fields=author_id,created_at,entities`;
  return new Promise((resolve,reject)=>{
    let settled=false,response;
    const finish=(error,value)=>{if(settled)return;settled=true;clearTimeout(timer);if(error){response?.destroy();req.destroy();reject(unavailable());}else resolve(value);};
    const req=request({protocol:'https:',hostname:'api.x.com',port:443,servername:'api.x.com',path,method:'GET',agent:false,
      ca:[...roots],rejectUnauthorized:true,checkServerIdentity,minVersion:'TLSv1.2',maxHeaderSize:16384,
      headers:{authorization:`Bearer ${token}`,accept:'application/json','accept-encoding':'identity'}},res=>{
      response=res;
      const type=res.headers['content-type'],length=res.headers['content-length'],encoding=res.headers['content-encoding'];
      if(res.statusCode!==200||typeof type!=='string'||!/^application\/json(?:\s*;|$)/i.test(type)
        ||encoding!==undefined&&encoding!=='identity'||length!==undefined&&(typeof length!=='string'||!/^\d+$/.test(length)||Number(length)>limit))return finish(unavailable());
      const chunks=[];let size=0;
      res.on('data',chunk=>{size+=chunk.length;if(size>limit)return finish(unavailable());chunks.push(Buffer.from(chunk));});
      res.once('end',()=>{if(settled)return;try{assert(res.complete===true&&(!length||size===Number(length)));finish(null,JSON.parse(Buffer.concat(chunks).toString('utf8')));}catch{finish(unavailable());}});
      res.once('error',()=>finish(unavailable()));res.once('aborted',()=>finish(unavailable()));
      res.once('close',()=>{if(!settled)finish(unavailable());});
    });
    const timer=setTimeout(()=>finish(unavailable()),15000);
    req.once('error',()=>finish(unavailable()));req.end();
  });
}
