import { escapeHtml } from './display.js';

const HANDLE = /^@[A-Za-z0-9_]{1,15}$/;

export function xProfileHref(handle) {
  return typeof handle === 'string' && HANDLE.test(handle) ? `https://x.com/${handle.slice(1)}` : null;
}

// The owner supplies the known X identity; never infer identities from page text.
export function xHandleTextMarkup(text, handle, { linked = true } = {}) {
  text = String(text ?? '');
  if (typeof handle !== 'string' || !HANDLE.test(handle)) return escapeHtml(text);
  const parts = [];
  let cursor = 0, index;
  while ((index = text.indexOf(handle, cursor)) !== -1) {
    parts.push(escapeHtml(text.slice(cursor, index)));
    const complete = !/[A-Za-z0-9_@]/.test(text[index - 1] || '')
      && !/[A-Za-z0-9_]/.test(text[index + handle.length] || '');
    const identity = linked
      ? `<a class="x-handle" href="${xProfileHref(handle)}" target="_blank" rel="noopener noreferrer" aria-label="Open ${escapeHtml(handle)} on X (opens in a new tab)">${escapeHtml(handle)}</a>`
      : `<span class="x-handle">${escapeHtml(handle)}</span>`;
    parts.push(complete ? identity : escapeHtml(handle));
    cursor = index + handle.length;
  }
  return parts.join('') + escapeHtml(text.slice(cursor));
}

export function xHandleMarkup(handle, options) {
  return xHandleTextMarkup(handle, handle, options);
}

export function setXHandleText(node, text, handle) {
  if (!node) return;
  // Only renderer-owned text containers, never a global rewrite of user content.
  const link = node.closest('a');
  if (link && xProfileHref(handle)) {
    link.classList.add('x-handle-link');
    link.href = xProfileHref(handle);
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
  }
  node.innerHTML = xHandleTextMarkup(text, handle, { linked: !link });
}
