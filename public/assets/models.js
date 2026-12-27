/* Model Compass interactive comparison table, Pareto chart, and detail drawer. */

var tipEl = document.getElementById('tip');
function positionTip(target, text) {
  if (!tipEl || !target) return;
  tipEl.textContent = text;
  tipEl.style.display = 'block';
  var r = target.getBoundingClientRect();
  var tipW = Math.min(280, window.innerWidth - 16);
  tipEl.style.width = tipW + 'px';
  var left = Math.max(8, Math.min(r.left + r.width / 2 - tipW / 2, window.innerWidth - tipW - 8));
  tipEl.style.left = left + 'px';
  var top = r.top - tipEl.offsetHeight - 8;
  if (top < 8) top = r.bottom + 8;
  tipEl.style.top = top + 'px';
}
function hideTip() {
  if (tipEl) tipEl.style.display = 'none';
}

document.querySelectorAll('th[data-tip]').forEach(function (th) {
  function showTip() { positionTip(th, th.dataset.tip); }
  th.addEventListener('mouseenter', showTip);
  th.addEventListener('mouseleave', hideTip);
  th.addEventListener('click', showTip);
});

document.addEventListener('touchstart', function (e) {
  if (tipEl && !e.target.closest('th[data-tip]')) hideTip();
}, {passive: true});

var filtersSidebar = document.getElementById('filters-sidebar');
var filtersToggle = document.getElementById('filters-toggle');
var filtersHeader = document.querySelector('.filters-header');
if (filtersSidebar && (filtersHeader || filtersToggle)) {
  var targetEl = filtersHeader || filtersToggle;
  targetEl.addEventListener('click', function (e) {
    if (e.target.closest('#reset')) return;
    var isOpen = filtersSidebar.classList.toggle('open');
    if (filtersToggle) filtersToggle.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
  });
}

var tbody = document.querySelector('#t tbody');
var q = document.getElementById('q');
var fromI = document.getElementById('from');
var filterCountBadge = document.getElementById('filter-count-badge');
var filterRows = document.querySelectorAll('.filter-row[data-stat]');
var toggleOwBtn = document.getElementById('toggle-ow');
var toggleV5Btn = document.getElementById('toggle-v5');
var paretoToggleBtn = document.getElementById('pareto-toggle');
var paretoPanel = document.getElementById('pareto-panel');
var paretoXSel = document.getElementById('pareto-x');
var paretoYSel = document.getElementById('pareto-y');
var paretoLogCb = document.getElementById('pareto-log');
var paretoCanvas = document.getElementById('pareto-canvas');

var modelsBySlug = Object.create(null);
var allModels = [];
var historyTrendsCache = null;
var activeView = 'overview';
var filterOpenWeights = false;
var filterV5Only = false;
var sortI = 8;
var sortAsc = false;
var cmpActive = false;

/* Column views (indices match public/index.html <th> order) */
var ALL_TOGGLEABLE_COLS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23];
var VIEW_HIDDEN_COLS = {
  overview: [12, 14, 15, 16, 17, 18, 21, 22],
  coding: [3, 4, 5, 12, 14, 15, 16, 17, 18, 20, 22],
  domain: [3, 4, 5, 6, 7, 9, 10, 11, 19, 20, 21, 22],
  speed: [3, 4, 5, 10, 11, 12, 13, 14, 15, 16, 17, 18]
};
var COL_STORAGE_KEY = 'mc-hidden-cols-v2';

function getHiddenCols() {
  try {
    var saved = localStorage.getItem(COL_STORAGE_KEY);
    if (saved !== null) {
      var parsed = JSON.parse(saved);
      if (Array.isArray(parsed)) return new Set(parsed.map(Number));
    }
  } catch (_) {}
  return new Set(VIEW_HIDDEN_COLS.overview);
}

function saveHiddenCols(hiddenSet) {
  try {
    localStorage.setItem(COL_STORAGE_KEY, JSON.stringify(Array.from(hiddenSet)));
  } catch (_) {}
}

var colBtn = document.getElementById('col-btn');
var colMenu = document.getElementById('col-menu');
var colBtnLabel = document.getElementById('col-btn-label');
var colAllCb = document.getElementById('col-all');
var colCbs = document.querySelectorAll('.col-cb');

function applyColumnVisibility() {
  var hiddenSet = getHiddenCols();
  colCbs.forEach(function (cb) {
    cb.checked = !hiddenSet.has(Number(cb.dataset.colIdx));
  });
  if (colAllCb) colAllCb.checked = hiddenSet.size === 0;
  if (colBtnLabel) {
    var vis = colCbs.length - hiddenSet.size;
    colBtnLabel.textContent = hiddenSet.size > 0 ? ('Columns (' + vis + '/' + colCbs.length + ')') : 'Columns';
  }
  var tableEl = document.getElementById('t');
  if (!tableEl) return;
  tableEl.querySelectorAll('tr').forEach(function (tr) {
    for (var i = 0; i < tr.children.length; i++) {
      var isHidden = hiddenSet.has(i);
      tr.children[i].classList.toggle('col-hidden', isHidden);
      tr.children[i].hidden = isHidden;
    }
  });
}

