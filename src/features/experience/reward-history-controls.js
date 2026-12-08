import { mountMobileFilterDrawer } from '../shared/mobile-filter-drawer.js';
import { mountFilterChips } from '../shared/filter-toolbar.js';
export function mountRewardHistoryControls(root, onChange) {
  const toolbar = document.createElement('div'); toolbar.className = 'history-refine';
  toolbar.innerHTML = '<label>Search activity<input type="search" data-history-query placeholder="Token, wallet or transaction" autocomplete="off"></label><label>From (UTC)<input type="date" data-history-from></label><label>To (UTC)<input type="date" data-history-to></label><label>Sort<select data-history-sort><option value="newest">Newest first</option><option value="oldest">Oldest first</option></select></label><button type="button" data-history-reset>Clear filters</button>';
  root.querySelector('.financial-toolbar').after(toolbar);
  const type=document.createElement('label');type.innerHTML='Reward type<select data-history-type><option value="all">All reward types</option><option value="holder">Coin holder payouts</option></select>';toolbar.append(type);
  const controls = Object.fromEntries(['query','from','to','sort','type'].map(key => [key, toolbar.querySelector(`[data-history-${key}]`)]));
  const error = document.createElement('p'); error.className = 'history-range-error';error.id='reward-history-range-error'; error.setAttribute('role', 'status'); toolbar.after(error);
  for(const key of ['from','to'])controls[key].setAttribute('aria-describedby',error.id);
  const status=root.querySelector('[data-flow-filter]');
  const resetValues = () => { for (const [key, control] of Object.entries(controls)) control.value = key === 'sort' ? 'newest' : key==='type'?'all':'';status.value='all'; };
  const reset=()=>{resetValues();onChange();};
  const syncChips = mountFilterChips(toolbar, [
    {control:controls.query,label:'Search'}, {control:controls.from,label:'From'}, {control:controls.to,label:'To'},
    {control:controls.sort,label:'Sort',empty:'newest'},
    {control:status,label:'Status',empty:'all'},
    {control:controls.type,label:'Reward type',empty:'all'},
  ], {reset});
  toolbar.addEventListener('input', event => { if (!event.isComposing) onChange(); });
  toolbar.addEventListener('compositionend', onChange);
  toolbar.addEventListener('change', onChange);
  toolbar.querySelector('[data-history-reset]').addEventListener('click', reset);
  const note=document.createElement('small');note.textContent='Date filters use UTC and exclude actions without a recorded date.';toolbar.append(note);
  const chips=toolbar.nextElementSibling;
  const advanced=document.createElement('details');advanced.className='history-advanced';
  const summary=document.createElement('summary');summary.textContent='Filters and sorting';
  const fields=document.createElement('div');fields.className='history-advanced-fields';
  const items=[controls.type.closest('label'),status.closest('label'),controls.from.closest('label'),controls.to.closest('label'),controls.sort.closest('label'),toolbar.querySelector('[data-history-reset]'),note,error];
  fields.append(...items);advanced.append(summary,fields);toolbar.append(advanced);
  const drawer=mountMobileFilterDrawer(toolbar,{title:'Reward activity filters',items,fields:[{control:controls.type,empty:'all'},{control:controls.from},{control:controls.to},{control:controls.sort,empty:'newest'},{control:status,empty:'all'}]});
  const sync=()=>{syncChips();drawer.sync();};
  return { reset, sync, selectType(value) {resetValues();controls.type.value=value;onChange();}, setVisible(visible) {drawer.setVisible(visible);toolbar.hidden=!visible;error.hidden=!visible||!error.textContent;chips.hidden=!visible||!chips.childElementCount;}, values() {
    const values = Object.fromEntries(Object.entries(controls).map(([key, control]) => [key, control.value]));
    const invalid = Boolean(values.from && values.to && values.from > values.to);
    error.hidden = !invalid; error.textContent = invalid ? 'End date must be on or after start date.' : '';
    for (const key of ['from','to']) controls[key].setAttribute('aria-invalid', String(invalid));
    return values;
  } };
}
