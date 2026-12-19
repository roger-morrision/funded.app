import { metricSelector, numericAccentSelector } from './metric-selectors.js';
import { METRIC_COLORS as colors, METRIC_ROLE_SELECTORS, fallbackRole, isMetricNumber, metricTone, roleFromLabel } from './metric-roles.js';

export { metricTone } from './metric-roles.js';

// Every metric number gets a colour from what it means (docs/metric-colors.md):
// fixed figures by selector, others by their label, the rest by what the value is.
const GROUP = 'article, li, tr, dl > div, .home-kpi-card, .your-home-stat, .scanner-metric, .proof-total, [class*="card"], [class*="stat"], [class*="kpi"]';
const LABEL = 'h2, h3, h4, dt, span, small, p, label, div, th';
function plainLabel(element, value) {
  if (!element || element === value || element.contains(value)) return '';
  const text = element.textContent.trim();
  return text && text.length <= 48 && !/\d/.test(text) ? text : '';
}
function metricLabel(value) {
  const column = value.closest?.('td');
  if (column) {
    const index = [...column.parentElement.children].indexOf(column);
    return column.closest('table')?.querySelector(`thead th:nth-child(${index + 1})`)?.textContent || '';
  }
  const previous = plainLabel(value.previousElementSibling, value);
  if (previous) return previous;
  const first = plainLabel(value.parentElement?.firstElementChild, value);
  if (first) return first;
  // Cards often put the label beside a wrapper around the figure.
  const group = value.parentElement?.closest(GROUP);
  if (!group) return '';
  for (const element of group.querySelectorAll(LABEL)) {
    if (element.children.length > 1) continue;
    const text = plainLabel(element, value);
    if (text) return text;
  }
  return '';
}
export function metricRole(value) {
  for (const [role, selector] of METRIC_ROLE_SELECTORS) if (value.matches?.(selector)) return role;
  return roleFromLabel(metricLabel(value), value.textContent);
}
// The page's own colours win for generic places: only plain text-coloured figures change.
function isPlainColor(value) {
  const parts = getComputedStyle(value).color.match(/[\d.]+/g)?.map(Number) || [];
  const [r, g, b] = getComputedStyle(value).color.startsWith('color(') ? parts.slice(0, 3).map(part => part * 255) : parts;
  return r > 200 && g > 200 && b > 200 && Math.max(r, g, b) - Math.min(r, g, b) < 48;
}
const SKIP = 'button, a, input, select, textarea, label, nav, h1, h2, [data-metric-accent-off]';

export function mountMetricAccents(root = document.body) {
  if (!root || root.dataset.metricAccentsReady) return;
  root.dataset.metricAccentsReady = 'true';
  const update = value => {
    const text = value.textContent.trim();
    const generic = !value.matches(metricSelector);
    if (generic) {
      if (value.closest(SKIP) || value.querySelector('strong, b, td, dd')) return;
      if (!value.dataset.metricAccent && (!isMetricNumber(text) || !isPlainColor(value))) return;
      if (value.dataset.metricAccent && !isMetricNumber(text) && /\d/.test(text)) {
        delete value.dataset.metricAccent; value.style.removeProperty('color'); return;
      }
    }
    const trend = value.closest('.is-negative,.negative') ? 'negative' : value.closest('.is-positive,.positive') ? 'positive' : '';
    let tone = metricTone(text, 0, trend);
    // Each kind of figure keeps one colour everywhere, so a row of stats reads at a glance.
    if (tone === 'neutral') tone = metricRole(value) || fallbackRole(text);
    if (value.dataset.metricAccent !== tone) {
      value.dataset.metricAccent = tone;
      // Inline color bridges legacy page-specific selectors without more !important rules.
      value.style.color = colors[tone];
    }
  };
  const selector = `${metricSelector},${numericAccentSelector}`;
  const scan = node => {
    if (node.nodeType !== 1 || !root.contains(node)) return;
    const value = node.closest(selector);
    if (value) update(value);
    node.querySelectorAll(selector).forEach(update);
  };
  root.querySelectorAll(selector).forEach(update);
  // Only inspect changed subtrees; no polling or whole-page scans on live price updates.
  new MutationObserver(records => {
    const changed = new Set();
    for (const record of records) {
      if (record.type === 'childList') {
        changed.add(record.target);
      } else changed.add(record.target.nodeType === 3 ? record.target.parentElement : record.target);
    }
    for (const node of changed) {
      if (node && ![...changed].some(parent => parent !== node && parent?.contains(node))) scan(node);
    }
  }).observe(root, {subtree:true, childList:true, characterData:true, attributes:true, attributeFilter:['class','data-state','open','hidden']});
}