function setView(viewName, skipHash) {
  if (!Object.hasOwn(VIEW_HIDDEN_COLS,viewName)) viewName = 'overview';
  activeView = viewName;
  saveHiddenCols(new Set(VIEW_HIDDEN_COLS[viewName]));
  applyColumnVisibility();
  document.querySelectorAll('.view-tab').forEach(function (tab) {
    var active = tab.dataset.view === viewName;
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  if (!skipHash) updateHash();
}

document.querySelectorAll('.view-tab').forEach(function (tab) {
  tab.addEventListener('click', function () {
    setView(tab.dataset.view);
  });
});

if (colBtn && colMenu) {
  colBtn.addEventListener('click', function (e) {
    e.stopPropagation();
    var isOpen = !colMenu.hidden;
    colMenu.hidden = isOpen;
    colBtn.parentElement.classList.toggle('open', !isOpen);
    colBtn.setAttribute('aria-expanded', String(!isOpen));
  });
  document.addEventListener('click', function (e) {
    if (!colMenu.contains(e.target) && !colBtn.contains(e.target)) {
      colMenu.hidden = true;
      colBtn.parentElement.classList.remove('open');
      colBtn.setAttribute('aria-expanded', 'false');
    }
  });
  if (colAllCb) {
    colAllCb.addEventListener('change', function () {
      saveHiddenCols(colAllCb.checked ? new Set() : new Set(VIEW_HIDDEN_COLS.overview));
      applyColumnVisibility();
    });
  }
  colCbs.forEach(function (cb) {
    cb.addEventListener('change', function () {
      var hiddenSet = getHiddenCols();
      var idx = Number(cb.dataset.colIdx);
      if (cb.checked) hiddenSet.delete(idx);
      else hiddenSet.add(idx);
      saveHiddenCols(hiddenSet);
      applyColumnVisibility();
    });
  });
}

/* Multi-select Creator Dropdown */
var creatorBtn = document.getElementById('creator-btn');
var creatorMenu = document.getElementById('creator-menu');
var creatorBtnLabel = document.getElementById('creator-btn-label');
var creatorAllCb = document.getElementById('creator-all');
var creatorCbs = document.querySelectorAll('.creator-cb');

if (creatorBtn && creatorMenu) {
  creatorBtn.addEventListener('click', function (e) {
    e.stopPropagation();
    var isOpen = !creatorMenu.hidden;
    creatorMenu.hidden = isOpen;
    creatorBtn.parentElement.classList.toggle('open', !isOpen);
  });
  document.addEventListener('click', function (e) {
    if (!creatorMenu.contains(e.target) && !creatorBtn.contains(e.target)) {
      creatorMenu.hidden = true;
      creatorBtn.parentElement.classList.remove('open');
    }
  });
  if (creatorAllCb) {
    creatorAllCb.addEventListener('change', function () {
      if (creatorAllCb.checked) {
        creatorCbs.forEach(function (cb) { cb.checked = false; });
      } else if (!Array.from(creatorCbs).some(function (cb) { return cb.checked; })) {
        creatorAllCb.checked = true;
      }
      updateCreatorBtnLabel();
      applyFilter();
    });
  }
  creatorMenu.addEventListener('change', function (e) {
    if (!e.target.matches('.creator-cb')) return;
    creatorAllCb.checked = !creatorMenu.querySelector('.creator-cb:checked');
    updateCreatorBtnLabel();
    applyFilter();
  });
}

function getSelectedCreators() {
  if (creatorAllCb && creatorAllCb.checked) return new Set();
  var selected = new Set();
  creatorCbs.forEach(function (cb) { if (cb.checked) selected.add(cb.value); });
  return selected;
}

function updateCreatorBtnLabel() {
  if (!creatorBtnLabel) return;
  var selected = getSelectedCreators();
  if (selected.size === 0) creatorBtnLabel.textContent = 'All Creators';
  else if (selected.size === 1) creatorBtnLabel.textContent = Array.from(selected)[0];
  else if (selected.size <= 2) creatorBtnLabel.textContent = Array.from(selected).join(', ');
  else creatorBtnLabel.textContent = selected.size + ' Creators';
}

/* Quick filter toggles */
if (toggleOwBtn) {
  toggleOwBtn.addEventListener('click', function () {
    filterOpenWeights = !filterOpenWeights;
    toggleOwBtn.classList.toggle('active', filterOpenWeights);
    toggleOwBtn.setAttribute('aria-pressed', String(filterOpenWeights));
    applyFilter();
  });
}
if (toggleV5Btn) {
  toggleV5Btn.addEventListener('click', function () {
    filterV5Only = !filterV5Only;
    toggleV5Btn.classList.toggle('active', filterV5Only);
    toggleV5Btn.setAttribute('aria-pressed', String(filterV5Only));
    applyFilter();
  });
}
if (paretoToggleBtn && paretoPanel) {
  paretoToggleBtn.addEventListener('click', function () {
    var opening = paretoPanel.hidden;
    paretoPanel.hidden = !opening;
    paretoToggleBtn.classList.toggle('active', opening);
    paretoToggleBtn.setAttribute('aria-expanded', String(opening));
    if (opening) renderParetoChart();
  });
}
[paretoXSel, paretoYSel, paretoLogCb].forEach(function (el) {
  if (el) el.addEventListener('change', function () {
    if (paretoPanel && !paretoPanel.hidden) renderParetoChart();
  });
});

/* Compare mode */
var cmpBar = document.getElementById('compare-bar');
var cmpCount = document.getElementById('cmp-count');
var cmpGo = document.getElementById('cmp-go');
var cmpCopyMd = document.getElementById('cmp-copy-md');
var cmpSaveCsv = document.getElementById('cmp-save-csv');
var cmpClear = document.getElementById('cmp-clear');
var checkAll = document.getElementById('check-all');

const el = id => document.getElementById(id);
const chosen = new Set();
let matches = [], page = 0, watching = false;
const stats = ['', '', '', '', 'in_$/M','out_$/M','blend_3to1_$/M','cache_hit_$/M','intelligence','cost_per_task','tb41','fc20','hle_d','engineering','strategy_and_ops','finance','economics','legal','healthcare','speed_tps','ttft_s','ttfa_s','context'];
function values(m) {
  const p = m.pricing_per_m_tokens, c = m.composite, b = m.benchmarks, f = m.performance;
  return [null,m.name,m.creator,m.released,p.input,p.output,p.blended_3_1,p.cache_hit,c.intelligence_index,
    m.cost_per_intelligence_task_usd.total,b.terminalbench_4_1,b.frontiercode_2_0,b.hle_diamond,
    c.engineering_index,c.strategy_and_ops_index,c.finance_index,c.economics_index,c.legal_index,
    c.healthcare_index,f.output_speed_tps,f.ttft_seconds_total,f.ttft_seconds_answer,m.context_tokens,m.slug];
}
function updateCmpCount() {
  cmpBar.classList.toggle('visible', chosen.size > 0);
  cmpGo.disabled = chosen.size < 2;
  const n = matches.filter(m => chosen.has(m.slug)).length;
  cmpCount.textContent = chosen.size + (n < chosen.size ? ' (' + (chosen.size-n) + ' hidden)' : '');
  checkAll.checked = n > 0 && n === matches.length;
  checkAll.indeterminate = n > 0 && n < matches.length;
}
function drawPage() {
  const total = Math.max(1, Math.ceil(matches.length / 50));
  page = Math.min(total - 1, Math.max(0,page));
  el('page').textContent = (page + 1) + ' / ' + total;
  el('prev').disabled = !page;
  el('next').disabled = page + 1 === total;
  tbody.innerHTML = matches.slice(page*50,page*50+50).map(buildRow).join('');
  tbody.querySelectorAll('input').forEach(cb => cb.checked = chosen.has(cb.closest('tr').dataset.slug));
  applyColumnVisibility();
  el('t').parentElement.scrollTop = 0;
}
el('prev').onclick = () => { page--; drawPage(); };
el('next').onclick = () => { page++; drawPage(); };

function getRanges() {
  var r = {};
  document.querySelectorAll('.num-filter').forEach(function (inp) {
    if (inp.value === '') return;
    var s = inp.dataset.stat, b = inp.dataset.bound;
    (r[s] = r[s] || {})[b] = parseFloat(inp.value);
  });
  return r;
}

function updateActiveFilterUI() {
  var ranges = getRanges();
  var activeStats = Object.keys(ranges);
  filterRows.forEach(function (fr) {
    fr.classList.toggle('has-filter', activeStats.indexOf(fr.dataset.stat) !== -1);
  });
  var extra = (filterOpenWeights ? 1 : 0) + (filterV5Only ? 1 : 0);
  var total = activeStats.length + extra;
  if (filterCountBadge) {
    filterCountBadge.textContent = total;
    filterCountBadge.classList.toggle('visible', total > 0);
  }
}

function applyFilter() {
  const query = q.value.trim().toLowerCase(), creators = getSelectedCreators();
  const bounds = Object.entries(getRanges()).map(([key,b]) => [stats.indexOf(key),b]);
  const pool = allModels.filter(m => {
    if (cmpActive) return chosen.has(m.slug);
    return (!watching || saved.has(m.slug)) && (!filterOpenWeights || m.is_open_weights)
      && (!filterV5Only || m.v[8] != null) && (!el('version').value || m.composite.intelligence_index_version === el('version').value)
      && (!creators.size || creators.has(m.creator)) && (!fromI.value || m.released >= fromI.value)
      && m.search.includes(query) && bounds.every(([i]) => m.v[i] != null);
  });
  matches = cmpActive ? pool : pool.filter(m => bounds.every(([i,b]) =>
    (b.min == null || m.v[i] >= b.min) && (b.max == null || m.v[i] <= b.max)));
  matches.sort(compareModels);
  page = 0;
  drawPage();
  updateCmpCount();
  el('table-count-n').textContent = matches.length;
  el('results').textContent = (matches.length ? '' : 'No matches. Reset filters or change your search. ') +
    (cmpActive ? 'Comparing selected models' : bounds.map(([i,b]) => el('t').tHead.rows[0].cells[i].querySelector('button').textContent + (b.min == null ? '' : ' ≥ ' + b.min) + (b.max == null ? '' : ' ≤ ' + b.max)).join(' · ') +
    (bounds.length ? ' · ' + pool.length + ' measured / ' + allModels.length + ' total' : '')) +
    (chosen.size > 15 ? ' · Selection exceeds 15-link limit. Export instead.' : '');
  updateActiveFilterUI();
  renderGuide();
  if (!paretoPanel.hidden) renderParetoChart();
  updateHash();
}

function compareModels(a,b) {
  const x = a.v[sortI], y = b.v[sortI];
  if (x == null || y == null) return Number(x == null) - Number(y == null);
  return (sortAsc ? 1 : -1) * (typeof x === 'string' ? x.localeCompare(y) : x - y);
}

[q, fromI].forEach(function (el) {
  if (el) el.addEventListener('input', applyFilter);
});
document.querySelectorAll('.num-filter').forEach(function (el) {
  el.addEventListener('input', applyFilter);
});

document.getElementById('reset').addEventListener('click', function () {
  resetAllFilterInputs();
  applyFilter();
});

/* Presets */
var presetConfigs = [
  {id: 'best-overall', view: 'overview', filters: {intelligence: {min: 50}, speed_tps: {min: 50}}, sortStat: 'intelligence', sortLabel: 'Intelligence', sortAsc: false},
  {id: 'best-value', view: 'overview', filters: {cost_per_task: {max: 1.0}, intelligence: {min: 35}}, sortStat: 'intelligence', sortLabel: 'Intelligence', sortAsc: false},
  {id: 'coding', view: 'coding', filters: {tb41: {min: 50}}, sortStat: 'tb41', sortLabel: 'TB 4.1 %', sortAsc: false},
  {id: 'coding-value', view: 'coding', filters: {tb41: {min: 45}, cost_per_task: {max: 1.25}}, sortStat: 'cost_per_task', sortLabel: 'Cost/Task', sortAsc: true},
  {id: 'reasoning', view: 'domain', filters: {hle_d: {min: 40}}, sortStat: 'hle_d', sortLabel: 'HLE-D %', sortAsc: false},
  {id: 'cheapest', view: 'coding', filters: {'blend_3to1_$/M': {min: 0.01, max: 0.5}, intelligence: {min: 30}}, sortStat: 'blend_3to1_$/M', sortLabel: 'Blended', sortAsc: true},
  {id: 'agentic', view: 'coding', filters: {tb41: {min: 55}, fc20: {min: 30}}, sortStat: 'tb41', sortLabel: 'TB 4.1 %', sortAsc: false}
];

function sortByColumn(colIdx, asc) {
  var th = document.querySelector('#t thead th[data-i="' + colIdx + '"]');
  if (!th) return;
  sortI = colIdx;
  sortAsc = asc;
  document.querySelectorAll('th').forEach(h => h.removeAttribute('aria-sort'));
  th.setAttribute('aria-sort', asc ? 'ascending' : 'descending');
  document.querySelectorAll('th').forEach(function (h) {
    h.classList.remove('sorted');
    var arrow = h.querySelector('.sort-arrow');
    if (arrow) arrow.remove();
  });
  th.classList.add('sorted');
  var sortStateEl = document.getElementById('table-sort-state');
  var labelText = th.textContent.replace(/[\u2191\u2193]/g, '').trim();
  if (sortStateEl) {
    sortStateEl.textContent = '';
    sortStateEl.appendChild(document.createTextNode('Sorted: '));
    var b = document.createElement('b');
    b.textContent = labelText;
    sortStateEl.appendChild(b);
    sortStateEl.appendChild(document.createTextNode(' ' + (asc ? '↑' : '↓')));
  }
  var arrow = document.createElement('span');
  arrow.className = 'sort-arrow';
  arrow.textContent = asc ? ' ↑' : ' ↓';
  th.appendChild(arrow);
}

function sortForPreset(cfg) {
  sortByColumn(stats.indexOf(cfg.sortStat), cfg.sortAsc);
}

document.querySelectorAll('.preset-btn').forEach(function (btn) {
  btn.addEventListener('click', function () {
    var pid = btn.dataset.preset;
    document.querySelectorAll('.num-filter').forEach(function (i) { i.value = ''; });
    if (q) q.value = '';
    cmpActive = false;

    if (btn.classList.contains('active')) {
      btn.classList.remove('active');
      btn.setAttribute('aria-pressed', 'false');
      applyFilter();
      return;
    }

    document.querySelectorAll('.preset-btn').forEach(function (b) {
      b.classList.remove('active');
      b.setAttribute('aria-pressed', 'false');
    });
    btn.classList.add('active');
    btn.setAttribute('aria-pressed', 'true');

    var cfg = presetConfigs.find(function (p) { return p.id === pid; });
    if (cfg) {
      if (cfg.view) setView(cfg.view, true);
      Object.keys(cfg.filters).forEach(function (stat) {
        var bounds = cfg.filters[stat];
        document.querySelectorAll('.num-filter[data-stat="' + stat + '"]').forEach(function (inp) {
          if (bounds.min !== undefined && inp.dataset.bound === 'min') inp.value = bounds.min;
          if (bounds.max !== undefined && inp.dataset.bound === 'max') inp.value = bounds.max;
        });
      });
      sortForPreset(cfg);
    }
    applyFilter();
  });
});

/* Compare actions */
if (cmpGo) cmpGo.addEventListener('click', function () { cmpActive = true; applyFilter(); });

function selectedOrVisibleRows() {
  return chosen.size ? allModels.filter(m => chosen.has(m.slug)).sort(compareModels) : matches;
}

function visibleHeaderIndices() {
  var out = [];
  document.querySelectorAll('#t thead th').forEach(function (th, idx) {
    if (idx === 0 || th.hidden) return;
    out.push({idx: idx, label: th.textContent.replace(/[\u2191\u2193]/g, '').trim()});
  });
  return out;
}

if (cmpCopyMd) {
  cmpCopyMd.addEventListener('click', function () {
    var rows = selectedOrVisibleRows();
    var cols = visibleHeaderIndices();
    if (!rows.length || !cols.length) return;
    var lines = [
      '| ' + cols.map(function (c) { return c.label; }).join(' | ') + ' |',
      '| ' + cols.map(function (_, i) { return (i > 1 && i < cols.length - 1) ? '---:' : '---'; }).join(' | ') + ' |'
    ];
    rows.forEach(function (r) {
      lines.push('| ' + cols.map(function (c) {
        var txt = String(r.v[c.idx] ?? '').replaceAll('|', '\\|').replace(/[\r\n]/g, ' ');
        return (txt === '—' || txt === '-') ? '' : txt;
      }).join(' | ') + ' |');
    });
    if (!navigator.clipboard) { el('notice').textContent = 'Clipboard unavailable'; return; }
    navigator.clipboard.writeText(lines.join('\n')).then(function () {
      var orig = cmpCopyMd.textContent;
      cmpCopyMd.textContent = 'Copied!';
      setTimeout(function () { cmpCopyMd.textContent = orig; }, 1800);
    }).catch(function () { el('notice').textContent = 'Clipboard unavailable'; });
  });
}

if (cmpSaveCsv) {
  cmpSaveCsv.addEventListener('click', function () {
    var rows = selectedOrVisibleRows();
    var cols = visibleHeaderIndices();
    if (!rows.length || !cols.length) return;
    function escCsv(val) {
      var str = String(val == null ? '' : val).trim();
      if (str === '—' || str === '-') return '';
      if (/^[=+\-@\t\r]/.test(str)) str = "'" + str;
      if (/[",\n\r]/.test(str)) str = '"' + str.replace(/"/g, '""') + '"';
      return str;
    }
    cols.push({idx:24,label:'Index version'});
    var csvRows = [cols.map(function (c) { return escCsv(c.label); }).join(',')];
    rows.forEach(function (r) {
      csvRows.push(cols.map(function (c) {
        return escCsv(c.idx === 24 ? r.composite.intelligence_index_version : r.v[c.idx]);
      }).join(','));
    });
    var blob = new Blob([csvRows.join('\r\n')], {type: 'text/csv;charset=utf-8;'});
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'model-benchmarks-' + new Date().toISOString().split('T')[0] + '.csv';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { document.body.removeChild(a); URL.revokeObjectURL(url); }, 800);
    var orig = cmpSaveCsv.textContent;
    cmpSaveCsv.textContent = 'Saved!';
    setTimeout(function () { cmpSaveCsv.textContent = orig; }, 1800);
  });
}

if (cmpClear) {
  cmpClear.addEventListener('click', function () {
    cmpActive = false;
    chosen.clear();
    if (checkAll) checkAll.checked = false;
    updateCmpCount();
    applyFilter();
  });
}

/* Sorting */
document.querySelectorAll('th').forEach(function (th) {
  if (th.dataset.i === undefined || th.dataset.i === null) return;
  const button = document.createElement('button');
  button.textContent = th.textContent;
  button.onfocus = () => positionTip(th, th.dataset.tip);
  button.onblur = hideTip;
  th.replaceChildren(button);
  th.addEventListener('click', function () {
    document.querySelectorAll('.preset-btn').forEach(function (b) {
      b.classList.remove('active');
      b.setAttribute('aria-pressed', 'false');
    });
    var i = +th.dataset.i, t = th.dataset.t;
    var nextAsc = (sortI === i) ? !sortAsc : (t === 's');
    if (sortI !== i && t === 'd') nextAsc = false;
    sortByColumn(i, nextAsc);
    applyFilter();
  });
});

/* Shareable URL hash state */
function encodeHashState() {
  var params = new URLSearchParams();
  if (activeView && (activeView !== 'overview' || document.querySelector('.preset-btn.active'))) params.set('view', activeView);
  var activePresetBtn = document.querySelector('.preset-btn.active');
  if (activePresetBtn) params.set('preset', activePresetBtn.dataset.preset);
  if (q && q.value.trim()) params.set('q', q.value.trim());
  if (fromI && fromI.value) params.set('from', fromI.value);
  if (filterOpenWeights) params.set('ow', '1');
  if (filterV5Only) params.set('v5', '1');
  if (sortI !== 8 || sortAsc !== false) {
    params.set('sort', String(sortI));
    params.set('dir', sortAsc ? 'asc' : 'desc');
  }
  var selected = getSelectedCreators();
  if (selected.size > 0) params.set('creator', Array.from(selected).join(','));
  var checkedSlugs = Array.from(chosen);
  if (cmpActive && chosen.size <= 15) params.set('only','1');
  if (drawerSlug) params.set('model',drawerSlug);
  if (el('version').value) params.set('version',el('version').value);
  if (el('guide').open || cmpActive) {
    params.set('guide',el('guide').open ? '1' : '0');
    scenarioFields().forEach(x => params.set(x.id,x.type === 'checkbox' ? Number(x.checked) : x.value));
  }
  if (checkedSlugs.length > 0 && checkedSlugs.length <= 15) {
    params.set('compare', checkedSlugs.join(','));
  }
  document.querySelectorAll('.num-filter').forEach(function (inp) {
    if (inp.value !== '') params.set(inp.dataset.stat + '.' + inp.dataset.bound, inp.value);
  });
  return params.toString();
}

function updateHash() {
  var h = encodeHashState();
  history.replaceState(null, '', h ? ('#' + h) : (location.pathname + location.search));
}

function applyHashState() {
  var hash = location.hash.slice(1);
  if (!hash) { resetAllFilterInputs(); applyFilter(); return; }
  var params = new URLSearchParams(hash);
  if (Object.hasOwn(VIEW_HIDDEN_COLS,params.get('view'))) setView(params.get('view'), true);
  if (params.get('preset')) {
    var btn = Array.from(document.querySelectorAll('.preset-btn')).find(function (c) {
      return c.dataset.preset === params.get('preset');
    });
    if (btn) btn.click();
    if (params.has('view')) setView(params.get('view'),true);
  }
  if (params.get('q') && q) q.value = params.get('q');
  if (params.get('from') && fromI) fromI.value = params.get('from');
  if (params.get('ow') === '1') {
    filterOpenWeights = true;
    if (toggleOwBtn) { toggleOwBtn.classList.add('active'); toggleOwBtn.setAttribute('aria-pressed', 'true'); }
  }
  if (params.get('v5') === '1') {
    filterV5Only = true;
    if (toggleV5Btn) { toggleV5Btn.classList.add('active'); toggleV5Btn.setAttribute('aria-pressed', 'true'); }
  }
  if (params.get('creator')) {
    var setList = new Set(params.get('creator').split(','));
    creatorCbs.forEach(function (cb) { cb.checked = setList.has(cb.value); });
    if (creatorAllCb) creatorAllCb.checked = setList.size === 0;
    updateCreatorBtnLabel();
  }
  params.forEach(function (val, key) {
    if (['scope', 'creator', 'preset', 'q', 'from', 'ow', 'v5', 'view', 'sort', 'dir', 'compare'].indexOf(key) !== -1) return;
    var dot = key.lastIndexOf('.');
    if (dot < 0) return;
    var stat = key.slice(0, dot), bound = key.slice(dot + 1);
    document.querySelectorAll('.num-filter').forEach(function (inp) {
      if (inp.dataset.stat === stat && inp.dataset.bound === bound) inp.value = val;
    });
  });
  if (params.get('sort')) {
    var sIdx = Number(params.get('sort'));
    if (!isNaN(sIdx)) sortByColumn(sIdx, params.get('dir') === 'asc');
  }
  el('version').value = params.get('version') || '';
  if (params.has('guide')) {
    el('guide').open = params.get('guide') === '1';
    scenarioFields().forEach(x => {
      if (!params.has(x.id)) return;
      if (x.type === 'checkbox') x.checked = params.get(x.id) === '1';
      else x.value = params.get(x.id);
    });
  }
  (params.get('compare') || '').split(',').forEach(slug => { if (modelsBySlug[slug]) chosen.add(slug); });
  cmpActive = params.has('only') && chosen.size > 0;
  if (modelsBySlug[params.get('model')]) openDetailDrawer(params.get('model'));
  applyFilter();
}

function esc(v) {
  return (window.ModelCompassNav && ModelCompassNav.escapeHtml)
    ? ModelCompassNav.escapeHtml(v)
    : String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function safeHref(v, fallback) {
  return (window.ModelCompassNav && ModelCompassNav.safeUrl)
    ? ModelCompassNav.safeUrl(v, fallback ?? '#')
    : (fallback ?? '#');
}
function fmtCtx(tokens) {
  if (typeof tokens !== 'number' || !isFinite(tokens) || tokens <= 0) return '—';
  if (tokens >= 1000000) return (tokens / 1000000).toFixed(tokens % 1000000 === 0 ? 0 : 1) + 'M';
  return Math.round(tokens / 1000) + 'k';
}
function shortName(name) {
  if (!name) return '';
  var n = String(name).replace(/\((?:Adaptive\s+)?Reasoning,\s*(?:Max|High|Medium|Low|Xhigh)\s*Effort(?:,\s*Opus\s*[\d.]+\s*Fallback)?\)/gi, function (match) {
    if (/max/i.test(match)) return '(Max)';
    if (/xhigh/i.test(match)) return '(Xhigh)';
    if (/high/i.test(match)) return '(High)';
    if (/medium/i.test(match)) return '(Medium)';
    if (/low/i.test(match)) return '(Low)';
    return match;
  });
  return n.replace(/\(Non-reasoning,\s*(High|Low|Medium|Max)\s*Effort\)/gi, '($1)').trim();
}

function buildRow(m, rank) {
  var b = m.benchmarks || {}, c = m.composite || {}, p = m.pricing_per_m_tokens || {}, perf = m.performance || {};
  var cpt = (m.cost_per_intelligence_task_usd || {}).total;
  var aaUrl = safeHref(m.aa_url, 'https://artificialanalysis.ai/models/' + encodeURIComponent(m.slug || ''));
  var displayName = shortName(m.name || '');
  var verRaw = c.intelligence_index_version ? String(c.intelligence_index_version) : '';
  var isV5 = verRaw === '5' || verRaw.indexOf('5.') === 0;
  var searchKey = [displayName, m.creator || '', m.slug || '', m.is_open_weights ? 'open weights' : ''].join(' ');

  function cell(stat, val, fmtMode) {
    var raw = (val === null || val === undefined) ? '' : val;
    if (raw === '') {
      return '<td class="num missing-value" data-stat="' + esc(stat) + '" data-val="" title="Not measured by Artificial Analysis" aria-label="Not measured">—</td>';
    }
    var disp = raw;
    var num = parseFloat(raw);
    if (!isNaN(num) && isFinite(num)) {
      if (fmtMode === 'price') disp = num > 0 && num < 0.01 ? String(num) : num < 1 ? num.toFixed(2) : (num % 1 === 0 ? num.toFixed(0) : num.toFixed(2));
      else if (fmtMode === 'cpt') disp = '$' + (num < 0.01 ? num.toFixed(4) : (num < 0.1 ? num.toFixed(3) : num.toFixed(2)));
      else if (fmtMode === 'pct') disp = num.toFixed(1);
      else if (fmtMode === 'ctx') disp = fmtCtx(num);
      else disp = Math.round(num);
    }
    var badge = '';
    if (stat === 'intelligence' && verRaw) {
      badge = '<span class="ver-pill ' + (isV5 ? 'ver-v5' : 'ver-old') + '" title="AA Intelligence Index v' + esc(verRaw) + '">v' + esc(verRaw) + '</span>';
    }
    return '<td class="num" data-stat="' + esc(stat) + '" data-val="' + esc(raw) + '">' + esc(disp) + badge + '</td>';
  }

  return '<tr data-release="' + esc(m.released || '') + '" data-slug="' + esc(m.slug || '') + '"' +
    ' data-open-weights="' + (m.is_open_weights ? '1' : '0') + '"' +
    ' data-index-ver="' + esc(isV5 ? '5' : verRaw) + '"' +
    ' data-search="' + esc(searchKey) + '">' +
    '<td class="cb-col"><input type="checkbox" class="compare-cb" data-model-row id="cmp-' + esc(m.slug || rank) + '" name="compare-model-' + esc(m.slug || rank) + '" aria-label="Select ' + esc(displayName) + ' for comparison"></td>' +
    '<td class="l name-col" title="' + esc(displayName) + '" data-val="' + esc(displayName.toLowerCase()) + '"><button type="button" class="name-btn" data-detail-slug="' + esc(m.slug || '') + '">' + esc(displayName) + '</button></td>' +
    '<td class="l creator-col" data-creator="' + esc(m.creator || '') + '" data-val="' + esc((m.creator || '').toLowerCase()) + '"><span class="creator-name">' + esc(m.creator || '') + '</span></td>' +
    '<td class="num" data-t="d" data-val="' + esc(m.released || '') + '">' + esc(m.released || '') + '</td>' +
    cell('in_$/M', p.input, 'price') +
    cell('out_$/M', p.output, 'price') +
    cell('blend_3to1_$/M', p.blended_3_1, 'price') +
    cell('cache_hit_$/M', p.cache_hit, 'price') +
    cell('intelligence', c.intelligence_index_v4_1) +
    cell('cost_per_task', cpt, 'cpt') +
    cell('tb41', b.terminalbench_4_1, 'pct') +
    cell('fc20', b.frontiercode_2_0, 'pct') +
    cell('hle_d', b.hle_diamond, 'pct') +
    cell('engineering', c.engineering_index) +
    cell('strategy_and_ops', c.strategy_and_ops_index) +
    cell('finance', c.finance_index) +
    cell('economics', c.economics_index) +
    cell('legal', c.legal_index) +
    cell('healthcare', c.healthcare_index) +
    cell('speed_tps', perf.output_speed_tps) +
    cell('ttft_s', perf.ttft_seconds_total, 'price') +
    cell('ttfa_s', perf.ttft_seconds_answer, 'price') +
    cell('context', m.context_tokens, 'ctx') +
    '<td class="l" data-val="' + esc(m.slug || '') + '"><a class="model-link" href="' + esc(aaUrl) + '" target="_blank" rel="noopener noreferrer">' + esc(m.slug || '') + '</a></td>' +
    '</tr>';
}

/* Interactive Pareto Frontier SVG Chart (pure SVG attrs, no inline styles) */
function metricVal(m, key) {
  var c = m.composite || {}, b = m.benchmarks || {}, p = m.pricing_per_m_tokens || {};
  if (key === 'cost_per_task') return (m.cost_per_intelligence_task_usd || {}).total;
  if (key === 'blend_3to1_$/M') return p.blended_3_1;
  if (key === 'intelligence') return c.intelligence_index_v4_1;
  if (key === 'tb41') return b.terminalbench_4_1;
  if (key === 'fc20') return b.frontiercode_2_0;
  if (key === 'hle_d') return b.hle_diamond;
  return null;
}

function renderParetoChart() {
  if (!paretoCanvas || !paretoXSel || !paretoYSel) return;
  var xKey = paretoXSel.value;
  var yKey = paretoYSel.value;
  var useLog = paretoLogCb ? paretoLogCb.checked : true;
  var visibleSlugs = new Set(matches.map(m => m.slug));

  var pts = [];
  allModels.forEach(function (m) {
    if (!visibleSlugs.has(m.slug)) return;
    var x = metricVal(m, xKey), y = metricVal(m, yKey);
    if (typeof x !== 'number' || typeof y !== 'number' || !isFinite(x) || !isFinite(y) || x < 0 || (useLog && x === 0)) return;
    pts.push({m: m, x: x, y: y, tx: useLog ? Math.log10(x) : x});
  });

  paretoCanvas.textContent = '';
  if (pts.length < 2) {
    var msg = document.createElement('p');
    msg.className = 'pareto-sub';
    msg.textContent = 'Not enough filtered models with both metrics to plot a frontier.';
    paretoCanvas.appendChild(msg);
    return;
  }

  pts.sort(function (a, b) { return a.x - b.x || b.y - a.y; });
  var frontier = [];
  var bestY = -Infinity;
  var frontierSlugs = new Set();
  pts.forEach(function (pt) {
    if (pt.y > bestY) {
      bestY = pt.y;
      frontier.push(pt);
      frontierSlugs.add(pt.m.slug);
    }
  });

  var W = 760, H = 260, padL = 48, padR = 24, padT = 20, padB = 34;
  var xs = pts.map(function (p) { return p.tx; });
  var ys = pts.map(function (p) { return p.y; });
  var minX = Math.min.apply(null, xs), maxX = Math.max.apply(null, xs);
  var minY = Math.min.apply(null, ys), maxY = Math.max.apply(null, ys);
  if (maxX === minX) { minX -= 0.5; maxX += 0.5; }
  if (maxY === minY) { minY -= 5; maxY += 5; }
  var sx = function (tx) { return padL + ((tx - minX) / (maxX - minX)) * (W - padL - padR); };
  var sy = function (y) { return H - padB - ((y - minY) / (maxY - minY)) * (H - padT - padB); };

  var NS = 'http://www.w3.org/2000/svg';
  var svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
  svg.setAttribute('class', 'pareto-svg');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'Pareto frontier scatter plot');

  // Grid & Y labels
  for (var gi = 0; gi <= 4; gi++) {
    var gy = minY + (maxY - minY) * (gi / 4);
    var py = sy(gy);
    var line = document.createElementNS(NS, 'line');
    line.setAttribute('x1', padL); line.setAttribute('x2', W - padR);
    line.setAttribute('y1', py); line.setAttribute('y2', py);
    line.setAttribute('class', 'pareto-grid');
    svg.appendChild(line);
    var lbl = document.createElementNS(NS, 'text');
    lbl.setAttribute('x', padL - 6); lbl.setAttribute('y', py + 4);
    lbl.setAttribute('text-anchor', 'end');
    lbl.setAttribute('class', 'pareto-axis-label');
    lbl.textContent = gy.toFixed(0);
    svg.appendChild(lbl);
  }
  // X tick labels (min, mid, max)
  [0, 0.5, 1].forEach(function (frac) {
    var tv = minX + (maxX - minX) * frac;
    var realX = useLog ? Math.pow(10, tv) : tv;
    var lbl = document.createElementNS(NS, 'text');
    lbl.setAttribute('x', sx(tv)); lbl.setAttribute('y', H - 10);
    lbl.setAttribute('text-anchor', frac === 0 ? 'start' : frac === 1 ? 'end' : 'middle');
    lbl.setAttribute('class', 'pareto-axis-label');
    lbl.textContent = '$' + (realX < 1 ? realX.toFixed(2) : realX.toFixed(1));
    svg.appendChild(lbl);
  });

  // Frontier line
  if (frontier.length > 1) {
    var path = document.createElementNS(NS, 'path');
    var d = frontier.map(function (pt, idx) {
      return (idx === 0 ? 'M' : 'L') + sx(pt.tx).toFixed(1) + ',' + sy(pt.y).toFixed(1);
    }).join(' ');
    path.setAttribute('d', d);
    path.setAttribute('class', 'pareto-line');
    svg.appendChild(path);
  }

  // Dominated dots first, then frontier dots on top
  pts.filter(function (p) { return !frontierSlugs.has(p.m.slug); })
    .concat(frontier)
    .forEach(function (pt) {
      var isF = frontierSlugs.has(pt.m.slug);
      var c = document.createElementNS(NS, 'circle');
      c.setAttribute('cx', sx(pt.tx).toFixed(1));
      c.setAttribute('cy', sy(pt.y).toFixed(1));
      c.setAttribute('r', isF ? '5.5' : '3.5');
      c.setAttribute('class', isF ? 'pareto-dot-frontier' : 'pareto-dot');
      c.addEventListener('mouseenter', function () {
        var spd = (pt.m.performance || {}).output_speed_tps;
        var text = shortName(pt.m.name) + ' (' + (pt.m.creator || '') + ') — ' +
          yKey.toUpperCase() + ': ' + pt.y.toFixed(1) + ', ' +
          (xKey === 'cost_per_task' ? 'Cost/Task: $' : 'Blended: $') + pt.x.toFixed(2) +
          (spd ? ', ' + Math.round(spd) + ' tok/s' : '');
        positionTip(c, text);
      });
      c.addEventListener('mouseleave', hideTip);
      c.addEventListener('click', function () { openDetailDrawer(pt.m.slug); });
      svg.appendChild(c);
    });

  // Label up to 6 frontier points (spaced out)
  var step = Math.max(1, Math.ceil(frontier.length / 6));
  frontier.forEach(function (pt, idx) {
    if (idx % step !== 0 && idx !== frontier.length - 1) return;
    var tx = sx(pt.tx), ty = sy(pt.y);
    var lbl = document.createElementNS(NS, 'text');
    lbl.setAttribute('x', Math.min(W - padR - 4, tx + 7).toFixed(1));
    lbl.setAttribute('y', Math.max(padT + 8, ty - 6).toFixed(1));
    lbl.setAttribute('text-anchor', tx > W - 150 ? 'end' : 'start');
    lbl.setAttribute('class', 'pareto-point-label');
    lbl.textContent = shortName(pt.m.name).slice(0, 22);
    svg.appendChild(lbl);
  });

  paretoCanvas.appendChild(svg);
  const list = document.createElement('details');
  list.innerHTML = '<summary>Efficient options · ' + pts.length + ' plotted / ' + matches.length + ' (log excludes zero)</summary>' +
    frontier.map(pt => modelButton(pt.m)).join(' ');
  paretoCanvas.appendChild(list);
}

/* Model Detail Drawer + Live Cost Estimator + History Sparkline */
var detailBackdrop = document.getElementById('detail-backdrop');
var detailDrawer = document.getElementById('detail-drawer');
var detailTitle = document.getElementById('detail-title');
var detailSub = document.getElementById('detail-sub');
var detailBody = document.getElementById('detail-body');
var detailClose = document.getElementById('detail-close');

function closeDetailDrawer() {
  if (!drawerSlug) return;
  drawerSlug = '';
  document.querySelectorAll('header,.layout,#site-nav,#site-footer').forEach(x => x.inert = false);
  trigger?.focus();
  updateHash();
  if (detailDrawer) detailDrawer.hidden = true;
  if (detailBackdrop) detailBackdrop.hidden = true;
}
if (detailClose) detailClose.addEventListener('click', closeDetailDrawer);
if (detailBackdrop) detailBackdrop.addEventListener('click', closeDetailDrawer);
document.addEventListener('keydown', function (e) {
  if (e.key === 'Escape' && detailDrawer && !detailDrawer.hidden) closeDetailDrawer();
});

async function loadHistoryTrends() {
  if (historyTrendsCache) return historyTrendsCache;
  try {
    var res = await fetch('data/history-trends.json', {credentials: 'same-origin'});
    if (!res.ok) return null;
    historyTrendsCache = await res.json();
    return historyTrendsCache;
  } catch (_) {
    return null;
  }
}

function buildSparkline(values, label, versions) {
  var clean = [];
  values.forEach(function (v, idx) { if (typeof v === 'number' && isFinite(v)) clean.push([Date.parse(historyTrendsCache.dates[idx]), v, idx]); });
  if (clean.length < 2) return null;
  var NS = 'http://www.w3.org/2000/svg';
  var W = 380, H = 70, pad = 8;
  var minX = clean[0][0], maxX = clean[clean.length - 1][0];
  var ys = clean.map(function (p) { return p[1]; });
  var minY = Math.min.apply(null, ys), maxY = Math.max.apply(null, ys);
  if (maxX === minX) maxX = minX + 1;
  if (maxY === minY) { minY -= 1; maxY += 1; }
  var d = clean.map(function (p, i) {
    var x = pad + ((p[0] - minX) / (maxX - minX)) * (W - pad * 2);
    var y = H - pad - ((p[1] - minY) / (maxY - minY)) * (H - pad * 2);
    return (i === 0 || versions?.[p[2]] !== versions?.[clean[i-1][2]] || p[2] !== clean[i-1][2]+1 || p[0]-clean[i-1][0]>14*86400000 ? 'M' : 'L') + x.toFixed(1) + ',' + y.toFixed(1);
  }).join(' ');
  var svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
  svg.setAttribute('class', 'sparkline-svg');
  svg.setAttribute('aria-label', label);
  var path = document.createElementNS(NS, 'path');
  path.setAttribute('d', d);
  path.setAttribute('class', 'sparkline-path');
  svg.appendChild(path);
  return svg;
}

function kvHtml(k, v) {
  return '<div class="detail-kv"><span class="detail-k">' + esc(k) + '</span><span class="detail-v">' + esc(v) + '</span></div>';
}

function openDetailDrawer(slug) {
  var m = modelsBySlug[slug];
  if (!m || !detailDrawer || !detailBody) return;
  var c = m.composite || {}, b = m.benchmarks || {}, p = m.pricing_per_m_tokens || {}, perf = m.performance || {};
  var cpt = (m.cost_per_intelligence_task_usd || {}).total;
  var aaUrl = safeHref(m.aa_url, 'https://artificialanalysis.ai/models/' + encodeURIComponent(slug));

  drawerSlug = slug;
  trigger = document.activeElement;
  document.querySelectorAll('header,.layout,#site-nav,#site-footer').forEach(x => x.inert = true);
  detailTitle.textContent = shortName(m.name || slug);
  detailSub.textContent = [m.creator, m.released, m.is_open_weights == null ? 'Weights unknown' : m.is_open_weights ? 'Open Weights' : 'Proprietary', c.intelligence_index_version ? ('Index v' + c.intelligence_index_version) : ''].filter(Boolean).join(' · ');

  var specItems = [
    kvHtml('Intelligence', c.intelligence_index_v4_1 != null ? Number(c.intelligence_index_v4_1).toFixed(2) : '—'),
    kvHtml('Cost / Task', cpt != null ? ('$' + Number(cpt).toFixed(3)) : '—'),
    kvHtml('TB 4.1 %', b.terminalbench_4_1 != null ? (b.terminalbench_4_1 + '%') : '—'),
    kvHtml('FrontierCode 2.0', b.frontiercode_2_0 != null ? (b.frontiercode_2_0 + '%') : '—'),
    kvHtml('HLE-Diamond', b.hle_diamond != null ? (b.hle_diamond + '%') : '—'),
    kvHtml('SciCode %', b.scicode != null ? (b.scicode + '%') : '—'),
    kvHtml('Input / Output $/M', (p.input != null ? '$' + p.input : '—') + ' / ' + (p.output != null ? '$' + p.output : '—')),
    kvHtml('Cache Hit $/M', p.cache_hit != null ? '$' + p.cache_hit : '—'),
    kvHtml('Speed', perf.output_speed_tps != null ? Math.round(perf.output_speed_tps) + ' tok/s' : '—'),
    kvHtml('TTFT / TTFA', (perf.ttft_seconds_total != null ? perf.ttft_seconds_total + 's' : '—') + ' / ' + (perf.ttft_seconds_answer != null ? perf.ttft_seconds_answer + 's' : '—')),
    kvHtml('Context', fmtCtx(m.context_tokens)),
    kvHtml('License', m.license || 'Unknown'),
    kvHtml('Parameters (billions)', m.parameters_billions ?? 'Unknown'),
    kvHtml('4-bit weights only', m.parameters_billions ? (m.parameters_billions/2).toFixed(1)+' GB minimum before runtime overhead' : 'Unknown'),
    kvHtml('Reasoning', m.is_reasoning == null ? 'Unknown' : m.is_reasoning ? 'Yes' : 'No')
  ].join('');

  detailBody.innerHTML =
    '<div class="detail-section"><h3>Key Metrics</h3><div class="detail-grid">' + specItems + '</div></div>' +
    '<div class="detail-section"><h3>Workload Monthly Cost Estimator</h3>' +
      '<div class="detail-calc">' +
        '<label>Input tok/req <input type="number" id="dc-in" value="50000" min="0" step="1000"></label>' +
        '<label>Output tok/req <input type="number" id="dc-out" value="4000" min="0" step="500"></label>' +
        '<label>Cache hit (0–1) <input type="number" id="dc-cache" value="0" min="0" max="1" step="0.05"></label>' +
        '<label>Requests / mo <input type="number" id="dc-reqs" value="1000" min="1" step="100"></label>' +
      '</div>' +
      '<div class="detail-calc-out" id="dc-out-val">—</div>' +
    '</div>' +
    '<div class="detail-section" id="detail-trend-wrap" hidden><h3>History Trend (Intelligence)</h3><div id="detail-trend-slot"></div></div>' +
    '<div class="detail-actions"><a class="detail-link-btn" href="' + esc(aaUrl) + '" target="_blank" rel="noopener noreferrer">Open on Artificial Analysis ↗</a></div>';

  function updateCalc() {
    var outEl = document.getElementById('dc-out-val');
    if (!outEl) return;
    if (typeof p.input !== 'number' || typeof p.output !== 'number') {
      outEl.textContent = 'Pricing unavailable for this model.';
      return;
    }
    var inp = Math.max(0, parseFloat(document.getElementById('dc-in').value) || 0);
    var out = Math.max(0, parseFloat(document.getElementById('dc-out').value) || 0);
    var rate = Math.max(0, Math.min(1, parseFloat(document.getElementById('dc-cache').value) || 0));
    var reqs = Math.max(0, parseFloat(document.getElementById('dc-reqs').value) || 0);
    var pc = typeof p.cache_hit === 'number' ? p.cache_hit : p.input;
    var perReq = (inp * (1 - rate) * p.input + inp * rate * pc + out * p.output) / 1000000;
    outEl.textContent = '$' + (perReq * reqs).toFixed(2) + ' / mo  ($' + perReq.toFixed(4) + ' / req)' + (rate && p.cache_hit == null ? ' · Regular input rate assumed' : '');
  }
  ['dc-in', 'dc-out', 'dc-cache', 'dc-reqs'].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.addEventListener('input', updateCalc);
  });
  updateCalc();

  detailBackdrop.hidden = false;
  detailDrawer.hidden = false;
  detailClose.focus();
  updateHash();
  const copy = document.createElement('button');
  copy.textContent = 'Copy model link';
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(location.origin+location.pathname+'#model='+encodeURIComponent(slug));
      copy.textContent = 'Copied';
    } catch { copy.textContent = 'Copy address manually'; }
  };
  detailBody.prepend(copy);
  const watch = document.createElement('button');
  watch.textContent = saved.has(slug) ? 'Remove from watchlist' : 'Add to watchlist';
  watch.onclick = () => {
    if (saved.has(slug)) saved.delete(slug);
    else saved.add(slug);
    watch.textContent = saved.has(slug) ? 'Remove from watchlist' : 'Add to watchlist';
    try { localStorage.setItem('mc-watch',JSON.stringify([...saved])); }
    catch { watch.textContent += ' (session only)'; }
    if (watching) applyFilter();
  };
  detailBody.prepend(watch);

  loadHistoryTrends().then(function (trends) {
    var wrap = document.getElementById('detail-trend-wrap');
    var slot = document.getElementById('detail-trend-slot');
    if (drawerSlug !== slug || !trends || !trends.series || !wrap || !slot) return;
    var s = trends.series[slug];
    if (!s || !Array.isArray(s.i)) return;
    var svg = buildSparkline(s.i, 'Intelligence index history for ' + slug, s.versions);
    if (!svg) return;
    slot.textContent = '';
    slot.appendChild(svg);
    const history = document.createElement('details');
    history.innerHTML = '<summary>Dates · intelligence · blended $/M (versions may differ)</summary>' +
      trends.dates.map((date,i) => '<p>'+esc(date)+' · v'+esc(s.versions?.[i] || '?')+' · '+esc(s.i[i] ?? '—')+' · '+esc(s.b[i] ?? '—')+'</p>').join('');
    slot.appendChild(history);
    wrap.hidden = false;
  });
}

