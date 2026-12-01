import { escapeHtml } from './display.js';

const HANDLE = /^@[A-Za-z0-9_]{1,15}$/;

// The owner supplies the known X identity; never infer identities from page text.
export function xHandleTextMarkup(text, handle) {
  text = String(text ?? '');
  if (typeof handle !== 'string' || !HANDLE.test(handle)) return escapeHtml(text);
  const parts = [];
  let cursor = 0, index;
  while ((index = text.indexOf(handle, cursor)) !== -1) {
    parts.push(escapeHtml(text.slice(cursor, index)));
    const complete = !/[A-Za-z0-9_@]/.test(text[index - 1] || '')
      && !/[A-Za-z0-9_]/.test(text[index + handle.length] || '');
    parts.push(complete ? `<span class="x-handle">${escapeHtml(handle)}</span>` : escapeHtml(handle));
    cursor = index + handle.length;
  }
  return parts.join('') + escapeHtml(text.slice(cursor));
}

export function xHandleMarkup(handle) {
  return xHandleTextMarkup(handle, handle);
}

export function setXHandleText(node, text, handle) {
  if (!node) return;
  // Only renderer-owned text containers, never a global rewrite of user content.
  node.innerHTML = xHandleTextMarkup(text, handle);
}
