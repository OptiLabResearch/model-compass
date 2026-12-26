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
  if (!VIEW_HIDDEN_COLS[viewName]) viewName = 'overview';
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
  creatorCbs.forEach(function (cb) {
    cb.addEventListener('change', function () {
      var checkedCount = Array.from(creatorCbs).filter(function (c) { return c.checked; }).length;
      if (creatorAllCb) creatorAllCb.checked = checkedCount === 0;
      updateCreatorBtnLabel();
      applyFilter();
    });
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

function updateCmpCount() {
  var n = tbody.querySelectorAll('input.compare-cb:checked').length;
  if (cmpCount) cmpCount.textContent = n;
  if (cmpBar) cmpBar.classList.toggle('visible', n > 0);
}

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

function getVisibleRows() {
  return Array.from(tbody.querySelectorAll('tr')).filter(function (r) {
    return r.style.display !== 'none';
  });
}

function applyFilter() {
  var Q = q ? q.value.toLowerCase().trim() : '';
  var from = fromI ? fromI.value : '';
  var selectedCreators = getSelectedCreators();
  var ranges = getRanges();
  var n = 0;

  tbody.querySelectorAll('tr').forEach(function (r) {
    if (cmpActive) {
      var cb = r.querySelector('input.compare-cb');
      r.style.display = (cb && cb.checked) ? '' : 'none';
      if (r.style.display !== 'none') n++;
      return;
    }

    var searchText = (r.dataset.search || '').toLowerCase();
    var d = r.dataset.release || '';
    var show = (!Q || searchText.includes(Q)) && (!from || (d && d >= from));

    if (show && filterOpenWeights && r.dataset.openWeights !== '1') show = false;
    if (show && filterV5Only && r.dataset.indexVer !== '5') show = false;

    if (show && selectedCreators.size > 0) {
      var creatorCell = r.querySelector('td[data-creator]');
      if (!creatorCell || !selectedCreators.has(creatorCell.dataset.creator)) show = false;
    }

    if (show) {
      Object.entries(ranges).forEach(function (pair) {
        if (!show) return;
        var stat = pair[0], bounds = pair[1];
        var cell = r.querySelector('td[data-stat="' + stat + '"]');
        if (!cell) { show = false; return; }
        var raw = cell.dataset.val;
        if (raw === '' || raw === '—' || raw === undefined) { show = false; return; }
        var v = parseFloat(raw);
        if (isNaN(v)) { show = false; return; }
        if (bounds.min !== undefined && v < bounds.min) show = false;
        if (bounds.max !== undefined && v > bounds.max) show = false;
      });
    }
    r.style.display = show ? '' : 'none';
    if (show) n++;
  });

  var tableCountN = document.getElementById('table-count-n');
  if (tableCountN) tableCountN.textContent = n;
  updateActiveFilterUI();
  if (paretoPanel && !paretoPanel.hidden) renderParetoChart();
  updateHash();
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
  {id: 'reasoning', view: 'overview', filters: {hle_d: {min: 40}}, sortStat: 'hle_d', sortLabel: 'HLE-D %', sortAsc: false},
  {id: 'cheapest', view: 'coding', filters: {'blend_3to1_$/M': {min: 0.01, max: 0.5}, intelligence: {min: 30}}, sortStat: 'intelligence', sortLabel: 'Intelligence', sortAsc: false},
  {id: 'agentic', view: 'coding', filters: {tb41: {min: 55}, fc20: {min: 30}}, sortStat: 'tb41', sortLabel: 'TB 4.1 %', sortAsc: false}
];

function sortByColumn(colIdx, asc) {
  var th = document.querySelector('#t thead th[data-i="' + colIdx + '"]');
  if (!th) return;
  var t = th.dataset.t;
  sortI = colIdx;
  sortAsc = asc;
  var rows = Array.from(tbody.rows);
  rows.sort(function (a, b) {
    var av = a.cells[colIdx].dataset.val || a.cells[colIdx].textContent || '';
    var bv = b.cells[colIdx].dataset.val || b.cells[colIdx].textContent || '';
    var res;
    if (t === 'n') {
      var an = parseFloat(av), bn = parseFloat(bv);
      if (isNaN(an) && isNaN(bn)) return 0;
      if (isNaN(an)) return 1;
      if (isNaN(bn)) return -1;
      res = an - bn;
    } else if (t === 'd') {
      var ad = Date.parse(av), bd = Date.parse(bv);
      res = (!isNaN(ad) && !isNaN(bd)) ? (ad - bd) : (av < bv ? -1 : av > bv ? 1 : 0);
    } else {
      res = av.localeCompare(bv);
    }
    return asc ? res : -res;
  });
  rows.forEach(function (r) { tbody.appendChild(r); });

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
  var sampleCell = tbody.querySelector('td[data-stat="' + cfg.sortStat + '"]');
  if (sampleCell) sortByColumn(sampleCell.cellIndex, cfg.sortAsc);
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
  var checked = Array.from(tbody.querySelectorAll('tr')).filter(function (r) {
    var cb = r.querySelector('input.compare-cb');
    return (cb && cb.checked) || (cmpActive && r.style.display !== 'none');
  });
  return checked.length > 0 ? checked : getVisibleRows();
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
        var txt = (r.children[c.idx] ? r.children[c.idx].textContent : '').trim();
        return (txt === '—' || txt === '-') ? '' : txt;
      }).join(' | ') + ' |');
    });
    navigator.clipboard.writeText(lines.join('\n')).then(function () {
      var orig = cmpCopyMd.textContent;
      cmpCopyMd.textContent = 'Copied!';
      setTimeout(function () { cmpCopyMd.textContent = orig; }, 1800);
    }).catch(function () {});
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
    var csvRows = [cols.map(function (c) { return escCsv(c.label); }).join(',')];
    rows.forEach(function (r) {
      csvRows.push(cols.map(function (c) {
        return escCsv(r.children[c.idx] ? r.children[c.idx].textContent : '');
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
    tbody.querySelectorAll('input.compare-cb').forEach(function (c) { c.checked = false; });
    if (checkAll) checkAll.checked = false;
    updateCmpCount();
    applyFilter();
  });
}

/* Sorting */
document.querySelectorAll('th').forEach(function (th) {
  if (th.dataset.i === undefined || th.dataset.i === null) return;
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
  if (activeView && activeView !== 'overview') params.set('view', activeView);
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
  var checkedSlugs = Array.from(tbody.querySelectorAll('input.compare-cb:checked')).map(function (cb) {
    var tr = cb.closest('tr');
    return tr ? tr.dataset.slug : '';
  }).filter(Boolean);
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
  if (params.get('view')) setView(params.get('view'), true);
  if (params.get('preset')) {
    var btn = Array.from(document.querySelectorAll('.preset-btn')).find(function (c) {
      return c.dataset.preset === params.get('preset');
    });
    if (btn) btn.click();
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
  if (params.get('compare')) {
    var cmpSet = new Set(params.get('compare').split(','));
    tbody.querySelectorAll('tr').forEach(function (tr) {
      var cb = tr.querySelector('input.compare-cb');
      if (cb && cmpSet.has(tr.dataset.slug)) cb.checked = true;
    });
    updateCmpCount();
  }
  applyFilter();
}

function esc(v) {
  return (window.ModelCompassNav && ModelCompassNav.escapeHtml)
    ? ModelCompassNav.escapeHtml(v)
    : String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function safeHref(v, fallback) {
  return (window.ModelCompassNav && ModelCompassNav.safeUrl)
    ? ModelCompassNav.safeUrl(v, fallback || '#')
    : (fallback || '#');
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
      if (fmtMode === 'price') disp = num < 1 ? num.toFixed(2) : (num % 1 === 0 ? num.toFixed(0) : num.toFixed(2));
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
  var visibleSlugs = new Set(getVisibleRows().map(function (r) { return r.dataset.slug; }));

  var pts = [];
  allModels.forEach(function (m) {
    if (!visibleSlugs.has(m.slug)) return;
    var x = metricVal(m, xKey), y = metricVal(m, yKey);
    if (typeof x !== 'number' || typeof y !== 'number' || !isFinite(x) || !isFinite(y) || x <= 0) return;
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
}

/* Model Detail Drawer + Live Cost Estimator + History Sparkline */
var detailBackdrop = document.getElementById('detail-backdrop');
var detailDrawer = document.getElementById('detail-drawer');
var detailTitle = document.getElementById('detail-title');
var detailSub = document.getElementById('detail-sub');
var detailBody = document.getElementById('detail-body');
var detailClose = document.getElementById('detail-close');

function closeDetailDrawer() {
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

function buildSparkline(values, label) {
  var clean = [];
  values.forEach(function (v, idx) { if (typeof v === 'number' && isFinite(v)) clean.push([idx, v]); });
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
    return (i === 0 ? 'M' : 'L') + x.toFixed(1) + ',' + y.toFixed(1);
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

  detailTitle.textContent = shortName(m.name || slug);
  detailSub.textContent = [m.creator, m.released, m.is_open_weights ? 'Open Weights' : 'Proprietary', c.intelligence_index_version ? ('Index v' + c.intelligence_index_version) : ''].filter(Boolean).join(' · ');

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
    kvHtml('Reasoning', m.is_reasoning ? 'Yes' : 'No')
  ].join('');

  detailBody.innerHTML =
    '<div class="detail-section"><h3>Key Metrics</h3><div class="detail-grid">' + specItems + '</div></div>' +
    '<div class="detail-section"><h3>Workload Monthly Cost Estimator</h3>' +
      '<div class="detail-calc">' +
        '<label>Input tok/req <input type="number" id="dc-in" value="50000" min="0" step="1000"></label>' +
        '<label>Output tok/req <input type="number" id="dc-out" value="4000" min="0" step="500"></label>' +
        '<label>Cache hit (0–1) <input type="number" id="dc-cache" value="0.8" min="0" max="1" step="0.05"></label>' +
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
    outEl.textContent = '$' + (perReq * reqs).toFixed(2) + ' / mo  ($' + perReq.toFixed(4) + ' / req)';
  }
  ['dc-in', 'dc-out', 'dc-cache', 'dc-reqs'].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.addEventListener('input', updateCalc);
  });
  updateCalc();

  detailBackdrop.hidden = false;
  detailDrawer.hidden = false;

  loadHistoryTrends().then(function (trends) {
    var wrap = document.getElementById('detail-trend-wrap');
    var slot = document.getElementById('detail-trend-slot');
    if (!trends || !trends.series || !wrap || !slot) return;
    var s = trends.series[slug];
    if (!s || !Array.isArray(s.i)) return;
    var svg = buildSparkline(s.i, 'Intelligence index history for ' + slug);
    if (!svg) return;
    slot.textContent = '';
    slot.appendChild(svg);
    wrap.hidden = false;
  });
}

function bindRowEvents() {
  tbody.querySelectorAll('input.compare-cb').forEach(function (cb) {
    cb.addEventListener('change', function () {
      updateCmpCount();
      updateHash();
    });
  });
  tbody.querySelectorAll('button[data-detail-slug]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      openDetailDrawer(btn.dataset.detailSlug);
    });
  });
}

if (checkAll) {
  checkAll.addEventListener('change', function () {
    tbody.querySelectorAll('input.compare-cb').forEach(function (c) { c.checked = checkAll.checked; });
    updateCmpCount();
    updateHash();
  });
}

/* Changelog & Alerts strip */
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
    '<span class="alert-chip">Price drops: ' + esc(s.price_drop_count || 0) + '</span>';
  strip.hidden = false;
}