tbody.addEventListener('change', e => {
  const slug = e.target.closest('tr').dataset.slug;
  if (e.target.checked) chosen.add(slug);
  else chosen.delete(slug);
  if (!chosen.size) cmpActive = false;
  if (cmpActive || el('matrix').textContent) applyFilter();
  else { updateCmpCount(); updateHash(); }
});
document.addEventListener('click', e => {
  const btn = e.target.closest('[data-detail-slug]');
  if (btn) openDetailDrawer(btn.dataset.detailSlug);
});
checkAll.onchange = () => {
  matches.forEach(m => checkAll.checked ? chosen.add(m.slug) : chosen.delete(m.slug));
  if (!chosen.size) cmpActive = false;
  applyFilter();
};

function renderChangelog(payload) {
  var list = document.getElementById('changelog-list');
  var meta = document.getElementById('changelog-meta');
  if (!list) return;
  var releases = (payload && Array.isArray(payload.releases)) ? payload.releases.slice(0, 10) : [];
  if (meta && payload && payload.intelligence_index_version) {
    meta.textContent = 'AA Index v' + payload.intelligence_index_version;
  }
  if (!releases.length) {
    list.innerHTML = '<li class="changelog-item"><span class="changelog-creator">No recent release entries available.</span></li>';
    return;
  }
  list.innerHTML = releases.map(function (r) {
    var aaHref = safeHref(r.aa_url, 'https://artificialanalysis.ai/models/' + encodeURIComponent(r.slug || ''));
    var artHref = r.article_url ? safeHref(r.article_url, '') : '';
    var showArt = artHref && artHref !== aaHref;
    var scoreHtml = (r.intelligence_index !== null && r.intelligence_index !== undefined)
      ? '<span class="changelog-badge" title="AA Intelligence Index">Intel ' + esc(Math.round(r.intelligence_index)) + '</span>'
      : '';
    var priceHtml = (r.blended_3_1 !== null && r.blended_3_1 !== undefined)
      ? '<span class="changelog-creator">$' + esc(Number(r.blended_3_1).toFixed(2)) + '/M</span>'
      : '';
    var artLinkHtml = showArt
      ? '<a href="' + esc(artHref) + '" target="_blank" rel="noopener noreferrer" title="' + esc(r.article_title || 'Release article') + '">Article ↗</a>'
      : '';
    return '<li class="changelog-item">' +
      '<div class="changelog-main">' +
        '<span class="changelog-date">' + esc(r.released || '—') + '</span>' +
        '<span class="changelog-name">' + esc(r.name || r.slug || '') + '</span>' +
        '<span class="changelog-creator">' + esc(r.creator || '') + '</span>' +
        scoreHtml + priceHtml +
      '</div>' +
      '<div class="changelog-links">' +
        artLinkHtml +
        '<a href="' + esc(aaHref) + '" target="_blank" rel="noopener noreferrer">AA Benchmark ↗</a>' +
      '</div>' +
    '</li>';
  }).join('\n');
}

