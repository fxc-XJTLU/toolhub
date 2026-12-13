/* ============================================================
 * 工具仓 · 身份证号校验工具 交互逻辑
 * ============================================================ */
(function () {
  'use strict';

  var $ = function (sel) { return document.querySelector(sel); };
  var $$ = function (sel) { return Array.prototype.slice.call(document.querySelectorAll(sel)); };

  /* ---------------- 通用工具 ---------------- */
  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function toast(message, type) {
    var wrap = $('#toast-wrap');
    var box = el('div', 'toast' + (type === 'error' ? ' error' : ''));
    box.textContent = message;
    wrap.appendChild(box);
    setTimeout(function () {
      box.classList.add('hide');
      setTimeout(function () { box.remove(); }, 300);
    }, 2600);
  }

  function shake(node) {
    node.classList.remove('shake');
    void node.offsetWidth;
    node.classList.add('shake');
    setTimeout(function () { node.classList.remove('shake'); }, 500);
  }

  function formatSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / 1024 / 1024).toFixed(2) + ' MB';
  }

  function pad2(n) { return n < 10 ? '0' + n : String(n); }

  function formatDateObj(d) {
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function truncate(str, len) {
    if (str === null || str === undefined) return '';
    str = String(str);
    return str.length > len ? str.slice(0, len) + '…' : str;
  }

  function tick() {
    return new Promise(function (resolve) { setTimeout(resolve, 0); });
  }

  /* ---------------- 视图切换 ---------------- */
  (function initTabs() {
    var segmented = $('.segmented');
    if (!segmented) return;
    var panels = { single: $('#panel-single'), batch: $('#panel-batch') };

    $$('.seg').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var tab = btn.getAttribute('data-tab');
        $$('.seg').forEach(function (b) {
          var on = b === btn;
          b.classList.toggle('active', on);
          b.setAttribute('aria-selected', on ? 'true' : 'false');
        });
        segmented.setAttribute('data-active', tab);
        Object.keys(panels).forEach(function (key) {
          panels[key].classList.toggle('hidden', key !== tab);
        });
      });
    });
  })();

  /* ---------------- 工具模块切换 ---------------- */
  (function initTools() {
    var views = { idcard: $('#view-idcard'), ocr: $('#view-ocr'), calllog: $('#view-calllog') };
    var meta = {
      idcard: { title: '身份证号校验', chip1: 'GB 11643-1999', chip2: '离线可用', doc: '身份证号校验 · 工具仓' },
      ocr: { title: 'OCR 文字识别', chip1: 'PP-OCRv5 · PaddleOCR', chip2: '本地离线', doc: 'OCR 文字识别 · 工具仓' },
      calllog: { title: '话单分析', chip1: 'CDR · HD(手机号).csv', chip2: '本地解析', doc: '话单分析 · 工具仓' }
    };
    var buttons = $$('.tool-item[data-tool]');

    function activate(tool) {
      if (!views[tool]) tool = 'idcard';
      buttons.forEach(function (btn) {
        var on = btn.getAttribute('data-tool') === tool;
        btn.classList.toggle('active', on);
        if (on) btn.setAttribute('aria-current', 'page');
        else btn.removeAttribute('aria-current');
      });
      Object.keys(views).forEach(function (key) {
        if (views[key]) views[key].classList.toggle('hidden', key !== tool);
      });
      var crumb = document.querySelector('.crumbs strong');
      if (crumb) crumb.textContent = meta[tool].title;
      var chip1 = $('#top-chip-1');
      var chip2 = $('#top-chip-2');
      if (chip1) chip1.textContent = meta[tool].chip1;
      if (chip2) chip2.innerHTML = '<span class="chip-dot"></span>' + meta[tool].chip2;
      document.title = meta[tool].doc;
      if (tool === 'ocr' && window.OCR) window.OCR.activate();
      if (tool === 'calllog' && window.CallLog) window.CallLog.activate();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    buttons.forEach(function (btn) {
      btn.addEventListener('click', function () {
        activate(btn.getAttribute('data-tool'));
      });
    });
  })();

  /* ---------------- 界面偏好：主题 / 侧边栏 ---------------- */
  (function initTheme() {
    var root = document.documentElement;
    var btn = $('#theme-toggle');
    var label = $('#theme-label');
    var meta = document.querySelector('meta[name="theme-color"]');
    var KEY = 'toolhub-theme';

    function apply(theme) {
      root.setAttribute('data-theme', theme);
      if (label) label.textContent = theme === 'light' ? '浅色' : '深色';
      if (meta) meta.setAttribute('content', theme === 'light' ? '#eef2f8' : '#070d18');
      if (btn) btn.setAttribute('aria-label', theme === 'light' ? '当前浅色主题，点击切换为深色' : '当前深色主题，点击切换为浅色');
    }

    // 初始值由 head 里的内联脚本写入，这里只负责同步文案与后续切换
    apply(root.getAttribute('data-theme') === 'light' ? 'light' : 'dark');
    if (!btn) return;

    btn.addEventListener('click', function () {
      var next = root.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
      try { localStorage.setItem(KEY, next); } catch (e) {}
      apply(next);
    });
  })();

  (function initSidebar() {
    var root = document.documentElement;
    var btn = $('#side-toggle');
    var KEY = 'toolhub-sidebar';

    function apply(collapsed) {
      root.setAttribute('data-sidebar', collapsed ? 'collapsed' : 'open');
      if (btn) btn.setAttribute('aria-label', collapsed ? '展开侧边栏' : '收起侧边栏');
    }

    apply(root.getAttribute('data-sidebar') === 'collapsed');
    if (!btn) return;

    btn.addEventListener('click', function () {
      var next = root.getAttribute('data-sidebar') !== 'collapsed';
      try { localStorage.setItem(KEY, next ? 'collapsed' : 'open'); } catch (e) {}
      apply(next);
    });
  })();

  /* ============================================================
   * 单号校验
   * ============================================================ */
  var ICONS = {
    ok: '<svg viewBox="0 0 20 20" fill="none"><path d="M4 10.5 8 14.5 16 5.5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    bad: '<svg viewBox="0 0 20 20" fill="none"><path d="M10 6v5.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><circle cx="10" cy="14.6" r="1.1" fill="currentColor"/><circle cx="10" cy="10" r="8" stroke="currentColor" stroke-width="1.5"/></svg>'
  };

  function renderSingle(result) {
    var box = $('#single-result');
    var status = $('#result-status');
    var badge = $('#status-badge');
    var title = $('#status-title');
    var sub = $('#status-sub');
    var code = $('#status-code');

    box.classList.remove('hidden');
    status.classList.toggle('ok', result.valid);
    status.classList.toggle('bad', !result.valid);
    badge.innerHTML = result.valid ? ICONS.ok : ICONS.bad;

    if (result.valid) {
      title.textContent = '身份证号校验正确';
      sub.textContent = '所有校验项均通过，号码符合 GB 11643-1999 编码规则';
      code.textContent = 'PASS';
    } else {
      title.textContent = '身份证号校验错误';
      sub.textContent = '共发现 ' + result.errors.length + ' 项问题，详见下方校验明细';
      code.textContent = 'FAIL';
    }

    /* 基础信息 */
    var infoWrap = $('#result-info');
    infoWrap.innerHTML = '';

    var info = result.info;
    var items = [];

    var idValue = info.value;
    items.push({
      label: '身份证号',
      value: IDCard.formatGrouped(idValue) + (info.isLegacy15 ? '  (15 位升位)' : ''),
      wide: true,
      mono: true
    });

    items.push({
      label: '出生日期',
      value: info.birth && result.checks.some(function (c) { return c.key === 'birth' && c.ok; })
        ? info.birth.text : '—',
      mono: true
    });

    items.push({
      label: '性别',
      value: info.gender || '—',
      mono: false
    });

    items.push({
      label: '年龄',
      value: info.age === null || info.age === undefined ? '—' : info.age + ' 周岁',
      mono: false
    });

    var checkText = '—';
    var checkSoft = '';
    if (info.check) {
      checkText = info.check.actual;
      if (!info.check.valid) checkSoft = ' 应为 ' + info.check.expected;
    }
    items.push({ label: '校验码', value: checkText, soft: checkSoft, mono: true });

    items.push({ label: '顺序码', value: info.sequence || '—', mono: true });

    items.push({
      label: '行政区划码',
      value: info.value.length >= 6 && /^\d{6}$/.test(info.value.slice(0, 6)) ? info.value.slice(0, 6) : '—',
      mono: true
    });

    items.forEach(function (item) {
      var cell = el('div', 'info-item' + (item.wide ? ' wide' : ''));
      cell.appendChild(el('span', 'info-label', item.label));
      var val = el('div', 'info-value' + (item.mono ? '' : ' plain'), item.value);
      if (item.soft) val.appendChild(el('span', 'soft', item.soft));
      cell.appendChild(val);
      infoWrap.appendChild(cell);
    });

    /* 户籍所在地 */
    var regionCard = $('#region-card');
    var regionPath = $('#region-path');
    var regionCode = $('#region-code');
    var regionNote = $('#region-note');
    var region = info.region;

    regionNote.classList.add('hidden');
    regionNote.textContent = '';

    if (region && region.valid) {
      regionCard.classList.remove('hidden');
      regionPath.innerHTML = '';
      var parts = [region.province, region.city, region.area].filter(function (p) { return !!p; });
      parts.forEach(function (part, idx) {
        if (idx > 0) regionPath.appendChild(el('span', 'sep', '/'));
        regionPath.appendChild(el('span', '', part));
      });
      if (!parts.length) regionPath.textContent = '—';
      regionCode.textContent = region.code;
      if (region.historical) {
        regionPath.appendChild(el('span', 'region-tag', '历史区划'));
        var histName = region.area || region.city || region.province;
        var histSpan = region.startYear
          ? '（' + region.startYear + (region.endYear ? '–' + region.endYear : ' 至今') + '）'
          : '';
        var histText = '该区划码为历史区划，原' + histName + histSpan;
        if (region.newCode) {
          histText += '，现为' + (region.newName || '代码 ' + region.newCode) + '（' + region.newCode + '）';
        }
        regionNote.textContent = histText + '。';
        regionNote.classList.remove('hidden');
      } else if (!region.exact) {
        regionNote.textContent = '该区划码未精确匹配到区县，可能为历史区划（已撤销或更名），以上按上级区划显示。';
        regionNote.classList.remove('hidden');
      }
    } else {
      regionCard.classList.remove('hidden');
      regionPath.textContent = '无法识别户籍所在地';
      regionCode.textContent = info.value.slice(0, 6) || '—';
      regionNote.textContent = '前 6 位行政区划码不在全国行政区划代码库中。';
      regionNote.classList.remove('hidden');
    }

    /* 校验明细 */
    var checkList = $('#check-list');
    checkList.innerHTML = '';
    result.checks.forEach(function (check) {
      var row = el('div', 'check-row ' + (check.ok ? 'ok' : 'bad'));
      var icon = el('span', 'check-icon');
      icon.innerHTML = check.ok ? ICONS.ok : ICONS.bad;
      row.appendChild(icon);
      row.appendChild(el('span', 'check-name', check.name));
      row.appendChild(el('span', 'check-detail', check.detail));
      checkList.appendChild(row);
    });

    /* 警示信息 */
    var warnList = $('#warning-list');
    warnList.innerHTML = '';
    if (result.warnings.length) {
      result.warnings.forEach(function (msg, i) {
        var item = el('div', 'issue-item');
        item.appendChild(el('span', 'num', 'W' + (i + 1)));
        item.appendChild(el('span', '', msg));
        warnList.appendChild(item);
      });
      warnList.classList.remove('hidden');
    } else {
      warnList.classList.add('hidden');
    }

    box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  (function initSingle() {
    var input = $('#id-input');
    var shell = $('#input-shell');
    var clearBtn = $('#id-clear');

    function run() {
      var value = input.value;
      if (!value.trim()) {
        shake(shell);
        toast('请输入身份证号', 'error');
        input.focus();
        return;
      }
      renderSingle(IDCard.validate(value, { includeRegion: true }));
    }

    $('#id-verify').addEventListener('click', run);

    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        run();
      }
    });

    input.addEventListener('input', function () {
      var pos = input.selectionStart;
      var upper = input.value.toUpperCase();
      if (upper !== input.value) {
        input.value = upper;
        try { input.setSelectionRange(pos, pos); } catch (err) { /* ignore */ }
      }
      clearBtn.classList.toggle('hidden', !input.value);
    });

    clearBtn.addEventListener('click', function () {
      input.value = '';
      clearBtn.classList.add('hidden');
      $('#single-result').classList.add('hidden');
      input.focus();
    });

    $$('.example').forEach(function (btn) {
      btn.addEventListener('click', function () {
        input.value = btn.getAttribute('data-id');
        clearBtn.classList.remove('hidden');
        run();
      });
    });
  })();

  /* ============================================================
   * 批量校验
   * ============================================================ */
  var state = {
    kind: '',            // excel | text
    file: null,
    ext: '',
    rawBytes: null,
    workbook: null,
    sheetName: '',
    sheetStartRow: 0,
    sheetStartCol: 0,
    rowOffset: 0,
    encoding: 'utf-8',
    bom: false,
    lineEnding: '\r\n',
    delimiter: '\t',
    multiColumn: false,
    rawRows: [],
    rows: [],
    width: 0,
    firstRow: 0,
    hasHeader: false,
    headerIndex: 0,
    dataStart: 0,
    idCol: -1,
    columnAuto: false,
    results: null,
    runStats: null
  };

  var ID_EXACT = /^\d{17}[\dX]$/;
  var ID_LEN15 = /^\d{15}$/;
  var ID_LOOSE = /^\d{15,18}$/;
  var ID_ISH = /^[\dX]{12,20}$/;

  function cleanCell(v) {
    return String(v == null ? '' : v).replace(/\s+/g, '').toUpperCase();
  }

  function cellToText(v) {
    if (v === null || v === undefined) return '';
    if (v instanceof Date) return formatDateObj(v);
    if (typeof v === 'number') return String(v);
    if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
    return String(v).trim();
  }

  function decodeBytes(bytes) {
    var bom = bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF;
    var text;
    var encoding = 'utf-8';
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch (err) {
      try {
        text = new TextDecoder('gbk').decode(bytes);
        encoding = 'gbk';
      } catch (err2) {
        text = new TextDecoder('utf-8').decode(bytes);
      }
    }
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    return { text: text, encoding: encoding, bom: bom };
  }

  function countChar(line, ch) {
    var n = 0;
    for (var i = 0; i < line.length; i++) if (line.charAt(i) === ch) n++;
    return n;
  }

  function detectDelimiter(text) {
    var lines = text.split(/\r\n|\n|\r/).filter(function (l) { return l.trim() !== ''; }).slice(0, 12);
    if (!lines.length) return { delimiter: '\t', multi: false };

    var candidates = [',', '\t', ';', '|'];
    var best = null;
    var bestScore = -1;

    candidates.forEach(function (d) {
      var counts = lines.map(function (l) { return countChar(l, d); });
      var nonZero = counts.filter(function (c) { return c > 0; });
      if (!nonZero.length) return;
      var avg = nonZero.reduce(function (a, b) { return a + b; }, 0) / nonZero.length;
      var consistent = counts.filter(function (c) { return c === counts[0]; }).length >= Math.ceil(lines.length * 0.6);
      var score = avg * 2 + (consistent ? 10 : 0);
      if (score > bestScore) {
        bestScore = score;
        best = d;
      }
    });

    return best ? { delimiter: best, multi: true } : { delimiter: '\t', multi: false };
  }

  function parseDelimited(text, delimiter) {
    var rows = [];
    var row = [];
    var field = '';
    var inQuotes = false;

    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i);
      if (inQuotes) {
        if (ch === '"') {
          if (text.charAt(i + 1) === '"') { field += '"'; i++; }
          else inQuotes = false;
        } else {
          field += ch;
        }
      } else if (ch === '"' && field === '') {
        inQuotes = true;
      } else if (ch === delimiter) {
        row.push(field);
        field = '';
      } else if (ch === '\n') {
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
      } else if (ch === '\r') {
        if (text.charAt(i + 1) !== '\n') {
          row.push(field);
          rows.push(row);
          row = [];
          field = '';
        }
      } else {
        field += ch;
      }
    }
    if (field !== '' || row.length) {
      row.push(field);
      rows.push(row);
    }
    return rows;
  }

  function setRows(aoa) {
    while (aoa.length && aoa[aoa.length - 1].every(function (v) { return cellToText(v) === ''; })) {
      aoa.pop();
    }
    if (!aoa.length) throw new Error('文件中没有可读取的数据');

    var width = 0;
    aoa.forEach(function (row) { width = Math.max(width, row.length); });

    state.rawRows = aoa.map(function (row) { return row.slice(); });
    state.rows = aoa.map(function (row) {
      var out = [];
      for (var c = 0; c < width; c++) out.push(cellToText(row[c]));
      return out;
    });
    state.width = width;

    var first = 0;
    while (first < state.rows.length && state.rows[first].every(function (v) { return v === ''; })) first++;
    state.firstRow = first;

    var firstRow = state.rows[first] || [];
    var firstHasId = firstRow.some(function (v) { return ID_ISH.test(cleanCell(v)); });
    state.hasHeader = !firstHasId;
    state.headerIndex = first;
    state.dataStart = first + (state.hasHeader ? 1 : 0);

    detectColumn();
  }

  function headerName(col) {
    if (!state.hasHeader) return '';
    var h = state.rows[state.headerIndex] && state.rows[state.headerIndex][col];
    return h ? String(h).trim() : '';
  }

  function dataSample(col) {
    for (var r = state.dataStart; r < state.rows.length; r++) {
      var v = state.rows[r][col];
      if (v && v.trim()) return v;
    }
    return '';
  }

  function detectColumn() {
    if (!state.rows.length) return;

    var sampleEnd = Math.min(state.rows.length, state.dataStart + 600);
    var bestCol = -1;
    var bestScore = 0;
    var scores = [];

    for (var c = 0; c < state.width; c++) {
      var nonEmpty = 0;
      var matched = 0;
      var loose = 0;

      for (var r = state.dataStart; r < sampleEnd; r++) {
        var raw = state.rows[r][c];
        if (!raw || !raw.trim()) continue;
        nonEmpty++;
        var v = cleanCell(raw);
        if (ID_EXACT.test(v) || ID_LEN15.test(v)) matched++;
        else if (ID_LOOSE.test(v)) loose++;
      }

      var score = nonEmpty ? (matched + loose * 0.5) / nonEmpty : 0;
      var name = headerName(c);
      if (name && /身份证|证件号|公民身份|身份号码|idcard|id_no|id number/i.test(name)) {
        score += 1.6;
      }
      scores.push(score);
      if (score > bestScore) {
        bestScore = score;
        bestCol = c;
      }
    }

    if (bestScore >= 0.28) {
      state.idCol = bestCol;
      state.columnAuto = true;
    } else {
      state.idCol = -1;
      state.columnAuto = false;
    }
  }

  function populateColumnSelect() {
    var select = $('#column-select');
    select.innerHTML = '';

    if (state.width === 0) {
      select.appendChild(new Option('无可用列', ''));
      return;
    }

    var placeholder = new Option(state.idCol < 0 ? '请选择身份证号所在列' : '请选择身份证号所在列', '');
    placeholder.disabled = true;
    select.appendChild(placeholder);

    for (var c = 0; c < state.width; c++) {
      var name = headerName(c) || '第 ' + (c + 1) + ' 列';
      var sample = dataSample(c);
      var label = name + (sample ? ' · ' + truncate(sample, 14) : '');
      var opt = new Option(label, String(c));
      select.appendChild(opt);
    }

    select.value = state.idCol >= 0 ? String(state.idCol) : '';
  }

  function renderPreview() {
    var table = $('#preview-table');
    var head = document.createElement('thead');
    var body = document.createElement('tbody');
    table.innerHTML = '';
    table.appendChild(head);
    table.appendChild(body);

    /* 表头 */
    var hr = document.createElement('tr');
    var corner = el('th', 'rowno', '#');
    hr.appendChild(corner);

    for (var c = 0; c < state.width; c++) {
      var th = el('th', c === state.idCol ? 'col-active' : '');
      th.textContent = state.hasHeader
        ? (headerName(c) || '列 ' + (c + 1))
        : '第 ' + (c + 1) + ' 列';
      hr.appendChild(th);
    }
    head.appendChild(hr);

    /* 数据行 */
    var shown = 0;
    for (var r = state.dataStart; r < state.rows.length && shown < 6; r++) {
      var tr = document.createElement('tr');
      tr.appendChild(el('td', 'rowno', String(state.rowOffset + r + 1)));
      for (var cc = 0; cc < state.width; cc++) {
        var value = state.rows[r][cc];
        var td = el('td', cc === state.idCol ? 'col-active' : '');
        if (value === '') {
          td.textContent = '—';
          td.classList.add('empty-cell');
        } else {
          td.textContent = value;
          td.title = value;
        }
        tr.appendChild(td);
      }
      body.appendChild(tr);
      shown++;
    }

    var dataCount = Math.max(0, state.rows.length - state.dataStart);
    $('#preview-count').textContent = dataCount + ' 条数据 · ' + state.width + ' 列';
  }

  function updateDetectStatus() {
    var node = $('#detect-status');
    node.innerHTML = '';
    node.className = 'detect-status';

    var dot = el('span', 'mini-dot');
    if (state.idCol < 0) {
      node.classList.add('bad');
      node.appendChild(dot);
      node.appendChild(el('span', '', '未自动识别到身份证号列，请手动选择'));
      return;
    }

    node.classList.add('ok');
    node.appendChild(dot);
    var name = headerName(state.idCol);
    node.appendChild(el('span', '', (state.columnAuto ? '已自动识别：' : '已选择：') +
      (name ? '「' + name + '」' : '第 ' + (state.idCol + 1) + ' 列')));
  }

  function refreshFileUI() {
    populateColumnSelect();
    renderPreview();
    updateDetectStatus();
    resetBatchOutput();

    var dataCount = Math.max(0, state.rows.length - state.dataStart);
    $('#preview-count').textContent = dataCount + ' 条数据 · ' + state.width + ' 列';
  }

  function resetBatchOutput() {
    state.results = null;
    state.runStats = null;
    $('#batch-result').classList.add('hidden');
    $('#error-table-wrap').classList.add('hidden');
    $('#batch-progress').classList.add('hidden');
    $('#progress-bar').style.width = '0%';
    $('#batch-run').disabled = false;
    $('#batch-run').textContent = '开始批量校验';
  }

  /* ---------------- 文件读取 ---------------- */
  async function loadFile(file) {
    var ext = (file.name.split('.').pop() || '').toLowerCase();
    if (['xlsx', 'xls', 'csv', 'txt'].indexOf(ext) === -1) {
      toast('不支持的文件格式：.' + ext, 'error');
      return;
    }

    resetBatchOutput();
    state.file = file;
    state.ext = ext;
    state.workbook = null;
    state.results = null;

    var buffer = await file.arrayBuffer();
    state.rawBytes = new Uint8Array(buffer);

    try {
      if (ext === 'xlsx' || ext === 'xls') {
        state.kind = 'excel';
        state.workbook = XLSX.read(state.rawBytes, { type: 'array', cellDates: true });

        if (!state.workbook.SheetNames || !state.workbook.SheetNames.length) {
          throw new Error('文件中没有工作表');
        }

        var select = $('#sheet-select');
        select.innerHTML = '';
        state.workbook.SheetNames.forEach(function (name) {
          select.appendChild(new Option(name, name));
        });

        var sheetField = $('#sheet-field');
        if (state.workbook.SheetNames.length > 1) {
          sheetField.classList.remove('hidden');
        } else {
          sheetField.classList.add('hidden');
        }

        loadSheet(state.workbook.SheetNames[0]);
      } else {
        state.kind = 'text';
        var decoded = decodeBytes(state.rawBytes);
        state.encoding = decoded.encoding;
        state.bom = decoded.bom;
        state.lineEnding = /\r\n/.test(decoded.text) ? '\r\n' : '\n';

        var delim = detectDelimiter(decoded.text);
        state.delimiter = delim.delimiter;
        state.multiColumn = delim.multi;

        var rows = delim.multi
          ? parseDelimited(decoded.text, delim.delimiter)
          : decoded.text.split(/\r\n|\n|\r/).map(function (line) { return [line]; });

        state.rowOffset = 0;
        setRows(rows);
      }

      /* 文件信息 */
      $('#file-name').textContent = file.name;
      var meta = ext.toUpperCase() + ' · ' + formatSize(file.size) +
        ' · ' + (state.kind === 'excel' ? (state.sheetName || '') : (state.encoding === 'gbk' ? 'GBK' : 'UTF-8'));
      $('#file-meta').textContent = meta;
      $('#file-icon').textContent = ext === 'csv' ? 'CSV' : (ext === 'txt' ? 'TXT' : ext.toUpperCase());

      $('#dropzone').classList.add('hidden');
      $('#file-card').classList.remove('hidden');
      refreshFileUI();
    } catch (err) {
      console.error(err);
      toast('文件解析失败：' + (err && err.message ? err.message : '未知错误'), 'error');
      state.file = null;
    }
  }

  function loadSheet(name) {
    var ws = state.workbook.Sheets[name];
    if (!ws || !ws['!ref']) throw new Error('工作表「' + name + '」为空');

    var range = XLSX.utils.decode_range(ws['!ref']);
    state.sheetName = name;
    state.sheetStartRow = range.s.r;
    state.sheetStartCol = range.s.c;

    var aoa = XLSX.utils.sheet_to_json(ws, {
      header: 1,
      raw: true,
      defval: null,
      blankrows: true
    });

    state.rowOffset = range.s.r;
    setRows(aoa);
  }

  /* ---------------- 批量校验 ---------------- */
  async function runBatch() {
    if (state.idCol < 0) {
      toast('请先选择身份证号所在的列', 'error');
      return;
    }

    var rows = state.rows;
    var rawRows = state.rawRows;
    var col = state.idCol;
    var start = state.dataStart;

    var work = [];
    for (var i = start; i < rows.length; i++) {
      var text = rows[i] && rows[i][col] != null ? rows[i][col] : '';
      if (String(text).trim()) work.push(i);
    }

    if (!work.length) {
      toast('未找到可校验的身份证号', 'error');
      return;
    }

    var btn = $('#batch-run');
    btn.disabled = true;
    btn.textContent = '校验中…';
    var progress = $('#batch-progress');
    progress.classList.remove('hidden');
    var bar = $('#progress-bar');
    var progressText = $('#progress-text');
    bar.style.width = '0%';

    var results = [];
    var total = 0;
    var pass = 0;
    var fail = 0;

    for (var k = 0; k < work.length; k++) {
      var idx = work[k];
      var value = rows[idx][col];
      var res = IDCard.validate(value, { includeRegion: false });

      var rawCell = rawRows[idx] ? rawRows[idx][col] : null;
      if (typeof rawCell === 'number' && String(Math.trunc(Math.abs(rawCell))).length >= 15) {
        res.valid = false;
        res.errors = ['身份证号以数值格式存储，精度可能已丢失，请将该列设为文本格式后重新导入'];
        res.checks = [];
      }

      total++;
      if (res.valid) pass++;
      else fail++;

      results.push({
        index: idx,
        rowNumber: state.rowOffset + idx + 1,
        value: value,
        valid: res.valid,
        message: res.valid ? '' : res.errors.join('；')
      });

      if (k % 250 === 0 || k === work.length - 1) {
        var pct = Math.round(((k + 1) / work.length) * 100);
        bar.style.width = pct + '%';
        progressText.textContent = '校验中 ' + (k + 1) + ' / ' + work.length;
        await tick();
      }
    }

    state.results = results;
    state.runStats = { total: total, pass: pass, fail: fail };

    bar.style.width = '100%';
    progressText.textContent = '校验完成';
    setTimeout(function () { progress.classList.add('hidden'); }, 600);
    btn.textContent = '重新校验';
    btn.disabled = false;

    renderBatchResult();
  }

  function renderBatchResult() {
    if (!state.runStats) return;
    var stats = state.runStats;

    $('#stat-total').textContent = stats.total;
    $('#stat-pass').textContent = stats.pass;
    $('#stat-fail').textContent = stats.fail;

    var summary = $('#batch-summary');
    summary.innerHTML = '';
    summary.className = 'batch-summary ' + (stats.fail === 0 ? 'ok' : 'bad');

    if (stats.fail === 0) {
      summary.appendChild(document.createTextNode('本次共校验 '));
      summary.appendChild(el('span', 'hl', String(stats.total)));
      summary.appendChild(document.createTextNode(' 条身份证号，全部校验通过。导出的文件将与原始文件保持一致。'));
    } else {
      summary.appendChild(document.createTextNode('本次共校验 '));
      summary.appendChild(el('span', 'hl', String(stats.total)));
      summary.appendChild(document.createTextNode(' 条身份证号，通过 '));
      summary.appendChild(el('span', 'hl', String(stats.pass)));
      summary.appendChild(document.createTextNode(' 条，异常 '));
      summary.appendChild(el('span', 'hl', String(stats.fail)));
      summary.appendChild(document.createTextNode(' 条。已在身份证号列右侧新增「身份证号校验结果」列。'));
    }

    /* 异常明细 */
    var errWrap = $('#error-table-wrap');
    var errTable = $('#error-table');
    errTable.innerHTML = '';
    var errors = state.results.filter(function (r) { return !r.valid; });

    if (errors.length) {
      var thead = document.createElement('thead');
      var hr = document.createElement('tr');
      hr.appendChild(el('th', 'rowno', '行号'));
      hr.appendChild(el('th', '', '身份证号'));
      hr.appendChild(el('th', '', '错误说明'));
      thead.appendChild(hr);
      errTable.appendChild(thead);

      var tbody = document.createElement('tbody');
      errors.slice(0, 50).forEach(function (item) {
        var tr = document.createElement('tr');
        tr.appendChild(el('td', 'rowno', String(item.rowNumber)));
        tr.appendChild(el('td', 'err-id', item.value));
        tr.appendChild(el('td', 'err-msg', item.message));
        tbody.appendChild(tr);
      });
      errTable.appendChild(tbody);

      $('#error-count-note').textContent = errors.length > 50
        ? '共 ' + errors.length + ' 条，仅展示前 50 条'
        : '共 ' + errors.length + ' 条';
      errWrap.classList.remove('hidden');
    } else {
      errWrap.classList.add('hidden');
    }

    var hint = $('#export-hint');
    if (stats.fail === 0) {
      hint.textContent = '当前没有异常号码，导出文件与原文件一致。';
    } else if (state.kind === 'excel') {
      hint.textContent = '导出时将在原表身份证号列右侧插入结果列，其余工作表与内容保持不变。';
    } else {
      hint.textContent = '导出文件使用 UTF-8 编码，可直接用 Excel 打开。';
    }

    $('#batch-result').classList.remove('hidden');
    $('#batch-result').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  /* ---------------- 导出 ---------------- */
  function downloadBlob(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  }

  function guessMime(ext) {
    if (ext === 'xlsx') return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    if (ext === 'xls') return 'application/vnd.ms-excel';
    if (ext === 'csv') return 'text/csv;charset=utf-8';
    return 'text/plain;charset=utf-8';
  }

  function insertColumn(ws, colIdx) {
    var ref = ws['!ref'];
    if (!ref) return;

    var range = XLSX.utils.decode_range(ref);

    for (var r = range.e.r; r >= range.s.r; r--) {
      for (var c = range.e.c; c >= colIdx; c--) {
        var src = XLSX.utils.encode_cell({ r: r, c: c });
        var dst = XLSX.utils.encode_cell({ r: r, c: c + 1 });
        if (ws[src] !== undefined) {
          ws[dst] = ws[src];
        } else {
          delete ws[dst];
        }
        delete ws[src];
      }
    }

    range.e.c += 1;
    ws['!ref'] = XLSX.utils.encode_range(range);

    if (Array.isArray(ws['!cols'])) {
      var cols = ws['!cols'].slice();
      while (cols.length < colIdx) cols.push({});
      cols.splice(colIdx, 0, { wch: 36 });
      ws['!cols'] = cols;
    }

    if (Array.isArray(ws['!merges'])) {
      ws['!merges'] = ws['!merges'].map(function (m) {
        var s = { r: m.s.r, c: m.s.c };
        var e = { r: m.e.r, c: m.e.c };
        if (s.c >= colIdx) s.c += 1;
        if (e.c >= colIdx) e.c += 1;
        return { s: s, e: e };
      });
    }
  }

  function setCellText(ws, row, col, text) {
    var addr = XLSX.utils.encode_cell({ r: row, c: col });
    ws[addr] = { t: 's', v: text };
  }

  function exportExcel(outName) {
    var wb = XLSX.read(state.rawBytes, { type: 'array', cellDates: true });
    var ws = wb.Sheets[state.sheetName];
    if (!ws) throw new Error('找不到工作表');

    var insertAt = state.sheetStartCol + state.idCol + 1;
    insertColumn(ws, insertAt);

    if (state.hasHeader) {
      setCellText(ws, state.sheetStartRow + state.headerIndex, insertAt, '身份证号校验结果');
    }

    state.results.forEach(function (item) {
      if (!item.valid) {
        setCellText(ws, state.sheetStartRow + item.index, insertAt, item.message);
      }
    });

    var bookType = state.ext === 'xls' ? 'biff8' : 'xlsx';
    var out = XLSX.write(wb, {
      bookType: bookType,
      type: 'array',
      cellDates: true
    });

    downloadBlob(new Blob([out], { type: guessMime(state.ext) }), outName);
  }

  function quoteField(value, delimiter) {
    var s = value == null ? '' : String(value);
    if (s.indexOf(delimiter) !== -1 || s.indexOf('"') !== -1 || /[\r\n]/.test(s)) {
      return '"' + s.replace(/"/g, '""') + '"';
    }
    return s;
  }

  function exportText(outName) {
    var delimiter = state.multiColumn ? state.delimiter : '\t';
    var insertAt = state.idCol + 1;

    var rows = state.rows.map(function (row) { return row.slice(); });
    rows.forEach(function (row) {
      while (row.length < state.width) row.push('');
      row.splice(insertAt, 0, '');
    });

    if (state.hasHeader) {
      rows[state.headerIndex][insertAt] = '身份证号校验结果';
    }

    state.results.forEach(function (item) {
      if (!item.valid) rows[item.index][insertAt] = item.message;
    });

    var content = rows.map(function (row) {
      return row.map(function (cell) { return quoteField(cell, delimiter); }).join(delimiter);
    }).join(state.lineEnding);

    downloadBlob(new Blob(['\uFEFF' + content], { type: guessMime(state.ext) }), outName);
  }

  function exportResult() {
    if (!state.runStats || !state.file) {
      toast('请先完成批量校验', 'error');
      return;
    }

    var ext = state.ext;
    var baseName = state.file.name.replace(/\.[^.]+$/, '');
    var outName = baseName + '_校验结果.' + ext;

    try {
      /* 全部通过：直接导出原始文件，保证内容完全一致 */
      if (state.runStats.fail === 0) {
        downloadBlob(new Blob([state.rawBytes], { type: guessMime(ext) }), outName);
        toast('导出完成：文件与原始文件一致');
        return;
      }

      if (state.kind === 'excel') {
        exportExcel(outName);
      } else {
        exportText(outName);
      }
      toast('校验结果文件已导出');
    } catch (err) {
      console.error(err);
      toast('导出失败：' + (err && err.message ? err.message : '未知错误'), 'error');
    }
  }

  /* ---------------- 批量交互绑定 ---------------- */
  (function initBatch() {
    var dropzone = $('#dropzone');
    var fileInput = $('#file-input');

    function openPicker() { fileInput.click(); }

    dropzone.addEventListener('click', openPicker);
    dropzone.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openPicker();
      }
    });

    ['dragenter', 'dragover'].forEach(function (name) {
      dropzone.addEventListener(name, function (e) {
        e.preventDefault();
        e.stopPropagation();
        dropzone.classList.add('dragover');
      });
    });

    ['dragleave', 'drop'].forEach(function (name) {
      dropzone.addEventListener(name, function (e) {
        e.preventDefault();
        e.stopPropagation();
        dropzone.classList.remove('dragover');
      });
    });

    dropzone.addEventListener('drop', function (e) {
      var files = e.dataTransfer && e.dataTransfer.files;
      if (files && files.length) loadFile(files[0]);
    });

    fileInput.addEventListener('change', function () {
      if (fileInput.files && fileInput.files.length) loadFile(fileInput.files[0]);
      fileInput.value = '';
    });

    $('#file-remove').addEventListener('click', function () {
      state.file = null;
      state.workbook = null;
      state.rows = [];
      state.rawRows = [];
      state.results = null;
      state.runStats = null;
      state.idCol = -1;
      $('#file-card').classList.add('hidden');
      $('#batch-result').classList.add('hidden');
      $('#dropzone').classList.remove('hidden');
    });

    $('#sheet-select').addEventListener('change', function (e) {
      if (!state.workbook) return;
      try {
        loadSheet(e.target.value);
        refreshFileUI();
      } catch (err) {
        toast('切换工作表失败：' + err.message, 'error');
      }
    });

    $('#column-select').addEventListener('change', function (e) {
      if (e.target.value === '') return;
      state.idCol = Number(e.target.value);
      state.columnAuto = false;
      renderPreview();
      updateDetectStatus();
      resetBatchOutput();
    });

    $('#batch-run').addEventListener('click', function () {
      runBatch();
    });

    $('#export-btn').addEventListener('click', exportResult);
  })();

  window.toolHubToast = toast;

  /* ---------------- 全局错误兜底 ---------------- */
  window.addEventListener('unhandledrejection', function (e) {
    console.error(e.reason);
    toast('发生错误：' + (e.reason && e.reason.message ? e.reason.message : '未知错误'), 'error');
  });
})();
