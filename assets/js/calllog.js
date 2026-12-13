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
    ready: false,
    dim: { year: '', month: '', period: 'all' },
    loc: { year: '', month: '', period: 'all' },
    locFilter: ''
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
    state.phone = phoneFromName(file.name) || owner;
    state.owner = '';
    state.dim = { year: '', month: '', period: 'all' };
    state.loc = { year: '', month: '', period: 'all' };
    state.locFilter = '';

    $('#cdr-owner').value = '';
    $('#cdr-loc-filter').value = '';
    $('#cdr-phone-chip').textContent = state.phone || '未识别号码';
    $('#cdr-owner-name').textContent = '未命名机主';
    $('#cdr-file-meta').textContent = rows.length + ' 条记录 · ' + formatSize(file.size) +
      ' · ' + fmtDate(rows[0].start) + ' ~ ' + fmtDate(rows[rows.length - 1].start);

    $('#cdr-import-panel').classList.add('hidden');
    $('#cdr-analysis').classList.remove('hidden');
    $('#cdr-clean-result').classList.add('hidden');
    $('#cdr-clean-hint').textContent = '清洗前请先确认数据已正确导入';

    buildDimSelects();
    buildLocSelects();
    renderAll();
    toast('已导入 ' + rows.length + ' 条话单记录');
    setTimeout(function () {
      var target = $('#cdr-analysis');
      if (target && target.scrollIntoView) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
  }

  /* ---------------- 数据过滤 ---------------- */
  function cleanedRows() {
    return state.rows.filter(function (r) { return !r.removed; });
  }

  function isNight(row) {
    var h = row.start.getHours();
    return h >= DAY_END || h < DAY_START;
  }

  function dimRows() {
    return filterByDim(cleanedRows(), state.dim);
  }

  function filterByDim(rows, dim) {
    return rows.filter(function (r) {
      if (dim.year && String(r.start.getFullYear()) !== dim.year) return false;
      if (dim.month && (r.start.getMonth() + 1) !== Number(dim.month)) return false;
      if (dim.period === 'night' && !isNight(r)) return false;
      return true;
    });
  }

  function labelOf(dim, needle) {
    var parts = [];
    if (dim.period === 'night') parts.push('夜间');
    if (dim.year) {
      parts.push(dim.month ? dim.year + ' 年 ' + Number(dim.month) + ' 月' : dim.year + ' 年');
    } else {
      parts.push('全部记录');
    }
    if (needle) parts.push('对方 ' + needle);
    return parts.join(' · ');
  }

  function dimLabel() {
    return labelOf(state.dim, '');
  }

  // 明细筛选框里的号码片段：统计卡与折线趋势图跟着它走，TOP 排行仍看整个维度
  function peerNeedle() {
    return (grids.detail && grids.detail.filter ? grids.detail.filter : '').trim().toLowerCase();
  }

  function matchPeer(row) {
    var needle = peerNeedle();
    if (!needle) return true;
    return String(row.peer || '').toLowerCase().indexOf(needle) !== -1;
  }

  function focusLabel() {
    var needle = peerNeedle();
    return needle ? dimLabel() + ' · 对方 ' + needle : dimLabel();
  }

  /* ---------------- 基站地址反查（离线） ---------------- */
  var GEO = (function () {
    var list = window.CDR_GEO || [];
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var p = String(list[i]).split('|');
      if (p.length < 3) continue;
      out.push({ addr: p[0], lng: Number(p[1]), lat: Number(p[2]) });
    }
    return out;
  })();

  var addrCache = {};

  // 徐州范围的道路名格网（其余地区没有数据，只回落到区县）
  var ROADS = (function () {
    var raw = window.CDR_ROADS;
    if (!raw || !raw.cells) return null;
    var map = {};
    var keys = Object.keys(raw.cells);
    for (var i = 0; i < keys.length; i++) map[keys[i]] = raw.cells[keys[i]];
    return { grid: raw.grid, names: raw.names, map: map };
  })();

  function roadNear(lat, lng) {
    if (!ROADS) return '';
    var g = ROADS.grid;
    var cx = Math.floor(lng / g);
    var cy = Math.floor(lat / g);
    for (var r = 0; r <= 1; r++) {
      for (var i = -r; i <= r; i++) {
        for (var j = -r; j <= r; j++) {
          if (r === 1 && Math.abs(i) !== 1 && Math.abs(j) !== 1) continue;
          var hit = ROADS.map[(cx + i) + ',' + (cy + j)];
          if (hit !== undefined) return ROADS.names[hit];
        }
      }
    }
    return '';
  }

  // 0,0 与明显越界的坐标视为无位置（话单里常见空值占位）
  function coordOf(row) {
    var lat = Number(row.lat);
    var lng = Number(row.lng);
    if (!isFinite(lat) || !isFinite(lng)) return null;
    if (!row.lat || !row.lng) return null;
    if (lat < 3 || lat > 54 || lng < 73 || lng > 136) return null;
    return { lat: lat, lng: lng };
  }

  // 最近区县中心点；同一条 100 米内的坐标只算一次
  function addressOf(lat, lng) {
    var key = lat.toFixed(3) + ',' + lng.toFixed(3);
    if (addrCache[key] !== undefined) return addrCache[key];
    var best = '—';
    var bestD = Infinity;
    var k = Math.cos(lat * Math.PI / 180);
    for (var i = 0; i < GEO.length; i++) {
      var dx = (GEO[i].lng - lng) * k;
      var dy = GEO[i].lat - lat;
      var d = dx * dx + dy * dy;
      if (d < bestD) { bestD = d; best = GEO[i].addr; }
    }
    var road = roadNear(lat, lng);
    if (road && best !== '—') best += ' · ' + road + '附近';
    addrCache[key] = best;
    return best;
  }

  function addressOfRow(row) {
    var c = coordOf(row);
    return c ? addressOf(c.lat, c.lng) : '—';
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
      {
        key: 'addr', title: '基站地址',
        text: function (r) { return addressOfRow(r); }
      },
      { key: 'imei', title: 'IMEI', cls: 'cdr-dim', text: function (r) { return r.imei || '—'; } }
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
        item = map[key] = { peer: key, count: 0, dur: 0 };
        order.push(key);
      }
      item.count += 1;
      item.dur += r.dur;
    });
    return order.map(function (key) {
      var item = map[key];
      item.avg = item.count ? item.dur / item.count : 0;
      return item;
    });
  }

  /* ---------------- 位置聚合 ---------------- */
  // 同一个 LAC + CI 视为一个基站位置；缺 LAC/CI 时退回按坐标归并
  function aggregateBySite(rows) {
    var map = {};
    var order = [];
    rows.forEach(function (r) {
      var c = coordOf(r);
      if (!c) return;
      var key = (r.lac || '') + '|' + (r.ci || '');
      if (!r.lac && !r.ci) key = 'c:' + c.lat.toFixed(4) + ',' + c.lng.toFixed(4);
      var item = map[key];
      if (!item) {
        item = map[key] = { lac: r.lac, ci: r.ci, lat: c.lat, lng: c.lng, count: 0, dur: 0 };
        order.push(key);
      }
      item.count += 1;
      item.dur += r.dur;
    });
    return order.map(function (key) {
      var it = map[key];
      it.avg = it.count ? it.dur / it.count : 0;
      it.addr = addressOf(it.lat, it.lng);
      it.coords = it.lat + ', ' + it.lng;
      return it;
    });
  }

  function locationColumns() {
    return [
      { key: 'addr', title: '位置地址', text: function (r) { return r.addr; }, sortValue: function (r) { return r.addr; } },
      { key: 'coords', title: '基站经纬度', cls: 'cdr-dim', text: function (r) { return r.coords; } },
      { key: 'lac', title: 'LAC', text: function (r) { return r.lac || '—'; }, sortValue: function (r) { return r.lac || ''; } },
      { key: 'ci', title: 'CI', text: function (r) { return r.ci || '—'; }, sortValue: function (r) { return r.ci || ''; } },
      { key: 'count', title: '通话次数', text: function (r) { return r.count + ' 次'; }, sortValue: function (r) { return r.count; } },
      { key: 'dur', title: '通话时长', text: function (r) { return fmtDurationShort(r.dur); }, sortValue: function (r) { return r.dur; } },
      { key: 'avg', title: '平均时长', text: function (r) { return fmtDurationShort(r.avg); }, sortValue: function (r) { return r.avg; } }
    ];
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
    }

    $('#cdr-clean-hint').textContent = '已清洗 · 当前有效记录 ' + remain + ' 条';
    buildDimSelects();
    buildLocSelects();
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
  var SVG_NS = 'http://www.w3.org/2000/svg';

  function svgEl(tag, attrs) {
    var node = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (key) { node.setAttribute(key, attrs[key]); });
    }
    return node;
  }

  // Catmull-Rom 转三次贝塞尔，得到平滑曲线；控制点做纵向裁剪避免峰值冲出绘图区
  function smoothPath(points, minY, maxY) {
    if (!points.length) return '';
    if (points.length === 1) return 'M ' + points[0].x + ' ' + points[0].y;
    var clamp = function (v) {
      if (minY === undefined || maxY === undefined) return v;
      return Math.max(minY, Math.min(maxY, v));
    };
    var d = 'M ' + points[0].x + ' ' + points[0].y;
    for (var i = 0; i < points.length - 1; i++) {
      var p0 = points[i - 1] || points[i];
      var p1 = points[i];
      var p2 = points[i + 1];
      var p3 = points[i + 2] || p2;
      var c1x = p1.x + (p2.x - p0.x) / 6;
      var c1y = clamp(p1.y + (p2.y - p0.y) / 6);
      var c2x = p2.x - (p3.x - p1.x) / 6;
      var c2y = clamp(p2.y - (p3.y - p1.y) / 6);
      d += ' C ' + c1x + ' ' + c1y + ', ' + c2x + ' ' + c2y + ', ' + p2.x + ' ' + p2.y;
    }
    return d;
  }

  // 按天聚合，并补齐中间没有通话的日期，保证时间轴均匀
  function daySeries(rows) {
    var map = {};
    rows.forEach(function (r) {
      var key = r.start.getFullYear() + '-' + pad2(r.start.getMonth() + 1) + '-' + pad2(r.start.getDate());
      var item = map[key];
      if (!item) {
        item = map[key] = {
          key: key,
          date: new Date(r.start.getFullYear(), r.start.getMonth(), r.start.getDate()),
          count: 0,
          dur: 0
        };
      }
      item.count += 1;
      item.dur += r.dur;
    });

    var keys = Object.keys(map).sort();
    if (!keys.length) return [];

    var out = [];
    var cursor = new Date(map[keys[0]].date.getTime());
    var end = map[keys[keys.length - 1]].date;
    var guard = 0;
    while (cursor <= end && guard < 4000) {
      var key = cursor.getFullYear() + '-' + pad2(cursor.getMonth() + 1) + '-' + pad2(cursor.getDate());
      out.push(map[key] || { key: key, date: new Date(cursor.getTime()), count: 0, dur: 0 });
      cursor.setDate(cursor.getDate() + 1);
      guard += 1;
    }
    return out;
  }

  function renderTrendChart(box, title, series, getValue, opts) {
    opts = opts || {};
    box.appendChild(el('div', 'cdr-chart-title', title));
    if (!series.length) {
      box.appendChild(el('div', 'cdr-empty-hint', '暂无数据'));
      return;
    }

    var wrap = el('div', 'cdr-line-wrap');
    box.appendChild(wrap);

    var width = Math.max(560, (box.clientWidth || 760) - 40);
    var height = 200;
    var pad = { l: 44, r: 16, t: 14, b: 28 };
    var innerW = width - pad.l - pad.r;
    var innerH = height - pad.t - pad.b;
    var n = series.length;

    var max = 0;
    series.forEach(function (p) {
      var v = getValue(p);
      if (v > max) max = v;
    });
    if (max <= 0) max = 1;

    var stepX = n > 1 ? innerW / (n - 1) : 0;
    var xOf = function (i) { return pad.l + (n > 1 ? i * stepX : innerW / 2); };
    var yOf = function (v) { return pad.t + innerH - (v / max) * innerH; };

    var svg = svgEl('svg', {
      viewBox: '0 0 ' + width + ' ' + height,
      width: '100%',
      height: String(height),
      preserveAspectRatio: 'none',
      'class': 'cdr-line-svg'
    });

    var g, gy;
    for (g = 0; g <= 4; g++) {
      gy = pad.t + innerH * g / 4;
      svg.appendChild(svgEl('line', {
        x1: pad.l, y1: gy, x2: width - pad.r, y2: gy, 'class': 'cdr-grid'
      }));
      var yText = svgEl('text', { x: pad.l - 8, y: gy + 3, 'class': 'cdr-axis', 'text-anchor': 'end' });
      yText.textContent = String(Math.round(max - max * g / 4));
      svg.appendChild(yText);
    }

    var points = series.map(function (p, i) { return { x: xOf(i), y: yOf(getValue(p)) }; });
    var baseY = pad.t + innerH;
    var path = smoothPath(points, pad.t, baseY);

    svg.appendChild(svgEl('path', {
      d: path + ' L ' + xOf(n - 1) + ' ' + baseY + ' L ' + xOf(0) + ' ' + baseY + ' Z',
      'class': 'cdr-line-area' + (opts.alt ? ' alt' : '')
    }));
    svg.appendChild(svgEl('path', { d: path, 'class': 'cdr-line' + (opts.alt ? ' alt' : '') }));

    var tickCount = Math.min(6, n);
    for (g = 0; g < tickCount; g++) {
      var idx = tickCount === 1 ? 0 : Math.round(g * (n - 1) / (tickCount - 1));
      var labelText = svgEl('text', {
        x: xOf(idx), y: height - 8, 'class': 'cdr-axis', 'text-anchor': 'middle'
      });
      labelText.textContent = n > 62
        ? (series[idx].date.getFullYear() + '-' + pad2(series[idx].date.getMonth() + 1))
        : (pad2(series[idx].date.getMonth() + 1) + '-' + pad2(series[idx].date.getDate()));
      svg.appendChild(labelText);
    }

    var guide = svgEl('line', { x1: 0, y1: pad.t, x2: 0, y2: baseY, 'class': 'cdr-guide' });
    guide.style.display = 'none';
    var dot = svgEl('circle', { cx: 0, cy: 0, r: 4.5, 'class': 'cdr-dot' + (opts.alt ? ' alt' : '') });
    dot.style.display = 'none';
    svg.appendChild(guide);
    svg.appendChild(dot);

    var hit = svgEl('rect', { x: pad.l, y: pad.t, width: innerW, height: innerH, fill: 'transparent' });
    svg.appendChild(hit);
    wrap.appendChild(svg);

    var tip = el('div', 'cdr-tip hidden');
    wrap.appendChild(tip);

    hit.addEventListener('mousemove', function (e) {
      var rect = svg.getBoundingClientRect();
      var mx = (e.clientX - rect.left) * (width / rect.width);
      var index = stepX > 0 ? Math.round((mx - pad.l) / stepX) : 0;
      if (index < 0) index = 0;
      if (index > n - 1) index = n - 1;

      var point = points[index];
      var item = series[index];
      guide.setAttribute('x1', point.x);
      guide.setAttribute('x2', point.x);
      guide.style.display = '';
      dot.setAttribute('cx', point.x);
      dot.setAttribute('cy', point.y);
      dot.style.display = '';

      tip.textContent = fmtDate(item.date) + ' · ' + item.count + ' 次 · ' + fmtDuration(item.dur);
      var ratio = rect.width / width;
      tip.style.left = (point.x * ratio) + 'px';
      tip.style.top = point.y + 'px';
      tip.classList.remove('hidden');
    });

    hit.addEventListener('mouseleave', function () {
      guide.style.display = 'none';
      dot.style.display = 'none';
      tip.classList.add('hidden');
    });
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

  function renderDimCharts(rows, focusRows) {
    var box = $('#cdr-dim-chart-box');
    box.innerHTML = '';
    var label = dimLabel();

    // 折线趋势按号码筛选后的数据绘制，口径与上方统计卡一致
    var series = daySeries(focusRows);
    renderTrendChart(box, focusLabel() + ' · 通话次数趋势', series, function (p) { return p.count; });
    renderTrendChart(box, focusLabel() + ' · 通话时长趋势（分钟）', series, function (p) {
      return Math.round(p.dur / 60);
    }, { alt: true });

    var all = aggregateByPeer(rows);
    var byCount = all.slice().sort(function (a, b) {
      return b.count - a.count || b.dur - a.dur;
    }).slice(0, TOP_N);
    var byDur = all.slice().sort(function (a, b) {
      return b.dur - a.dur || b.count - a.count;
    }).slice(0, TOP_N);

    renderBars(box, label + ' · 通话次数 TOP ' + TOP_N, byCount.map(function (x) {
      return { label: x.peer, value: x.count, text: x.count + ' 次' };
    }));
    renderBars(box, label + ' · 通话时长 TOP ' + TOP_N, byDur.map(function (x) {
      return { label: x.peer, value: x.dur, text: fmtDurationShort(x.dur) };
    }), { alt: true });
  }

  /* ---------------- 渲染 ---------------- */
  // 某年份下真正有数据的月份，避免出现全是空数据的月份选项
  function monthsInYear(year, rows) {
    if (!year) return [];
    var seen = {};
    var out = [];
    rows.forEach(function (r) {
      if (String(r.start.getFullYear()) !== year) return;
      var m = r.start.getMonth() + 1;
      if (!seen[m]) { seen[m] = 1; out.push(m); }
    });
    out.sort(function (a, b) { return a - b; });
    return out;
  }

  function yearsOf(rows) {
    var seen = {};
    var out = [];
    rows.forEach(function (r) {
      var y = String(r.start.getFullYear());
      if (!seen[y]) { seen[y] = 1; out.push(y); }
    });
    out.sort();
    return out;
  }

  function fillDimSelects(dim, rows, yearSel, monthSel) {
    yearSel.innerHTML = '';
    var allOpt = el('option', '', '全部年份');
    allOpt.value = '';
    yearSel.appendChild(allOpt);
    var years = yearsOf(rows);
    years.forEach(function (y) {
      var opt = el('option', '', y + ' 年');
      opt.value = y;
      yearSel.appendChild(opt);
    });
    if (years.indexOf(dim.year) === -1) dim.year = '';
    yearSel.value = dim.year;

    monthSel.innerHTML = '';
    var monthAll = el('option', '', '全部月份');
    monthAll.value = '';
    monthSel.appendChild(monthAll);
    var months = monthsInYear(dim.year, rows);
    months.forEach(function (m) {
      var mo = el('option', '', m + ' 月');
      mo.value = String(m);
      monthSel.appendChild(mo);
    });
    if (!dim.year || months.indexOf(Number(dim.month)) === -1) dim.month = '';
    monthSel.value = dim.month;
    monthSel.disabled = !dim.year;
  }

  function syncPeriodButtons(selector, dim) {
    $$(selector + ' button').forEach(function (btn) {
      btn.classList.toggle('active', btn.getAttribute('data-period') === dim.period);
    });
  }

  function buildDimSelects() {
    fillDimSelects(state.dim, cleanedRows(), $('#cdr-dim-year'), $('#cdr-dim-month'));
    syncPeriodButtons('#cdr-dim-period', state.dim);
  }

  // 位置分析的年份/月份只列有坐标的记录，避免选到整月都无位置的月份
  function buildLocSelects() {
    fillDimSelects(state.loc, locSourceRows(), $('#cdr-loc-year'), $('#cdr-loc-month'));
    syncPeriodButtons('#cdr-loc-period', state.loc);
  }

  function locSourceRows() {
    return cleanedRows().filter(function (r) { return !!coordOf(r); });
  }

  function locNeedle() {
    return (state.locFilter || '').trim().toLowerCase();
  }

  function locRows() {
    var rows = filterByDim(locSourceRows(), state.loc);
    var needle = locNeedle();
    if (!needle) return rows;
    return rows.filter(function (r) {
      return String(r.peer || '').toLowerCase().indexOf(needle) !== -1;
    });
  }

  function locLabel() {
    return labelOf(state.loc, locNeedle());
  }

  function renderLoc() {
    var rows = locRows();
    var sites = aggregateBySite(rows);

    $('#cdr-loc-sites').textContent = String(sites.length);
    grids.loc.rows = sites;
    grids.loc.page = 1;
    grids.loc.render();
    $('#cdr-loc-hint').textContent = locLabel() + ' · ' + sites.length + ' 个位置 / ' + rows.length + ' 条通话';
  }

  function renderDim() {
    var rows = dimRows();
    // 统计卡与折线图只统计当前筛选的号码；明细表与 TOP 排行仍用整个维度
    var focusRows = rows.filter(matchPeer);

    var totalDur = 0;
    var nightCount = 0;
    var nightDur = 0;
    var peers = {};
    focusRows.forEach(function (r) {
      totalDur += r.dur;
      peers[r.peer || '未知号码'] = 1;
      if (isNight(r)) { nightCount += 1; nightDur += r.dur; }
    });

    $('#cdr-dim-count').textContent = String(focusRows.length);
    $('#cdr-dim-dur').textContent = String(Math.round(totalDur / 60));
    $('#cdr-dim-avg').textContent = String(focusRows.length ? Math.round(totalDur / focusRows.length) : 0);
    $('#cdr-dim-peers').textContent = String(Object.keys(peers).length);
    $('#cdr-dim-night').textContent = String(nightCount);
    $('#cdr-dim-night-dur').textContent = String(Math.round(nightDur / 60));

    renderDimCharts(rows, focusRows);

    grids.detail.rows = rows;
    grids.detail.page = 1;
    grids.detail.render();
    $('#cdr-detail-hint').textContent = focusLabel() + ' · ' + focusRows.length + ' 条';
  }

  function renderAll() {
    renderDim();
    renderLoc();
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

  function bindDim() {
    $('#cdr-dim-year').addEventListener('change', function () {
      state.dim.year = this.value;
      if (!this.value) state.dim.month = '';
      buildDimSelects();
      renderDim();
    });

    $('#cdr-dim-month').addEventListener('change', function () {
      state.dim.month = this.value;
      renderDim();
    });

    $$('#cdr-dim-period button').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.dim.period = btn.getAttribute('data-period');
        $$('#cdr-dim-period button').forEach(function (b) {
          b.classList.toggle('active', b === btn);
        });
        renderDim();
      });
    });

    $('#cdr-detail-filter').addEventListener('input', function () {
      grids.detail.filter = this.value.trim();
      grids.detail.page = 1;
      // 号码筛选同时改变统计卡与折线图的口径，这里整体重绘
      renderDim();
    });

    $('#cdr-loc-year').addEventListener('change', function () {
      state.loc.year = this.value;
      if (!this.value) state.loc.month = '';
      buildLocSelects();
      renderLoc();
    });

    $('#cdr-loc-month').addEventListener('change', function () {
      state.loc.month = this.value;
      renderLoc();
    });

    $$('#cdr-loc-period button').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.loc.period = btn.getAttribute('data-period');
        $$('#cdr-loc-period button').forEach(function (b) {
          b.classList.toggle('active', b === btn);
        });
        renderLoc();
      });
    });

    $('#cdr-loc-filter').addEventListener('input', function () {
      state.locFilter = this.value;
      renderLoc();
    });
  }

  function buildGrids() {
    grids.detail = createGrid({
      table: $('#cdr-detail-table'),
      pager: $('#cdr-detail-pager'),
      columns: recordColumns(),
      sort: { key: 'start', dir: 'desc' }
    });
    grids.loc = createGrid({
      table: $('#cdr-loc-table'),
      pager: $('#cdr-loc-pager'),
      columns: locationColumns(),
      sort: { key: 'count', dir: 'desc' }
    });
  }

  function activate() {
    if (state.ready) return;
    state.ready = true;
    buildGrids();
    bindImport();
    bindClean();
    bindDim();
  }

  window.CallLog = { activate: activate };
})();