function renderAlertsStrip(alerts) {
  var strip = document.getElementById('alerts-strip');
  if (!strip || !alerts || !alerts.summary) return;
  var s = alerts.summary;
  strip.innerHTML =
    '<span class="alert-chip alert-chip-accent">Pareto (Intel): ' + esc(s.pareto_intel_cpt_count || 0) + '</span>' +
    '<span class="alert-chip alert-chip-accent">Pareto (TB 4.1): ' + esc(s.pareto_tb41_cpt_count || 0) + '</span>' +
    '<span class="alert-chip">New (10d): ' + esc(s.recent_release_count || 0) + '</span>' +
    '<span class="alert-chip">Price drops: ' + esc(alerts.delta_available ? s.price_drop_count : 'unknown') + '</span>';
  if (alerts.previous_generated_at) strip.innerHTML += '<details><summary>Changes since '+esc(alerts.previous_generated_at.slice(0,10))+' · ≥20% drops</summary>'+
    alerts.price_drops.map(d => '<p>'+esc(d.slug)+' '+esc(d.field)+' $'+esc(d.before)+' → $'+esc(d.after)+'</p>').join('')+'</details>';
  strip.hidden = false;
}

async function loadExtras() {
  await Promise.all([loadReleases(), loadAlerts()]);
}
async function loadReleases() {
  try {
    var cl = await fetch('data/changelog.json', {credentials: 'same-origin', cache: 'no-cache'});
    if (cl.ok) renderChangelog(await cl.json());
  } catch (_) {}
}
async function loadAlerts() {
  try {
    var al = await fetch('data/alerts.json', {credentials: 'same-origin', cache: 'no-cache'});
    if (al.ok) renderAlertsStrip(await al.json());
  } catch (_) {}
}

