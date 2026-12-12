/* ============================================================
 * 工具仓 · 话单分析（CDR）
 * 数据全程在本机浏览器内解析，不发起任何网络请求
 * ============================================================ */
(function () {
  'use strict';

  var $ = function (sel) { return document.querySelector(sel); };
  var $$ = function (sel) { return Array.prototype.slice.call(document.querySelectorAll(sel)); };

  /* ---------------- 常量 ---------------- */
  var DAY_START = 9;    // 白天起点 09:00
  var DAY_END = 21;     // 夜间起点 21:00
  var TOP_N = 20;
  var PAGE_SIZE = 100;

  var FIELD_ALIAS = {
    peer: ['对方号码'],
    dur: ['通话时长', '通话时长(秒)', '时长'],
    start: ['开始时间', '通话开始时间'],
    event: ['事件类型'],
    lac: ['LAC'],
    ci: ['CI'],
    lat: ['基站纬度', '纬度'],
    lng: ['基站经度', '经度'],
    imei: ['IMEI'],
    imsi: ['IMSI'],
    owner: ['用户号码', '本机号码']
  };

  /* ---------------- 状态 ---------------- */
  var state = {
    fileName: '',
    fileSize: 0,
    phone: '',
    owner: '',
    headers: [],
    rows: [],
    seq: 0,
    cleaned: false,
    lastClean: null,
    tab: 'peers',
    monthYear: '',
    topMetric: 'count',
    topGrain: 'year',
    topPeriod: '',
    ready: false
  };

  var grids = {};

  /* ---------------- 通用工具 ---------------- */
  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function toast(message, type) {
    var wrap = $('#toast-wrap');
    if (!wrap) return;
    var box = el('div', 'toast' + (type === 'error' ? ' error' : ''));
    box.textContent = message;
    wrap.appendChild(box);
    setTimeout(function () {
      box.classList.add('hide');
      setTimeout(function () { box.remove(); }, 300);
    }, 2600);
  }

  function formatSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / 1024 / 1024).toFixed(2) + ' MB';
  }

  function pad2(n) { return n < 10 ? '0' + n : String(n); }

  function fmtDuration(sec) {
    sec = Math.round(sec || 0);
    if (sec <= 0) return '0 秒';
    var h = Math.floor(sec / 3600);
    var m = Math.floor((sec % 3600) / 60);
    var s = sec % 60;
    var out = [];
    if (h) out.push(h + ' 小时');
    if (m) out.push(m + ' 分');
    if (s) out.push(s + ' 秒');
    return out.join(' ');
  }

  function fmtDurationShort(sec) {
    sec = Math.round(sec || 0);
    if (sec <= 0) return '0 秒';
    if (sec < 60) return sec + ' 秒';
    var h = Math.floor(sec / 3600);
    var m = Math.floor((sec % 3600) / 60);
    var s = sec % 60;
    if (h) return h + '时' + pad2(m) + '分';
    return m + '分' + pad2(s) + '秒';
  }

  function fmtDate(d) {
    if (!d) return '—';
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function fmtPercent(part, total) {
    if (!total) return '0%';
    return (part / total * 100).toFixed(1) + '%';
  }

  /* ---------------- CSV 解析 ---------------- */
  function decodeBytes(buffer) {
    var bytes = new Uint8Array(buffer);
    var encodings = ['gb18030', 'utf-8'];
    for (var i = 0; i < encodings.length; i++) {
      try { return new TextDecoder(encodings[i]).decode(bytes); } catch (e) { /* 换下一个编码 */ }
    }
    var out = '';
    for (var j = 0; j < bytes.length; j++) out += String.fromCharCode(bytes[j]);
    return out;
  }

  // 话单单元格是 "值\t" 形式，统一清掉尾随制表符
  function cleanCell(raw) {
    return String(raw == null ? '' : raw).replace(/[\t\r\n]+/g, ' ').trim();
  }

  function parseCsv(text) {
    var rows = [];
    var row = [];
    var cell = '';
    var inQuotes = false;
    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i);
      if (inQuotes) {
        if (ch === '"') {
          if (text.charAt(i + 1) === '"') { cell += '"'; i++; }
          else inQuotes = false;
        } else {
          cell += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(cell); cell = '';
      } else if (ch === '\r') {
        /* 忽略 */
      } else if (ch === '\n') {
        row.push(cell); rows.push(row); row = []; cell = '';
      } else {
        cell += ch;
      }
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }

  function normalizeHeader(name) {
    return cleanCell(name).replace(/\s+/g, '');
  }

  function indexOfField(headers, field) {
    var names = FIELD_ALIAS[field];
    var i, j;
    for (i = 0; i < names.length; i++) {
      for (j = 0; j < headers.length; j++) {
        if (headers[j] === names[i]) return j;
      }
    }
    for (i = 0; i < names.length; i++) {
      for (j = 0; j < headers.length; j++) {
        if (headers[j].indexOf(names[i]) !== -1) return j;
      }
    }
    return -1;
  }

  function parseStart(text) {
    var m = /^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/.exec(text);
    if (!m) return null;
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]),
      Number(m[4] || 0), Number(m[5] || 0), Number(m[6] || 0));
  }

  function phoneFromName(name) {
    var m = /\((\d{6,15})\)/.exec(name || '');
    return m ? m[1] : '';
  }

  /* ---------------- 导入 ---------------- */
  function loadFile(file) {
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () { ingest(file, decodeBytes(reader.result)); };
    reader.onerror = function () { toast('文件读取失败', 'error'); };
    reader.readAsArrayBuffer(file);
  }

  function ingest(file, text) {
    var raw = parseCsv(text);
    if (!raw.length) { toast('文件内容为空', 'error'); return; }

    var headers = raw[0].map(normalizeHeader);
    var map = {};
    Object.keys(FIELD_ALIAS).forEach(function (key) { map[key] = indexOfField(headers, key); });
    if (map.peer < 0 || map.start < 0) {
      toast('未识别到「对方号码」或「开始时间」列，请确认为 HD(手机号码).csv 格式', 'error');
      return;
    }

    var rows = [];
    for (var i = 1; i < raw.length; i++) {
      var cells = raw[i];
      if (!cells.length) continue;
      var nonEmpty = false;
      for (var c = 0; c < cells.length; c++) {
        if (cleanCell(cells[c])) { nonEmpty = true; break; }
      }
      if (!nonEmpty) continue;

      var pick = function (field) {
        var idx = map[field];
        return idx >= 0 ? cleanCell(cells[idx]) : '';
      };
      var startText = pick('start');
      var start = parseStart(startText);
      if (!start) continue;

      state.seq += 1;
      rows.push({
        id: state.seq,
        rowNo: i,
        peer: pick('peer'),
        dur: Math.max(0, Math.round(Number(pick('dur')) || 0)),
        startText: startText,
        start: start,
        event: pick('event'),
        lac: pick('lac'),
        ci: pick('ci'),
        lat: pick('lat'),
        lng: pick('lng'),
        imei: pick('imei'),
        imsi: pick('imsi'),
        removed: false,
        reason: ''
      });
    }
    if (!rows.length) { toast('没有解析到有效记录', 'error'); return; }

    var owner = '';
    if (map.owner >= 0) {
      for (var k = 1; k < raw.length; k++) {
        var v = cleanCell(raw[k][map.owner]);
        if (v) { owner = v; break; }
      }
    }

    state.fileName = file.name;
    state.fileSize = file.size;
    state.headers = headers;
    state.rows = rows;
    state.cleaned = false;
    state.lastClean = null;
    state.phone = phoneFromName(file.name) || owner;
    state.owner = '';
    state.monthYear = '';
    state.topPeriod = '';

    $('#cdr-owner').value = '';
    $('#cdr-phone-chip').textContent = state.phone || '未识别号码';
    $('#cdr-owner-name').textContent = '未命名机主';
    $('#cdr-file-meta').textContent = rows.length + ' 条记录 · ' + formatSize(file.size) +
      ' · ' + fmtDate(rows[0].start) + ' ~ ' + fmtDate(rows[rows.length - 1].start);

    $('#cdr-import-panel').classList.add('hidden');
    $('#cdr-analysis').classList.remove('hidden');
    $('#cdr-clean-result').classList.add('hidden');
    $('#cdr-clean-hint').textContent = '清洗前请先确认数据已正确导入';

    resetCharts();
    renderAll();
    toast('已导入 ' + rows.length + ' 条话单记录');
    setTimeout(function () {
      var target = $('#cdr-analysis');
      if (target && target.scrollIntoView) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
  }

  /* ---------------- 数据视图 ---------------- */
  function cleanedRows() {
    return state.rows.filter(function (r) { return !r.removed; });
  }

  function nightRows() {
    return cleanedRows().filter(function (r) {
      var h = r.start.getHours();
      return h >= DAY_END || h < DAY_START;
    });
  }

  /* ---------------- 表格组件 ---------------- */
  function createGrid(config) {
    var grid = {
      table: config.table,
      pager: config.pager,
      columns: config.columns,
      pageSize: config.pageSize || PAGE_SIZE,
      filterKey: config.filterKey || 'peer',
      sort: config.sort || null,
      page: 1,
      filter: '',
      rows: []
    };
    grid.render = function () { renderGrid(grid); };
    return grid;
  }

  function sortRows(rows, sort, columns) {
    if (!sort) return rows;
    var col = null;
    for (var i = 0; i < columns.length; i++) {
      if (columns[i].key === sort.key) col = columns[i];
    }
    if (!col || !col.sortValue) return rows;
    var out = rows.slice();
    out.sort(function (a, b) {
      var va = col.sortValue(a);
      var vb = col.sortValue(b);
      if (sort.dir === 'asc') return va > vb ? 1 : (va < vb ? -1 : 0);
      return va < vb ? 1 : (va > vb ? -1 : 0);
    });
    return out;
  }

  function renderGrid(grid) {
    var rows = grid.rows;
    if (grid.filter) {
      var needle = grid.filter.toLowerCase();
      rows = rows.filter(function (r) {
        return String(r[grid.filterKey] || '').toLowerCase().indexOf(needle) !== -1;
      });
    }
    rows = sortRows(rows, grid.sort, grid.columns);

    var total = rows.length;
    var pages = Math.max(1, Math.ceil(total / grid.pageSize));
    if (grid.page > pages) grid.page = pages;
    if (grid.page < 1) grid.page = 1;
    var start = (grid.page - 1) * grid.pageSize;
    var slice = rows.slice(start, start + grid.pageSize);

    var table = grid.table;
    table.innerHTML = '';

    var thead = el('thead');
    var hrow = el('tr');
    grid.columns.forEach(function (col) {
      var mark = '';
      if (grid.sort && grid.sort.key === col.key) mark = grid.sort.dir === 'asc' ? ' ▲' : ' ▼';
      var th = el('th', (col.cls || '') + (col.sortValue ? ' sortable' : ''), col.title + mark);
      if (col.sortValue) {
        th.addEventListener('click', function () {
          if (grid.sort && grid.sort.key === col.key) {
            grid.sort.dir = grid.sort.dir === 'asc' ? 'desc' : 'asc';
          } else {
            grid.sort = { key: col.key, dir: 'desc' };
          }
          grid.page = 1;
          renderGrid(grid);
        });
      }
      hrow.appendChild(th);
    });
    thead.appendChild(hrow);
    table.appendChild(thead);

    var tbody = el('tbody');
    if (!slice.length) {
      var emptyRow = el('tr');
      var emptyCell = el('td', 'empty-cell', '暂无数据');
      emptyCell.setAttribute('colspan', String(grid.columns.length));
      emptyRow.appendChild(emptyCell);
      tbody.appendChild(emptyRow);
    }
    slice.forEach(function (row, index) {
      var tr = el('tr');
      grid.columns.forEach(function (col) {
        tr.appendChild(el('td', col.cls || '', col.text(row, start + index)));
      });
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);

    var pager = grid.pager;
    if (!pager) return;
    pager.innerHTML = '';
    pager.appendChild(el('span', 'cdr-pager-info', '共 ' + total + ' 条 · 第 ' + grid.page + ' / ' + pages + ' 页'));
    var prev = el('button', 'cdr-pager-btn', '上一页');
    prev.type = 'button';
    prev.disabled = grid.page <= 1;
    prev.addEventListener('click', function () { grid.page -= 1; renderGrid(grid); });
    var next = el('button', 'cdr-pager-btn', '下一页');
    next.type = 'button';
    next.disabled = grid.page >= pages;
    next.addEventListener('click', function () { grid.page += 1; renderGrid(grid); });
    pager.appendChild(prev);
    pager.appendChild(next);
  }

  /* ---------------- 列定义 ---------------- */
  function recordColumns() {
    return [
      { key: 'rowNo', title: '#', cls: 'rowno', text: function (r) { return String(r.rowNo); }, sortValue: function (r) { return r.rowNo; } },
      { key: 'peer', title: '对方号码', text: function (r) { return r.peer || '—'; }, sortValue: function (r) { return r.peer; } },
      { key: 'dur', title: '通话时长', text: function (r) { return fmtDurationShort(r.dur); }, sortValue: function (r) { return r.dur; } },
      { key: 'start', title: '开始时间', text: function (r) { return r.startText; }, sortValue: function (r) { return r.start.getTime(); } },
      { key: 'event', title: '事件类型', text: function (r) { return r.event || '—'; }, sortValue: function (r) { return r.event; } },
      { key: 'lac', title: 'LAC', text: function (r) { return r.lac || '—'; }, sortValue: function (r) { return r.lac; } },
      { key: 'ci', title: 'CI', text: function (r) { return r.ci || '—'; }, sortValue: function (r) { return r.ci; } },
      {
        key: 'base', title: '基站经纬度', cls: 'cdr-dim', text: function (r) {
          var v = (r.lat || '') + (r.lat && r.lng ? ', ' : '') + (r.lng || '');
          return v || '—';
        }
      },
      { key: 'imei', title: 'IMEI', cls: 'cdr-dim', text: function (r) { return r.imei || '—'; } }
    ];
  }

  function peerColumns() {
    return [
      { key: 'peer', title: '对方号码', text: function (x) { return x.peer; }, sortValue: function (x) { return x.peer; } },
      { key: 'count', title: '通话次数', text: function (x) { return x.count + ' 次'; }, sortValue: function (x) { return x.count; } },
      { key: 'dur', title: '通话时长', text: function (x) { return fmtDuration(x.dur); }, sortValue: function (x) { return x.dur; } },
      { key: 'avg', title: '平均时长', text: function (x) { return fmtDurationShort(x.avg); }, sortValue: function (x) { return x.avg; } },
      { key: 'first', title: '首次通话', cls: 'cdr-dim', text: function (x) { return fmtDate(x.first); }, sortValue: function (x) { return x.first.getTime(); } },
      { key: 'last', title: '最近通话', cls: 'cdr-dim', text: function (x) { return fmtDate(x.last); }, sortValue: function (x) { return x.last.getTime(); } }
    ];
  }

  function periodColumns(label) {
    return [
      { key: 'key', title: label, text: function (x) { return x.key; }, sortValue: function (x) { return x.key; } },
      { key: 'count', title: '通话次数', text: function (x) { return x.count + ' 次'; }, sortValue: function (x) { return x.count; } },
      { key: 'dur', title: '通话时长', text: function (x) { return fmtDuration(x.dur); }, sortValue: function (x) { return x.dur; } },
      { key: 'avg', title: '平均时长', text: function (x) { return x.count ? fmtDurationShort(x.avg) : '—'; }, sortValue: function (x) { return x.avg; } },
      { key: 'peers', title: '对方号码数', text: function (x) { return x.peerCount + ' 个'; }, sortValue: function (x) { return x.peerCount; } }
    ];
  }

  function cleanColumns() {
    return [
      { key: 'rowNo', title: '#', cls: 'rowno', text: function (r) { return String(r.rowNo); }, sortValue: function (r) { return r.rowNo; } },
      { key: 'peer', title: '对方号码', text: function (r) { return r.peer || '—'; } },
      { key: 'dur', title: '通话时长', text: function (r) { return fmtDurationShort(r.dur); }, sortValue: function (r) { return r.dur; } },
      { key: 'start', title: '开始时间', text: function (r) { return r.startText; }, sortValue: function (r) { return r.start.getTime(); } },
      { key: 'event', title: '事件类型', text: function (r) { return r.event || '—'; } },
      { key: 'reason', title: '删除原因', cls: 'cdr-dim', text: function (r) { return r.reason; } }
    ];
  }

  /* ---------------- 聚合 ---------------- */
  function aggregateByPeer(rows) {
    var map = {};
    var order = [];
    rows.forEach(function (r) {
      var key = r.peer || '未知号码';
      var item = map[key];
      if (!item) {
        item = map[key] = { peer: key, count: 0, dur: 0, first: r.start, last: r.start };
        order.push(key);
      }
      item.count += 1;
      item.dur += r.dur;
      if (r.start < item.first) item.first = r.start;
      if (r.start > item.last) item.last = r.start;
    });
    return order.map(function (key) {
      var item = map[key];
      item.avg = item.count ? item.dur / item.count : 0;
      return item;
    });
  }

  function ymSeries() {
    var map = {};
    var rows = cleanedRows();
    var minKey = '';
    var maxKey = '';
    rows.forEach(function (r) {
      var key = r.start.getFullYear() + '-' + pad2(r.start.getMonth() + 1);
      var item = map[key];
      if (!item) { item = map[key] = { key: key, count: 0, dur: 0, peers: {} }; }
      item.count += 1;
      item.dur += r.dur;
      item.peers[r.peer || '未知号码'] = 1;
      if (!minKey || key < minKey) minKey = key;
      if (!maxKey || key > maxKey) maxKey = key;
    });
    if (!minKey) return [];

    var out = [];
    var year = Number(minKey.slice(0, 4));
    var month = Number(minKey.slice(5, 7));
    var endYear = Number(maxKey.slice(0, 4));
    var endMonth = Number(maxKey.slice(5, 7));
    while (year < endYear || (year === endYear && month <= endMonth)) {
      var key = year + '-' + pad2(month);
      var item = map[key];
      out.push({
        key: key,
        count: item ? item.count : 0,
        dur: item ? item.dur : 0,
        peerCount: item ? Object.keys(item.peers).length : 0,
        avg: item && item.count ? item.dur / item.count : 0
      });
      month += 1;
      if (month > 12) { month = 1; year += 1; }
    }
    return out;
  }

  function yearMonthMap() {
    var map = {};
    ymSeries().forEach(function (x) { map[x.key] = x; });
    return map;
  }

  function availableYears() {
    var seen = {};
    var out = [];
    cleanedRows().forEach(function (r) {
      var y = String(r.start.getFullYear());
      if (!seen[y]) { seen[y] = 1; out.push(y); }
    });
    out.sort();
    return out;
  }

  function monthSlots(year) {
    var map = yearMonthMap();
    var out = [];
    for (var m = 1; m <= 12; m++) {
      var key = year + '-' + pad2(m);
      var item = map[key];
      out.push({
        key: key,
        month: m,
        count: item ? item.count : 0,
        dur: item ? item.dur : 0,
        peerCount: item ? item.peerCount : 0,
        avg: item ? item.avg : 0
      });
    }
    return out;
  }

  function topPeers(metric, period, grain) {
    var rows = cleanedRows().filter(function (r) {
      if (!period) return true;
      var key = grain === 'month'
        ? r.start.getFullYear() + '-' + pad2(r.start.getMonth() + 1)
        : String(r.start.getFullYear());
      return key === period;
    });
    var list = aggregateByPeer(rows);
    list.sort(function (a, b) {
      var va = metric === 'duration' ? a.dur : a.count;
      var vb = metric === 'duration' ? b.dur : b.count;
      if (vb !== va) return vb - va;
      return b.dur - a.dur;
    });
    return list.slice(0, TOP_N);
  }

  function periodOptions(grain) {
    if (grain === 'year') return availableYears();
    return ymSeries().map(function (x) { return x.key; });
  }

  /* ---------------- 一键清洗 ---------------- */
  function runClean() {
    if (!state.rows.length) { toast('请先导入话单文件', 'error'); return; }

    var removed = [];
    var zero = 0;
    var dup = 0;

    state.rows.forEach(function (r) {
      if (r.removed) return;
      if (r.dur <= 0) {
        r.removed = true;
        r.reason = '通话时长为 0';
        zero += 1;
        removed.push(r);
      }
    });

    var buckets = {};
    var order = [];
    state.rows.forEach(function (r) {
      if (r.removed) return;
      var key = [r.peer, r.dur, r.startText, r.event].join('\u0001');
      if (!buckets[key]) { buckets[key] = []; order.push(key); }
      buckets[key].push(r);
    });

    order.forEach(function (key) {
      var list = buckets[key];
      if (list.length < 2) return;
      var keep = list[0];
      var score = completeness(keep);
      for (var i = 1; i < list.length; i++) {
        var s = completeness(list[i]);
        if (s > score) { keep = list[i]; score = s; }
      }
      list.forEach(function (r) {
        if (r === keep) return;
        r.removed = true;
        r.reason = '重复记录';
        dup += 1;
        removed.push(r);
      });
    });

    state.cleaned = true;
    state.lastClean = { zero: zero, dup: dup, removed: removed };

    var remain = cleanedRows().length;
    var summary = $('#cdr-clean-summary');
    if (!removed.length) {
      summary.className = 'batch-summary ok';
      summary.textContent = '没有需要清洗的记录，当前 ' + remain + ' 条数据已是干净状态。';
      $('#cdr-clean-result').classList.add('hidden');
    } else {
      summary.className = 'batch-summary bad';
      summary.innerHTML = '已删除零时长记录 <span class="hl">' + zero + '</span> 条、' +
        '重复记录 <span class="hl">' + dup + '</span> 条，' +
        '剩余 <span class="hl">' + remain + '</span> 条有效通话，后续统计均以此为准。';
      $('#cdr-clean-result').classList.remove('hidden');
      grids.clean.rows = removed;
      grids.clean.page = 1;
      grids.clean.render();
      $('#cdr-clean-count-note').textContent = '共 ' + removed.length + ' 条';
    }

    $('#cdr-clean-hint').textContent = '已清洗 · 当前有效记录 ' + remain + ' 条';
    resetCharts();
    renderAll();
    toast('清洗完成，剩余 ' + remain + ' 条有效记录');
  }

  function completeness(row) {
    var fields = [row.imei, row.imsi, row.lac, row.ci, row.lat, row.lng, row.event];
    var n = 0;
    for (var i = 0; i < fields.length; i++) if (fields[i]) n++;
    return n;
  }

  /* ---------------- 图表 ---------------- */
  function chartBox(box) {
    box.innerHTML = '';
    box.classList.remove('hidden');
    return box;
  }

  function renderBars(box, title, items, opts) {
    opts = opts || {};
    box.appendChild(el('div', 'cdr-chart-title', title));
    if (!items.length) {
      box.appendChild(el('div', 'cdr-empty-hint', '暂无数据'));
      return;
    }
    var max = 0;
    items.forEach(function (it) { if (it.value > max) max = it.value; });
    var wrap = el('div', 'cdr-bars');
    items.forEach(function (it) {
      var row = el('div', 'cdr-bar-row');
      row.appendChild(el('span', 'cdr-bar-label', it.label));
      var track = el('div', 'cdr-bar-track');
      var fill = el('div', 'cdr-bar-fill' + (opts.alt ? ' alt' : ''));
      fill.style.width = (max ? Math.max(2, it.value / max * 100) : 2) + '%';
      track.appendChild(fill);
      row.appendChild(track);
      row.appendChild(el('span', 'cdr-bar-value', it.text));
      wrap.appendChild(row);
    });
    box.appendChild(wrap);
  }

  // 固定宽度柱状图：value 为 0 的月份留空，不会把其它柱子拉宽
  function renderColumns(box, title, items, opts) {
    opts = opts || {};
    box.appendChild(el('div', 'cdr-chart-title', title));
    if (!items.length) {
      box.appendChild(el('div', 'cdr-empty-hint', '暂无数据'));
      return;
    }
    var max = 0;
    items.forEach(function (it) { if (it.value > max) max = it.value; });
    var wrap = el('div', 'cdr-columns');
    items.forEach(function (it) {
      var col = el('div', 'cdr-col');
      var hasValue = it.value > 0;
      col.appendChild(el('span', 'cdr-col-value', hasValue ? it.text : ''));
      var bar = el('div', 'cdr-col-bar' + (opts.alt ? ' alt' : ''));
      bar.style.height = hasValue ? Math.max(3, it.value / max * 132) + 'px' : '0px';
      col.appendChild(bar);
      col.appendChild(el('span', 'cdr-col-label', it.label));
      wrap.appendChild(col);
    });
    box.appendChild(wrap);
  }

  function resetCharts() {
    ['#cdr-peer-chart-box', '#cdr-ym-chart-box', '#cdr-month-chart-box',
      '#cdr-top-chart-box', '#cdr-night-chart-box'].forEach(function (sel) {
      var box = $(sel);
      if (box) { box.innerHTML = ''; box.classList.add('hidden'); }
    });
  }

  function drawPeerChart() {
    var box = chartBox($('#cdr-peer-chart-box'));
    var all = aggregateByPeer(cleanedRows());
    var byCount = all.slice().sort(function (a, b) {
      return b.count - a.count || b.dur - a.dur;
    }).slice(0, TOP_N);
    var byDur = all.slice().sort(function (a, b) {
      return b.dur - a.dur || b.count - a.count;
    }).slice(0, TOP_N);
    renderBars(box, 'TOP ' + TOP_N + ' · 通话次数', byCount.map(function (x) {
      return { label: x.peer, value: x.count, text: x.count + ' 次' };
    }));
    renderBars(box, 'TOP ' + TOP_N + ' · 通话时长', byDur.map(function (x) {
      return { label: x.peer, value: x.dur, text: fmtDurationShort(x.dur) };
    }), { alt: true });
  }

  function drawYmChart() {
    var box = chartBox($('#cdr-ym-chart-box'));
    var list = ymSeries();
    renderColumns(box, '各年月通话次数', list.map(function (x) {
      return { label: x.key, value: x.count, text: String(x.count) };
    }));
    renderColumns(box, '各年月通话时长（分钟）', list.map(function (x) {
      return { label: x.key, value: Math.round(x.dur / 60), text: String(Math.round(x.dur / 60)) };
    }), { alt: true });
  }

  function drawMonthChart() {
    var box = chartBox($('#cdr-month-chart-box'));
    var year = $('#cdr-month-year').value || state.monthYear;
    var list = monthSlots(year);
    renderColumns(box, year + ' 年 · 月度通话次数', list.map(function (x) {
      return { label: x.month + '月', value: x.count, text: String(x.count) };
    }));
    renderColumns(box, year + ' 年 · 月度通话时长（分钟）', list.map(function (x) {
      return { label: x.month + '月', value: Math.round(x.dur / 60), text: String(Math.round(x.dur / 60)) };
    }), { alt: true });
  }

  function drawTopChart() {
    var box = chartBox($('#cdr-top-chart-box'));
    var list = grids.top.rows;
    var byDuration = state.topMetric === 'duration';
    var title = state.topPeriod + (state.topGrain === 'year' ? ' 年' : '') + ' · TOP ' + TOP_N;
    renderBars(box, title, list.map(function (x) {
      return {
        label: x.peer,
        value: byDuration ? x.dur : x.count,
        text: byDuration ? fmtDurationShort(x.dur) : x.count + ' 次'
      };
    }), { alt: byDuration });
  }

  function drawNightChart() {
    var box = chartBox($('#cdr-night-chart-box'));
    var all = aggregateByPeer(nightRows());
    var byCount = all.slice().sort(function (a, b) {
      return b.count - a.count || b.dur - a.dur;
    }).slice(0, TOP_N);
    var byDur = all.slice().sort(function (a, b) {
      return b.dur - a.dur || b.count - a.count;
    }).slice(0, TOP_N);
    renderBars(box, '夜间 TOP ' + TOP_N + ' · 通话次数', byCount.map(function (x) {
      return { label: x.peer, value: x.count, text: x.count + ' 次' };
    }));
    renderBars(box, '夜间 TOP ' + TOP_N + ' · 通话时长', byDur.map(function (x) {
      return { label: x.peer, value: x.dur, text: fmtDurationShort(x.dur) };
    }), { alt: true });
  }

  /* ---------------- 渲染 ---------------- */
  function renderOverview() {
    var rows = cleanedRows();
    var totalDur = 0;
    var peers = {};
    var night = 0;
    rows.forEach(function (r) {
      totalDur += r.dur;
      peers[r.peer || '未知号码'] = 1;
      var h = r.start.getHours();
      if (h >= DAY_END || h < DAY_START) night += 1;
    });
    $('#cdr-ov-count').textContent = String(rows.length);
    $('#cdr-ov-dur').textContent = String(Math.round(totalDur / 60));
    $('#cdr-ov-peers').textContent = String(Object.keys(peers).length);
    $('#cdr-ov-night').textContent = String(night);
  }

  function renderDetail() {
    grids.detail.rows = cleanedRows();
    grids.detail.render();
    $('#cdr-detail-hint').textContent = state.cleaned
      ? '已清洗 · 共 ' + grids.detail.rows.length + ' 条'
      : '尚未清洗 · 共 ' + grids.detail.rows.length + ' 条';
  }

  function renderPeer() {
    grids.peer.rows = aggregateByPeer(cleanedRows());
    grids.peer.render();
    $('#cdr-peer-hint').textContent = '共 ' + grids.peer.rows.length + ' 个对方号码';
  }

  function renderYm() {
    grids.ym.rows = ymSeries();
    grids.ym.render();
  }

  function renderMonth() {
    var years = availableYears();
    var select = $('#cdr-month-year');
    if (select.getAttribute('data-years') !== years.join(',')) {
      select.innerHTML = '';
      years.forEach(function (y) {
        var opt = el('option', '', y + ' 年');
        opt.value = y;
        select.appendChild(opt);
      });
      select.setAttribute('data-years', years.join(','));
      if (years.indexOf(state.monthYear) === -1) {
        state.monthYear = years.length ? years[years.length - 1] : '';
      }
      select.value = state.monthYear;
    }
    var year = select.value || state.monthYear;
    state.monthYear = year;
    grids.month.rows = year ? monthSlots(year) : [];
    grids.month.render();
  }

  function renderTop() {
    var grain = state.topGrain;
    var periods = periodOptions(grain);
    var select = $('#cdr-top-period');
    if (select.getAttribute('data-periods') !== periods.join(',')) {
      select.innerHTML = '';
      periods.forEach(function (p) {
        var opt = el('option', '', grain === 'month' ? p : p + ' 年');
        opt.value = p;
        select.appendChild(opt);
      });
      select.setAttribute('data-periods', periods.join(','));
      if (periods.indexOf(state.topPeriod) === -1) {
        state.topPeriod = periods.length ? periods[periods.length - 1] : '';
      }
      select.value = state.topPeriod;
    }
    state.topPeriod = select.value || '';
    grids.top.rows = topPeers(state.topMetric, state.topPeriod, grain);
    grids.top.page = 1;
    grids.top.render();
  }

  function renderNight() {
    var rows = nightRows();
    var totalDur = 0;
    var peers = {};
    rows.forEach(function (r) {
      totalDur += r.dur;
      peers[r.peer || '未知号码'] = 1;
    });
    $('#cdr-night-summary').textContent = '夜间通话 ' + rows.length + ' 次 · ' +
      fmtDuration(totalDur) + ' · ' + Object.keys(peers).length + ' 个对方号码';

    grids.nightPeer.rows = aggregateByPeer(rows);
    grids.nightPeer.render();
    grids.nightRec.rows = rows;
    grids.nightRec.render();
    $('#cdr-night-hint').textContent = '共 ' + rows.length + ' 条夜间记录';
  }

  function renderAll() {
    renderOverview();
    renderDetail();
    renderPeer();
    renderYm();
    renderMonth();
    renderTop();
    renderNight();
  }

  function switchTab(tab) {
    state.tab = tab;
    $$('#cdr-tabs button').forEach(function (btn) {
      var on = btn.getAttribute('data-cdr-tab') === tab;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    ['peers', 'ym', 'month', 'top', 'night'].forEach(function (key) {
      var panel = $('#cdr-tab-' + key);
      if (panel) panel.classList.toggle('hidden', key !== tab);
    });
  }

  /* ---------------- 事件绑定 ---------------- */
  function bindImport() {
    var zone = $('#cdr-dropzone');
    var input = $('#cdr-file-input');

    zone.addEventListener('click', function () { input.click(); });
    zone.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); }
    });
    input.addEventListener('change', function () {
      if (input.files && input.files[0]) loadFile(input.files[0]);
      input.value = '';
    });

    ['dragenter', 'dragover'].forEach(function (type) {
      zone.addEventListener(type, function (e) {
        e.preventDefault();
        zone.classList.add('drag-over');
      });
    });
    ['dragleave', 'drop'].forEach(function (type) {
      zone.addEventListener(type, function (e) {
        e.preventDefault();
        zone.classList.remove('drag-over');
      });
    });
    zone.addEventListener('drop', function (e) {
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
        loadFile(e.dataTransfer.files[0]);
      }
    });

    $('#cdr-reimport').addEventListener('click', function () {
      $('#cdr-analysis').classList.add('hidden');
      $('#cdr-import-panel').classList.remove('hidden');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });

    $('#cdr-owner').addEventListener('input', function () {
      state.owner = this.value.trim();
      $('#cdr-owner-name').textContent = state.owner || '未命名机主';
    });
  }

  function bindClean() {
    $('#cdr-clean-run').addEventListener('click', runClean);
  }

  function bindDetail() {
    $('#cdr-detail-filter').addEventListener('input', function () {
      grids.detail.filter = this.value.trim();
      grids.detail.page = 1;
      grids.detail.render();
    });
  }

  function bindStats() {
    $$('#cdr-tabs button').forEach(function (btn) {
      btn.addEventListener('click', function () {
        switchTab(btn.getAttribute('data-cdr-tab'));
      });
    });

    $('#cdr-peer-chart').addEventListener('click', drawPeerChart);
    $('#cdr-ym-chart').addEventListener('click', drawYmChart);

    $('#cdr-month-year').addEventListener('change', function () {
      state.monthYear = this.value;
      renderMonth();
      if (!$('#cdr-month-chart-box').classList.contains('hidden')) drawMonthChart();
    });
    $('#cdr-month-chart').addEventListener('click', drawMonthChart);

    $('#cdr-top-metric').addEventListener('change', function () {
      state.topMetric = this.value;
      renderTop();
      if (!$('#cdr-top-chart-box').classList.contains('hidden')) drawTopChart();
    });
    $('#cdr-top-grain').addEventListener('change', function () {
      state.topGrain = this.value;
      state.topPeriod = '';
      $('#cdr-top-period').setAttribute('data-periods', '');
      renderTop();
      if (!$('#cdr-top-chart-box').classList.contains('hidden')) drawTopChart();
    });
    $('#cdr-top-period').addEventListener('change', function () {
      state.topPeriod = this.value;
      renderTop();
      if (!$('#cdr-top-chart-box').classList.contains('hidden')) drawTopChart();
    });
    $('#cdr-top-chart').addEventListener('click', drawTopChart);

    $('#cdr-night-filter').addEventListener('input', function () {
      var value = this.value.trim();
      grids.nightPeer.filter = value;
      grids.nightRec.filter = value;
      grids.nightPeer.page = 1;
      grids.nightRec.page = 1;
      grids.nightPeer.render();
      grids.nightRec.render();
    });
    $('#cdr-night-chart').addEventListener('click', drawNightChart);
  }

  function buildGrids() {
    grids.clean = createGrid({
      table: $('#cdr-clean-table'),
      pager: $('#cdr-clean-pager'),
      columns: cleanColumns(),
      sort: { key: 'rowNo', dir: 'asc' }
    });
    grids.detail = createGrid({
      table: $('#cdr-detail-table'),
      pager: $('#cdr-detail-pager'),
      columns: recordColumns(),
      sort: { key: 'start', dir: 'desc' }
    });
    grids.peer = createGrid({
      table: $('#cdr-peer-table'),
      pager: $('#cdr-peer-pager'),
      columns: peerColumns(),
      sort: { key: 'count', dir: 'desc' }
    });
    grids.ym = createGrid({
      table: $('#cdr-ym-table'),
      pager: null,
      columns: periodColumns('年月'),
      sort: { key: 'key', dir: 'asc' }
    });
    grids.month = createGrid({
      table: $('#cdr-month-table'),
      pager: null,
      columns: periodColumns('月份').map(function (col) {
        if (col.key === 'key') {
          return {
            key: 'month', title: '月份', text: function (x) { return x.month + ' 月'; },
            sortValue: function (x) { return x.month; }
          };
        }
        return col;
      }),
      sort: { key: 'month', dir: 'asc' }
    });
    grids.top = createGrid({
      table: $('#cdr-top-table'),
      pager: null,
      columns: peerColumns().slice(1)
    });
    grids.nightPeer = createGrid({
      table: $('#cdr-night-peer-table'),
      pager: $('#cdr-night-peer-pager'),
      columns: peerColumns(),
      sort: { key: 'count', dir: 'desc' }
    });
    grids.nightRec = createGrid({
      table: $('#cdr-night-table'),
      pager: $('#cdr-night-pager'),
      columns: recordColumns(),
      sort: { key: 'start', dir: 'desc' }
    });
  }

  function activate() {
    if (state.ready) return;
    state.ready = true;
    buildGrids();
    bindImport();
    bindClean();
    bindDetail();
    bindStats();
    switchTab('peers');
  }

  window.CallLog = { activate: activate };
})();