async function loadExtras() {
  try {
    var cl = await fetch('data/changelog.json', {credentials: 'same-origin', cache: 'no-cache'});
    if (cl.ok) renderChangelog(await cl.json());
  } catch (_) {}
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

  var sorted = allModels.slice().sort(function (a, b) {
    return ((b.composite || {}).intelligence_index_v4_1 || -1) - ((a.composite || {}).intelligence_index_v4_1 || -1);
  });
  tbody.innerHTML = sorted.map(function (m, i) { return buildRow(m, i + 1); }).join('\n');

  if (data.scraped_at && window.ModelCompassNav) {
    ModelCompassNav.checkStaleness(data.scraped_at);
  }
  bindRowEvents();
  applyColumnVisibility();

  if (!isRefresh) {
    sortI = 8; sortAsc = false;
    var intelTh = document.querySelector('th[data-i="8"]');
    if (intelTh) {
      document.querySelectorAll('th').forEach(function (h) {
        h.classList.remove('sorted');
        var arrow = h.querySelector('.sort-arrow');
        if (arrow) arrow.remove();
      });
      intelTh.classList.add('sorted');
      var arrow = document.createElement('span');
      arrow.className = 'sort-arrow';
      arrow.textContent = ' ↓';
      intelTh.appendChild(arrow);
    }
    var sortStateEl = document.getElementById('table-sort-state');
    if (sortStateEl) {
      sortStateEl.textContent = '';
      sortStateEl.appendChild(document.createTextNode('Sorted: '));
      var b = document.createElement('b');
      b.textContent = 'Intelligence';
      sortStateEl.appendChild(b);
      sortStateEl.appendChild(document.createTextNode(' ↓'));
    }
  } else {
    applyFilter();
  }
}

async function loadModels(isRefresh) {
  try {
    var res = await fetch('data/models.json', {credentials: 'same-origin', cache: 'no-cache'});
    if (!res.ok) throw new Error('HTTP ' + res.status);
    var data = await res.json();
    if (!data || !Array.isArray(data.models)) throw new Error('Invalid models payload');
    if (data.models.length > 5000) throw new Error('Models payload exceeds safe display limit');
    if (isRefresh && loadedScrapedAt && data.scraped_at === loadedScrapedAt) return;
    loadedScrapedAt = data.scraped_at || null;
    renderModelsTable(data, Boolean(isRefresh));
    await loadExtras();
  } catch (e) {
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

loadModels().then(function () {
  if (location.hash) applyHashState();
  else { resetAllFilterInputs(); applyFilter(); }
  scheduleAutoRefresh();
});