var loadedScrapedAt = null;
var lastCheckAt = 0;

function renderModelsTable(data, isRefresh) {
  allModels = data.models.slice();
  modelsBySlug = Object.create(null);
  allModels.forEach(function (m) { if (m.slug) modelsBySlug[m.slug] = m; });

  const creators = getSelectedCreators();
  const counts = new Map();
  allModels.forEach(m => {
    m.v = values(m);
    m.search = [m.name,m.creator,m.slug,m.is_open_weights ? 'open weights' : ''].join(' ').toLowerCase();
    counts.set(m.creator,(counts.get(m.creator) || 0)+1);
  });
  el('creators').innerHTML = Array.from(counts.keys()).sort().map((name,i) =>
    '<label class="creator-opt"><input type="checkbox" id="creator-'+i+'" class="creator-cb" value="'+esc(name)+'" '+(creators.has(name)?'checked':'')+'>'+esc(name)+' ('+counts.get(name)+')</label>').join('');
  creatorCbs = document.querySelectorAll('.creator-cb');
  creatorAllCb.checked = !creatorMenu.querySelector(':checked.creator-cb');
  updateCreatorBtnLabel();
  const version = el('version');
  const current = version.value;
  version.length = 1;
  new Set(allModels.map(m => m.composite.intelligence_index_version)).forEach(v => { if (v) version.add(new Option('Index '+v,v)); });
  version.value = current;
  el('stamp').textContent = 'Updated ' + data.scraped_at.slice(0,10);
  ModelCompassNav.checkStaleness(data.scraped_at);
  chosen.forEach(slug => {
    if (!modelsBySlug[slug]) { chosen.delete(slug); el('notice').textContent = 'A selected model is no longer available'; }
  });
  if (!chosen.size) cmpActive = false;
  if (!isRefresh) { sortI = 8; sortAsc = false; }
  sortByColumn(sortI,sortAsc);
  if (isRefresh) {
    historyTrendsCache = null;
    applyFilter();
  }
  else applyHashState();
}

