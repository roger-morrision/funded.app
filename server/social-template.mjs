// The app shell has generic preview tags for root invite links. Route pages
// replace them with verified token or creator metadata before serving HTML.
export function withoutDefaultSocialTags(template) {
  return template
    .replace(/^\s*<meta property="og:(?:type|title|description)"[^\n]*\r?\n/gm, '')
    .replace(/^\s*<meta name="twitter:card"[^\n]*\r?\n/gm, '');
}

// Removes the shell's default preview image tags, for pages that bring their own image.
export function withoutDefaultSocialImage(template) {
  return template.replace(/^\s*<meta (?:property="og:image(?::[a-z]+)?"|name="twitter:image")[^\n]*\r?\n/gm, '');
}

const MAIN_SITE = 'richpad.fun';
// funded.vip's own 1200x630 banner (public/og-image-funded.png); richpad.fun keeps og-image.png.
export const OTHER_SITE_BANNER = '/og-image-funded.png';
// The origin of a deployment that is not richpad.fun (null on richpad.fun and local hosts).
export function otherSiteOrigin(publicOrigin = process.env.PUBLIC_APP_URL) {
  let url;
  try { url = new URL(publicOrigin); } catch { return null; }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
  const host = url.hostname.toLowerCase();
  return host === MAIN_SITE || host === 'localhost' || host === '127.0.0.1' ? null : url;
}
// The shared shell names richpad.fun and its banner URL. Another deployment (funded.vip)
// serves its own banner and name in preview tags, so link cards (X, Telegram) load an
// image from the host that was shared. On richpad.fun itself this returns the page as is.
export function withSiteSocialOrigin(html, publicOrigin = process.env.PUBLIC_APP_URL) {
  const url = otherSiteOrigin(publicOrigin);
  if (!url) return html;
  const host = url.hostname.toLowerCase();
  const rename = text => text.split(`https://${MAIN_SITE}/og-image.png`).join(`${url.origin}${OTHER_SITE_BANNER}`)
    .split(`https://${MAIN_SITE}/`).join(`${url.origin}/`).split(MAIN_SITE).join(host);
  return html
    .replace(/<meta (?:property="og:[a-z:_]+"|name="(?:twitter:[a-z:_]+|description)") content="[^"]*"/g, rename)
    .replace(/<title>[^<]*<\/title>/, rename);
}
