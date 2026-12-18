import {hasRegisteredLaunchAuthorization} from '../atomic-launch-authorization.js';
import { withoutDefaultSocialImage, withoutDefaultSocialTags } from './social-template.mjs';
const escape=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
export function tokenSocialModel(launch, metadata, mint, cluster, publicOrigin='', indexed=null) {
  const verified=Boolean(launch?.mint===mint&&launch.cluster===cluster&&launch.onchainVerified===true&&hasRegisteredLaunchAuthorization(launch)&&launch.name&&launch.symbol);
  // Tokens outside the launch registry (any DEX or launchpad) get a neutral title the
  // client replaces with the indexed name once market data loads.
  let siteOrigin=null;try{const url=new URL(publicOrigin);if(['http:','https:'].includes(url.protocol)&&!url.username&&!url.password)siteOrigin=url.origin;}catch{}
  // Indexed name and symbol (any DEX token) make the preview readable.
  const indexedName=String(indexed?.name||'').trim().slice(0,32),indexedSymbol=String(indexed?.symbol||'').trim().slice(0,12);
  const label=indexedName?`${indexedName}${indexedSymbol?` ($${indexedSymbol})`:''}`:`Token ${String(mint).slice(0,4)}…${String(mint).slice(-4)}`;
  if(!verified)return {available:false,title:`${label} | richpad.fun`,description:'Live chart, trades, holders and calls on richpad.fun. Not an endorsement. Tokens can lose all value.',canonical:null,
    image:null,logo:siteOrigin&&cluster!=='devnet'?`${siteOrigin}/api/tokens/${mint}/logo`:null};
  const signed=metadata?.mint===mint&&metadata.creatorWallet===launch.creatorWallet&&metadata.name===launch.name&&metadata.symbol===launch.symbol;
  const purpose=signed?String(metadata.tagline||metadata.description||'').slice(0,160):'';
  let origin=null;try{const url=new URL(publicOrigin);if(['http:','https:'].includes(url.protocol)&&!url.username&&!url.password)origin=url.origin;}catch{}
  return {available:true,title:`${String(launch.name).slice(0,32)} (${String(launch.symbol).slice(0,10)}) | richpad.fun`,
    description: [purpose, 'Review the canonical mint and fee policy. Not an endorsement. Tokens can lose all value.'].filter(Boolean).join(' '),
    canonical:origin?`${origin}/token/${mint}`:null,image:origin&&signed&&metadata.imageSha256&&cluster==='devnet'?`${origin}/devnet-images/${mint}`:null};
}
export function tokenPageHtml(template, launch, metadata, mint, cluster, publicOrigin=process.env.PUBLIC_APP_URL, shareSearch='', indexed=null) {
  const model=tokenSocialModel(launch,metadata,mint,cluster,publicOrigin,indexed);
  const socialUrl=model.canonical?new URL(model.canonical):null;
  if(socialUrl){
    const shared=new URLSearchParams(shareSearch);
    const ref=String(shared.get('ref')||'').toUpperCase(),src=String(shared.get('src')||'').toLowerCase();
    const buy=String(shared.get('buy')||''),sell=String(shared.get('sell')||'');
    if(/^FND-[A-Z0-9]{8,16}$/.test(ref))socialUrl.searchParams.set('ref',ref);
    if(/^(x|telegram|whatsapp|facebook|linkedin|reddit|social|community|creator)$/.test(src))socialUrl.searchParams.set('src',src);
    if(/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(buy)&&/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(sell)){
      socialUrl.searchParams.set('buy',buy);socialUrl.searchParams.set('sell',sell);
    }
  }
  const logoTags=!model.image&&model.logo?`<meta property="og:image" content="${escape(model.logo)}" /><meta name="twitter:image" content="${escape(model.logo)}" />`:'';
  // A page with its own image drops the shell's banner tags: X reads twitter:image first.
  if(logoTags||model.image)template=withoutDefaultSocialImage(template);
  const tags=`${logoTags}<meta property="og:type" content="website" /><meta property="og:title" content="${escape(model.title)}" /><meta property="og:description" content="${escape(model.description)}" /><meta name="twitter:card" content="${model.image||logoTags?'summary':'summary_large_image'}" />${model.canonical?`<link rel="canonical" href="${escape(model.canonical)}" /><meta property="og:url" content="${escape(socialUrl)}" />`:''}${model.image?`<meta property="og:image" content="${escape(model.image)}" /><meta property="og:image:alt" content="Token image signed by the launcher; not an endorsement" /><meta name="twitter:image" content="${escape(model.image)}" />`:''}${model.available?'':'<meta name="robots" content="noindex" />'}`;
  return withoutDefaultSocialTags(template).replace(/<title>[^<]*<\/title>/,`<title>${escape(model.title)}</title>`)
    .replace(/<meta name="description" content="[^"]*"\s*\/?>/,`<meta name="description" content="${escape(model.description)}" />`).replace('</head>',`${tags}</head>`);
}