async function loadModels(isRefresh) {
  try {
    if (isRefresh && loadedScrapedAt) {
      const probe = await fetch('data/latest-summary.json',{cache:'no-cache'}).catch(() => null);
      if (probe?.ok && (await probe.json().catch(() => null))?.generated_at === loadedScrapedAt && el('retry').hidden) return;
    }
    var res = await fetch('data/models.json', {credentials: 'same-origin', cache: 'no-cache'});
    if (!res.ok) throw new Error('HTTP ' + res.status);
    var data = await res.json();
    if (!data || !Array.isArray(data.models)) throw new Error('Invalid models payload');
    if (!data.scraped_at || data.models.some(m => !m?.slug || !m.composite || !m.benchmarks || !m.pricing_per_m_tokens || !m.performance || !m.cost_per_intelligence_task_usd)) throw new Error('Incomplete model data');
    if (!data.models.length || data.models.length > 8000) throw new Error('Models payload exceeds safe display limit');
    if (isRefresh && loadedScrapedAt && data.scraped_at === loadedScrapedAt) return;
    renderModelsTable(data, Boolean(loadedScrapedAt));
    loadedScrapedAt = data.scraped_at;
    el('retry').hidden = true;
    loadExtras();
  } catch (e) {
    el('results').textContent = loadedScrapedAt ? 'Refresh failed. Showing previous data.' : 'Unable to load models.';
    el('retry').hidden = false;
    console.error('Could not load data/models.json:', e);
  }
}

function scheduleAutoRefresh() {
  setInterval(function () {
    if (!document.hidden) { lastCheckAt = Date.now(); loadModels(true); }
  }, 5 * 60 * 1000);
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && Date.now() - lastCheckAt > 60 * 1000) {
      lastCheckAt = Date.now();
      loadModels(true);
    }
  });
}

function resetAllFilterInputs() {
  watching = false;
  el('watch').setAttribute('aria-pressed','false');
  el('version').value = '';
  el('creator-find').value = '';
  el('creator-find').oninput({target:el('creator-find')});
  if (q) q.value = '';
  if (fromI) fromI.value = '';
  cmpActive = false;
  filterOpenWeights = false;
  filterV5Only = false;
  if (toggleOwBtn) { toggleOwBtn.classList.remove('active'); toggleOwBtn.setAttribute('aria-pressed', 'false'); }
  if (toggleV5Btn) { toggleV5Btn.classList.remove('active'); toggleV5Btn.setAttribute('aria-pressed', 'false'); }
  if (creatorAllCb) creatorAllCb.checked = true;
  if (creatorCbs) creatorCbs.forEach(function (c) { c.checked = false; });
  updateCreatorBtnLabel();
  document.querySelectorAll('.num-filter').forEach(function (i) { i.value = ''; });
  document.querySelectorAll('.preset-btn').forEach(function (b) {
    b.classList.remove('active');
    b.setAttribute('aria-pressed', 'false');
  });
}

const saved = new Set();
try {
  JSON.parse(localStorage.getItem('mc-watch') || '[]').forEach(slug => saved.add(slug));
} catch {}
let drawerSlug = '', trigger;
const scenarioFields = () => el('scenario').querySelectorAll('input,select');
const money = n => n == null ? '—' : '$' + n.toFixed(2);
const modelButton = m => '<button class="name-btn" data-detail-slug="'+esc(m.slug)+'">'+esc(m.name)+'</button>';
function monthly(m) {
  const v = m.v;
  if (v[4] == null || v[5] == null || el('access').value !== 'API') return null;
  const hit = el('hits').valueAsNumber / 100;
  const input = +el('inputs').value, output = +el('outputs').value;
  if (v[22] && input + output > v[22]) return null;
  return (input * ((1-hit)*v[4]+hit*(v[7] ?? v[4])) + output*v[5]) * 30 * +el('requests').value / 1e6;
}
function compareQuotes() {
  el('providers').querySelectorAll('fieldset').forEach(group => {
    const prices = [...group.querySelectorAll('input')];
    const output = group.querySelector('output');
    const invalid = prices.some(x => !x.validity.valid) ||
      ['requests','inputs','outputs'].some(id => !el(id).value || !el(id).validity.valid);
    const [fee,input,answer] = prices.map(x => +x.value);
    const cost = fee + 30 * +el('requests').value * (input * +el('inputs').value + answer * +el('outputs').value) / 1e6;
    output.textContent = invalid || !prices.some(x => x.value) ? '—' : money(cost) + '/month';
  });
}
el('providers').innerHTML = ['A','B'].map(key => '<fieldset><legend>Quote '+key+'</legend>'+
  ['Monthly fee','Input $/M','Output $/M'].map(label =>
    '<label>'+label+' <input type="number" step="any" min="0" placeholder="0"></label>').join(' ') +
  ' <output>—</output></fieldset>').join('');
el('providers').oninput = compareQuotes;

function renderGuide() {
  compareQuotes();
  const matrix = el('matrix'), picks = el('picks');
  matrix.replaceChildren();
  picks.replaceChildren();
  if (!cmpActive && !el('guide').open) return;
  const task = +el('task').value;
  const api = el('access').value === 'API';
  const w = +el('weight').value / 100;
  const cap = el('budget').value === '' ? Infinity : +el('budget').value;
  const media = el('media').value;
  if (Array.from(scenarioFields()).some(x => !x.validity.valid ||
    (x.type === 'number' && !['budget','baseline'].includes(x.id) && !x.value)) || !task) {
    el('method').textContent = 'Check the highlighted values and fill in the workload.';
    return;
  }
  el('method').textContent = (api ?
    '30 days at listed API rates. Missing cache prices use regular input. Excludes cache writes and extra fees. Known context limits apply.' :
    'Subscription availability, hardware and local costs are unknown. Budget applies only to API. Local requires confirmed open weights.') +
    ' Rankings combine the selected metric and output speed as fractions of their best qualifying values. Set 100% to ignore speed.';
  const eligible = matches.filter(m => m.v[task] != null && (w === 1 || m.v[19] != null)
    && (!media || m.input_modalities?.[media]) && (el('access').value !== 'Local' || m.is_open_weights)
    && (!api || (monthly(m) != null && monthly(m) <= cap)));
  const max = i => Math.max(1,...eligible.map(m => m.v[i]));
  const quality = max(task), speed = max(19);
  const score = m => w*m.v[task]/quality + (1-w)*m.v[19]/speed;
  const families = new Set();
  const ranked = eligible.sort((a,b) => score(b)-score(a)).filter(m => {
    const key = m.creator + '/' + m.name.split(' (')[0];
    if (!el('variants').checked && families.has(key)) return false;
    families.add(key);
    return true;
  });
  const metric = el('task').selectedOptions[0].textContent;
  el('method').textContent += ' '+eligible.length+' eligible from '+matches.length+' results.';
  const options = [ranked[0]];
  if (api) options.push(ranked.slice(1).sort((a,b) => monthly(a)-monthly(b))[0]);
  options.push(ranked.filter(m => !options.includes(m)).sort((a,b) => b.v[task]-a.v[task])[0]);
  picks.innerHTML = options.map((m,i) => !m ? '' : '<article><strong>'+
    (i===0?'Best fit':api && i===1?'Lowest cost alternative':'Highest remaining metric')+'</strong><br>'+
    modelButton(m)+'<br>'+esc(metric)+' '+esc(m.v[task])+' · '+esc(m.v[19] ?? '—')+' tok/s'+
    (api?' · '+money(monthly(m))+'/mo':'')+'<br><button data-pick="'+esc(m.slug)+'">'+
    (chosen.has(m.slug)?'Selected':'Select')+'</button></article>').join('') || 'No eligible models. Try relaxing the budget or filters.';
  if (!cmpActive || matches.length > 4) return;
  const fields = [
    ['Model', modelButton], ['Monthly API',m => money(monthly(m))],
    ['Annual API',m => monthly(m)==null?'—':money(monthly(m)*12)],
    ['Monthly savings',m => monthly(m)==null || !el('baseline').value?'—':money(+el('baseline').value-monthly(m))],
    ['Index version',m => m.composite.intelligence_index_version], ['Intelligence',m => m.v[8]], ['Tokens/s',m => m.v[19]], ['First answer (s)',m => m.v[21]],
    ['Context',m => m.v[22]], ['Inputs',m => Object.keys(m.input_modalities || {}).filter(k => m.input_modalities[k]).join(', ')]
  ];
  matrix.innerHTML = '<table>'+fields.map(([name,fn],i) => '<tr><th scope="row">'+name+'</th>'+
    matches.map(m => '<td>'+(i?esc(fn(m) ?? '—'):fn(m))+'</td>').join('')+'</tr>').join('')+'</table>';
}
el('picks').onclick = e => {
  if (e.target.dataset.pick) { chosen.add(e.target.dataset.pick); applyFilter(); }
};
el('scenario').oninput = e => {
  if (e.target.id === 'example') {
    const values = [null,[20,20000,500],[50,8000,2000],[30,500,300]][e.target.selectedIndex];
    if (values) ['requests','inputs','outputs'].forEach((id,i) => el(id).value = values[i]);
  }
  renderGuide();
  updateHash();
};
el('guide').ontoggle = () => { if (allModels.length) { renderGuide(); updateHash(); } };
el('creator-find').oninput = e => creatorCbs.forEach(cb => {
  cb.parentElement.hidden = !cb.value.toLowerCase().includes(e.target.value.toLowerCase());
});
el('watch').onclick = () => {
  watching = !watching;
  el('watch').setAttribute('aria-pressed',String(watching));
  cmpActive = false;
  applyFilter();
};
el('version').onchange = applyFilter;
async function copyLink() {
  if (chosen.size > 15 || watching) {
    el('notice').textContent = 'Watchlists are private. Share up to 15 selected models outside watchlist mode.';
    return;
  }
  updateHash();
  try {
    await navigator.clipboard.writeText(location.href);
    el('notice').textContent = 'Link copied';
  } catch { el('notice').textContent = 'Copy the address from your browser.'; }
}
el('share').onclick = copyLink;
el('retry').onclick = () => loadModels(false);
loadModels().then(scheduleAutoRefresh);
el('expand').onclick = () => {
  const full = el('t').classList.toggle('expanded');
  el('expand').setAttribute('aria-pressed',String(full));
  el('expand').textContent = full ? 'Compact table' : 'Full table';
};
el('report').onclick = () => {
  const lines = ['Model Compass · '+el('stamp').textContent,
    'USD API estimates over 30 days, excluding additional fees. Missing cache rates use input price.',
    el('requests').value+' requests/day · '+el('inputs').value+' input · '+el('outputs').value+' output · '+el('hits').value+'% cache'];
  selectedOrVisibleRows().forEach(m => lines.push('',m.name+' ('+m.slug+')',
    'Intelligence '+(m.v[8] ?? '—')+' · v'+m.composite.intelligence_index_version+
    ' · '+(m.v[19] ?? '—')+' tokens/s · '+money(monthly(m))+'/mo',safeHref(m.aa_url)));
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([lines.join('\n')],{type:'text/plain'}));
  link.download = 'model-comparison.txt';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href),1000);
};
