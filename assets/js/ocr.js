/* ============================================================
 * 工具仓 · OCR 文字识别
 * 引擎：PaddleOCR PP-OCRv5（RapidOCR + ONNX Runtime，本地离线）
 * 支持：图片 / PDF 逐页 / 批量 / 框选 / 手写增强
 * ============================================================ */
(function () {
  'use strict';

  var $ = function (sel) { return document.querySelector(sel); };
  var IMAGE_RE = /\.(jpe?g|png|webp|bmp|gif)$/i;
  var PDF_RE = /\.pdf$/i;
  var MAX_SIDE = 3200;
  var uid = 0;

  var state = {
    images: [],
    currentId: null,
    mode: 'fast',
    running: false,
    stop: false,
    initialized: false,
    modelLoaded: false,
    available: location.protocol === 'http:' || location.protocol === 'https:'
  };

  var dom = {};
  var drag = null;

  function toast(message, type) {
    if (window.toolHubToast) window.toolHubToast(message, type);
    else if (type === 'error') console.error(message);
  }

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function clamp01(n) {
    return Math.max(0, Math.min(1, n));
  }

  function current() {
    for (var i = 0; i < state.images.length; i++) {
      if (state.images[i].id === state.currentId) return state.images[i];
    }
    return null;
  }

  function isImageFile(file) {
    return !!file && (IMAGE_RE.test(file.name || '') || /^image\//i.test(file.type || ''));
  }

  function isPdfFile(file) {
    return !!file && (PDF_RE.test(file.name || '') || file.type === 'application/pdf');
  }

  function fileKey(file) {
    return (file.name || '') + '|' + file.size + '|' + (file.lastModified || 0);
  }

  function normalizeText(text) {
    return String(text || '')
      .replace(/\f/g, '\n')
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map(function (line) { return line.replace(/[ \t]+$/, ''); })
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function timestamp() {
    var d = new Date();
    function p(n) { return n < 10 ? '0' + n : String(n); }
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '_' + p(d.getHours()) + p(d.getMinutes());
  }

  function showProgress(progress, text) {
    if (!dom.progress) return;
    dom.progress.classList.remove('hidden');
    var pct = Math.max(2, Math.min(100, Math.round(progress * 100)));
    dom.progressBar.style.width = pct + '%';
    dom.progressText.textContent = text;
  }

  function hideProgress() {
    if (dom.progress) dom.progress.classList.add('hidden');
    if (dom.progressBar) dom.progressBar.style.width = '0';
  }

  /* ---------------- 图片加载 ---------------- */
  function loadImage(item) {
    var img = new Image();
    img.decoding = 'async';
    item.ready = new Promise(function (resolve) {
      img.onload = function () {
        item.img = img;
        item.width = img.naturalWidth;
        item.height = img.naturalHeight;
        if (state.currentId === item.id) renderViewer();
        renderThumbs();
        resolve(true);
      };
      img.onerror = function () {
        item.status = 'fail';
        item.error = '图片无法读取';
        renderThumbs();
        resolve(false);
      };
    });
    img.src = item.url;
  }

  function createImageItem(file, key, name) {
    return {
      id: 'img_' + (++uid),
      key: key,
      file: file,
      name: name,
      size: file ? file.size : 0,
      url: URL.createObjectURL(file),
      objectUrl: true,
      img: null,
      width: 0,
      height: 0,
      selection: null,
      text: '',
      status: 'pending',
      error: '',
      ready: null,
      pdf: false
    };
  }

  /* ---------------- PDF 导入 ---------------- */
  function ensurePdfLib() {
    if (!window.pdfjsLib) throw new Error('PDF 解析组件未加载');
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdfjs/pdf.worker.min.js';
    return window.pdfjsLib;
  }

  function canvasToBlob(canvas) {
    return new Promise(function (resolve) {
      if (canvas.toBlob) {
        canvas.toBlob(function (blob) { resolve(blob); }, 'image/jpeg', 0.92);
      } else {
        resolve(null);
      }
    });
  }

  async function importPdf(file, added) {
    var pdfjsLib = ensurePdfLib();
    var buffer = await file.arrayBuffer();
    var doc = await pdfjsLib.getDocument({ data: new Uint8Array(buffer), isEvalSupported: false }).promise;
    var total = doc.numPages;
    try {
      for (var p = 1; p <= total; p++) {
        var key = fileKey(file) + '#p' + p;
        if (state.images.some(function (item) { return item.key === key; })) continue;
        showProgress(Math.max(0.05, p / total), '正在解析 PDF 第 ' + p + '/' + total + ' 页…');
        var page = await doc.getPage(p);
        var base = page.getViewport({ scale: 1 });
        var scale = Math.min(2.4, Math.max(1.5, 1800 / Math.max(1, base.width)));
        var viewport = page.getViewport({ scale: scale });
        var canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(viewport.width));
        canvas.height = Math.max(1, Math.round(viewport.height));
        var ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport: viewport }).promise;

        var blob = await canvasToBlob(canvas);
        var item = {
          id: 'img_' + (++uid),
          key: key,
          file: null,
          name: file.name + ' · 第 ' + p + ' 页',
          size: blob ? blob.size : 0,
          url: blob ? URL.createObjectURL(blob) : canvas.toDataURL('image/jpeg', 0.92),
          objectUrl: !!blob,
          img: null,
          width: 0,
          height: 0,
          selection: null,
          text: '',
          status: 'pending',
          error: '',
          ready: null,
          pdf: true,
          pdfPage: p,
          pdfName: file.name
        };
        state.images.push(item);
        added.push(item);
        loadImage(item);
        page.cleanup();
        canvas.width = canvas.height = 0;
      }
    } finally {
      if (doc.destroy) doc.destroy();
    }
  }

  /* ---------------- 文件导入 ---------------- */
  async function addFiles(fileList) {
    if (!state.available) {
      toast('请双击桌面「工具仓」快捷方式打开后再使用 OCR', 'error');
      return;
    }
    var files = Array.prototype.slice.call(fileList || []).filter(function (file) {
      return isImageFile(file) || isPdfFile(file);
    });
    if (!files.length) {
      toast('未找到支持的文件（JPG / PNG / WEBP / BMP / GIF / PDF）', 'error');
      return;
    }

    var added = [];
    var pdfCount = 0;
    try {
      for (var i = 0; i < files.length; i++) {
        var file = files[i];
        if (isPdfFile(file)) {
          pdfCount += 1;
          try {
            await importPdf(file, added);
          } catch (err) {
            console.error(err);
            toast('PDF 解析失败：' + file.name + '（' + (err && err.message ? err.message : err) + '）', 'error');
          }
        } else {
          var key = fileKey(file);
          if (state.images.some(function (item) { return item.key === key; })) continue;
          var item = createImageItem(file, key, file.name || ('图片 ' + (state.images.length + 1)));
          state.images.push(item);
          added.push(item);
          loadImage(item);
        }
      }
    } finally {
      hideProgress();
    }

    if (!added.length) {
      toast('这些文件已经在列表中了');
      return;
    }

    dom.dropzone.classList.add('hidden');
    dom.filebar.classList.remove('hidden');
    dom.thumbs.classList.remove('hidden');
    if (!state.currentId) select(added[0].id);
    updateFileCount();
    renderThumbs();
    toast('已添加 ' + added.length + ' 项' + (pdfCount ? '（含 ' + pdfCount + ' 个 PDF）' : ''));
  }

  function select(id) {
    state.currentId = id;
    drag = null;
    renderViewer();
    renderThumbs();
    renderLines();
    updateExportHint();
  }

  function renderViewer() {
    var item = current();
    if (!item) {
      dom.workspace.classList.add('hidden');
      return;
    }
    dom.workspace.classList.remove('hidden');
    dom.currentName.textContent = item.name;
    if (dom.image.getAttribute('src') !== item.url) {
      dom.image.src = item.url;
    }
    syncSelection();
  }

  function setBox(x, y, w, h) {
    dom.selectBox.style.left = (x * 100) + '%';
    dom.selectBox.style.top = (y * 100) + '%';
    dom.selectBox.style.width = (w * 100) + '%';
    dom.selectBox.style.height = (h * 100) + '%';
  }

  function syncSelection() {
    var item = current();
    var sel = item && item.selection;
    if (sel) {
      dom.selectBox.classList.remove('hidden');
      setBox(sel.x, sel.y, sel.w, sel.h);
    } else {
      dom.selectBox.classList.add('hidden');
    }
    if (item && sel && item.width) {
      dom.selectionInfo.textContent = '选区 ' + Math.round(sel.w * item.width) + ' × ' + Math.round(sel.h * item.height) + ' px';
    } else {
      dom.selectionInfo.textContent = item && item.pdf ? ('第 ' + item.pdfPage + ' 页 · 整页') : '整张图片';
    }
    dom.runRegion.disabled = state.running || !sel;
    dom.clearSel.disabled = state.running || !sel;
  }

  function renderThumbs() {
    if (!dom.thumbs) return;
    dom.thumbs.innerHTML = '';
    state.images.forEach(function (item) {
      var thumb = el('div', 'ocr-thumb' + (item.id === state.currentId ? ' active' : ''));
      thumb.title = item.name;

      var img = new Image();
      img.src = item.url;
      img.alt = item.name;
      thumb.appendChild(img);

      var stateMap = { pending: '待识别', running: '识别中', done: '已完成', fail: '失败' };
      thumb.appendChild(el('span', 'ocr-thumb-state ' + item.status, stateMap[item.status] || '待识别'));
      thumb.appendChild(el('span', 'ocr-thumb-name', item.name));

      var del = el('button', 'ocr-thumb-del', '×');
      del.type = 'button';
      del.title = '移除这一项';
      del.addEventListener('click', function (e) {
        e.stopPropagation();
        removeItem(item.id);
      });
      thumb.appendChild(del);

      thumb.addEventListener('click', function () { select(item.id); });
      dom.thumbs.appendChild(thumb);
    });
  }

  function updateFileCount() {
    if (!dom.fileCount) return;
    var total = state.images.reduce(function (sum, item) { return sum + (item.size || 0); }, 0);
    var size = total > 1024 * 1024 ? (total / 1024 / 1024).toFixed(1) + ' MB' : Math.max(1, Math.round(total / 1024)) + ' KB';
    dom.fileCount.textContent = '已选择 ' + state.images.length + ' 项 · ' + size;
  }

  function releaseItem(item) {
    if (item.objectUrl && item.url) URL.revokeObjectURL(item.url);
  }

  function removeItem(id) {
    if (state.running) {
      toast('识别进行中，暂时无法删除文件', 'error');
      return;
    }
    var idx = -1;
    for (var i = 0; i < state.images.length; i++) {
      if (state.images[i].id === id) { idx = i; break; }
    }
    if (idx < 0) return;
    releaseItem(state.images[idx]);
    state.images.splice(idx, 1);
    if (!state.images.length) {
      resetAll();
      return;
    }
    if (state.currentId === id) {
      var next = state.images[Math.min(idx, state.images.length - 1)];
      state.currentId = next.id;
    }
    renderThumbs();
    updateFileCount();
    renderViewer();
    renderLines();
    updateExportHint();
  }

  function resetAll() {
    state.images.forEach(releaseItem);
    state.images = [];
    state.currentId = null;
    state.stop = false;
    drag = null;
    if (dom.thumbs) dom.thumbs.innerHTML = '';
    if (dom.thumbs) dom.thumbs.classList.add('hidden');
    if (dom.filebar) dom.filebar.classList.add('hidden');
    if (dom.workspace) dom.workspace.classList.add('hidden');
    if (dom.dropzone) dom.dropzone.classList.remove('hidden');
    if (dom.image) dom.image.removeAttribute('src');
    if (dom.selectBox) dom.selectBox.classList.add('hidden');
    if (dom.lines) dom.lines.innerHTML = '<div class="ocr-empty">尚未识别。点击「识别整图」，或框选区域后点击「识别选区」。</div>';
    if (dom.lineCount) dom.lineCount.textContent = '0 行';
    hideProgress();
    updateExportHint();
  }

  /* ---------------- 识别结果 ---------------- */
  function readLines() {
    var nodes = dom.lines.querySelectorAll('.ocr-line-text');
    return Array.prototype.map.call(nodes, function (node) {
      return node.textContent.replace(/\n+/g, ' ');
    }).join('\n');
  }

  function updateLineCount() {
    var count = dom.lines.querySelectorAll('.ocr-line').length;
    dom.lineCount.textContent = count + ' 行';
  }

  function emptyHint() {
    return '尚未识别。点击「识别整图」，或框选区域后点击「识别选区」。';
  }

  function renderLines() {
    var item = current();
    dom.lines.innerHTML = '';
    if (!item || !item.text) {
      dom.lines.appendChild(el('div', 'ocr-empty', emptyHint()));
      dom.lineCount.textContent = '0 行';
      return;
    }

    var lines = item.text.split('\n');
    lines.forEach(function (line, idx) {
      var row = el('div', 'ocr-line');
      row.appendChild(el('span', 'ocr-line-no', String(idx + 1)));

      var text = el('div', 'ocr-line-text');
      text.contentEditable = 'true';
      text.spellcheck = false;
      text.textContent = line;
      text.addEventListener('input', function () {
        item.text = readLines();
        updateExportHint();
      });
      text.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') e.preventDefault();
      });
      text.addEventListener('paste', function (e) {
        e.preventDefault();
        var raw = (e.clipboardData || window.clipboardData).getData('text') || '';
        document.execCommand('insertText', false, raw.replace(/\r?\n/g, ' '));
      });
      row.appendChild(text);

      var copy = el('button', 'ocr-line-copy');
      copy.type = 'button';
      copy.title = '复制这一行';
      copy.innerHTML = '<svg viewBox="0 0 20 20" fill="none"><rect x="7" y="7" width="9" height="9" rx="1.6" stroke="currentColor" stroke-width="1.4"/><path d="M13 7V5.6A1.6 1.6 0 0 0 11.4 4H5.6A1.6 1.6 0 0 0 4 5.6v5.8A1.6 1.6 0 0 0 5.6 13H7" stroke="currentColor" stroke-width="1.4"/></svg>';
      copy.addEventListener('click', function () {
        copyText(text.textContent);
      });
      row.appendChild(copy);
      dom.lines.appendChild(row);
    });
    updateLineCount();
    updateExportHint();
  }

  function copyText(text) {
    if (!text || !text.trim()) {
      toast('没有可复制的内容', 'error');
      return;
    }
    function fallback() {
      var area = document.createElement('textarea');
      area.value = text;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      try {
        document.execCommand('copy');
        toast('已复制');
      } catch (err) {
        toast('复制失败，请手动选择文本复制', 'error');
      }
      area.remove();
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { toast('已复制'); }, fallback);
    } else {
      fallback();
    }
  }

  function recognizedItems() {
    return state.images.filter(function (item) { return item.text && item.text.trim(); });
  }

  function combinedText() {
    var items = recognizedItems();
    if (!items.length) return '';
    if (items.length === 1) return items[0].text;
    return items.map(function (item) {
      return '【' + item.name + '】\n' + item.text;
    }).join('\n\n');
  }

  function updateExportHint() {
    if (!dom.exportHint) return;
    var count = recognizedItems().length;
    dom.exportHint.textContent = count ? ('已识别 ' + count + ' 项，可导出') : '识别完成后可导出';
  }

  function download(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  }

  function escapeHtml(text) {
    return String(text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function exportTxt() {
    var text = combinedText();
    if (!text) {
      toast('还没有可导出的识别结果', 'error');
      return;
    }
    download(new Blob(['\ufeff' + text], { type: 'text/plain;charset=utf-8' }), 'OCR识别结果_' + timestamp() + '.txt');
    toast('TXT 文件已导出');
  }

  function exportWord() {
    var items = recognizedItems();
    if (!items.length) {
      toast('还没有可导出的识别结果', 'error');
      return;
    }
    var body = items.map(function (item) {
      return '<h2>' + escapeHtml(item.name) + '</h2><p>' + escapeHtml(item.text).replace(/\n/g, '<br>') + '</p>';
    }).join('');
    var html = '<html xmlns:o="urn:schemas-microsoft-com:office:office" ' +
      'xmlns:w="urn:schemas-microsoft-com:office:word" ' +
      'xmlns="http://www.w3.org/TR/REC-html40"><head><meta charset="utf-8">' +
      '<title>OCR 识别结果</title><style>' +
      '@page{size:A4;margin:2cm;}body{font-family:"Microsoft YaHei","SimSun",sans-serif;font-size:12pt;line-height:1.8;color:#222;}' +
      'h1{font-size:16pt;margin:0 0 16pt;}h2{font-size:12.5pt;margin:18pt 0 6pt;color:#1f4e79;}p{margin:0 0 8pt;white-space:pre-wrap;}' +
      '</style></head><body><h1>OCR 识别结果</h1>' + body + '</body></html>';
    download(new Blob(['\ufeff' + html], { type: 'application/msword;charset=utf-8' }), 'OCR识别结果_' + timestamp() + '.doc');
    toast('Word 文件已导出');
  }

  /* ---------------- 识别引擎（本地 PP-OCRv5 服务） ---------------- */
  function makeCanvas(item, selection) {
    var sx = 0;
    var sy = 0;
    var sw = item.width;
    var sh = item.height;
    if (selection) {
      sx = Math.round(selection.x * sw);
      sy = Math.round(selection.y * sh);
      sw = Math.max(1, Math.round(selection.w * item.width));
      sh = Math.max(1, Math.round(selection.h * item.height));
      sx = Math.max(0, Math.min(item.width - 1, sx));
      sy = Math.max(0, Math.min(item.height - 1, sy));
      sw = Math.min(item.width - sx, sw);
      sh = Math.min(item.height - sy, sh);
    }

    var scale = sw < 1000 ? 2 : 1;
    if (sw * scale > MAX_SIDE) scale = MAX_SIDE / sw;
    if (sh * scale > MAX_SIDE) scale = Math.min(scale, MAX_SIDE / sh);

    var canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(sw * scale));
    canvas.height = Math.max(1, Math.round(sh * scale));
    var ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(item.img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
    return canvas;
  }

  async function requestOcr(dataUrl) {
    var res;
    try {
      res = await fetch('api/ocr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: state.mode, image: dataUrl })
      });
    } catch (err) {
      throw new Error('无法连接本地识别服务，请通过桌面「工具仓」快捷方式启动');
    }
    var json = null;
    try { json = await res.json(); } catch (err) { json = null; }
    if (!res.ok || !json || !json.ok) {
      if (res.status === 404 || res.status === 501) {
        throw new Error('当前页面不是由工具仓程序启动的，请双击桌面「工具仓」快捷方式');
      }
      throw new Error((json && json.error) ? json.error : ('识别服务异常（HTTP ' + res.status + '）'));
    }
    return json;
  }

  async function recognizeItem(item, selection) {
    if (!item.ready) throw new Error('图片尚未加载完成');
    var ready = await item.ready;
    if (!ready || !item.img) throw new Error('图片无法读取');

    item.status = 'running';
    item.error = '';
    renderThumbs();
    var canvas = makeCanvas(item, selection);
    var dataUrl = canvas.toDataURL('image/jpeg', 0.95);
    canvas.width = canvas.height = 0;

    showProgress(0.25, state.modelLoaded ? '正在识别…' : '首次识别，正在加载本地模型…');
    var result = await requestOcr(dataUrl);
    item.text = normalizeText((result.texts || []).join('\n'));
    item.status = 'done';
    state.modelLoaded = true;
    if (state.currentId === item.id) renderLines();
    renderThumbs();
    updateExportHint();
    if (!(result.texts || []).length) {
      toast('这一项未识别到文字，可尝试框选区域或切换手写增强', 'error');
    }
    return result;
  }

  function guardReady() {
    if (!state.available) {
      toast('请双击桌面「工具仓」快捷方式打开后再使用 OCR', 'error');
      return false;
    }
    return true;
  }

  function setRunningUI(on) {
    state.running = on;
    dom.runFull.disabled = on;
    dom.runAll.disabled = on;
    dom.stop.disabled = false;
    dom.stop.textContent = '停止';
    dom.stop.classList.toggle('hidden', !on);
    var item = current();
    var hasSel = !!(item && item.selection);
    dom.runRegion.disabled = on || !hasSel;
    dom.clearSel.disabled = on || !hasSel;
    if (dom.modeButtons) {
      dom.modeButtons.forEach(function (btn) { btn.disabled = on; });
    }
  }

  async function runCurrent(useSelection) {
    if (!guardReady() || state.running) return;
    var item = current();
    if (!item) return;
    if (useSelection && !item.selection) {
      toast('请先在图片上拖拽框选识别区域', 'error');
      return;
    }
    if (!useSelection) {
      item.selection = null;
      syncSelection();
    }

    setRunningUI(true);
    try {
      var result = await recognizeItem(item, useSelection ? item.selection : null);
      showProgress(1, '识别完成 · 用时 ' + result.elapsed + ' 秒');
      toast('识别完成');
    } catch (err) {
      engineFailed(err);
    } finally {
      setRunningUI(false);
    }
  }

  async function runAll() {
    if (!guardReady() || state.running || !state.images.length) return;
    state.stop = false;
    setRunningUI(true);

    var total = state.images.length;
    var okCount = 0;
    try {
      for (var i = 0; i < total; i++) {
        if (state.stop) break;
        var item = state.images[i];
        if (!item) continue;
        select(item.id);
        try {
          await recognizeItem(item, item.selection || null);
          okCount += 1;
          showProgress((i + 1) / total, '进度 ' + (i + 1) + '/' + total);
        } catch (err) {
          item.status = 'fail';
          item.error = err && err.message ? err.message : String(err);
          renderThumbs();
          toast('第 ' + (i + 1) + ' 项识别失败：' + item.error, 'error');
          if (/无法连接本地识别服务|不是由工具仓程序启动/.test(item.error)) throw err;
        }
      }
      showProgress(state.stop ? okCount / total : 1, state.stop ? ('已停止 · 完成 ' + okCount + '/' + total) : ('全部完成 · 共 ' + total + ' 项'));
      toast(state.stop ? ('已停止，完成 ' + okCount + ' 项') : ('批量识别完成，共 ' + total + ' 项'));
    } catch (err) {
      engineFailed(err);
    } finally {
      state.stop = false;
      setRunningUI(false);
    }
  }

  function engineFailed(err) {
    var msg = err && err.message ? err.message : String(err);
    console.error(err);
    toast('识别失败：' + msg, 'error');
    var item = current();
    if (item && item.status === 'running') {
      item.status = 'fail';
      item.error = msg;
      renderThumbs();
    }
    showProgress(0, '识别失败');
  }

  /* ---------------- 框选交互 ---------------- */
  function pointerDown(e) {
    var item = current();
    if (!item || !item.img || state.running || !state.available) return;
    if (e.button !== undefined && e.button !== 0) return;
    var rect = dom.canvasWrap.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    drag = {
      rect: rect,
      sx: clamp01((e.clientX - rect.left) / rect.width),
      sy: clamp01((e.clientY - rect.top) / rect.height),
      last: null
    };
    dom.selectBox.classList.remove('hidden');
    setBox(drag.sx, drag.sy, 0, 0);
    try { dom.canvasWrap.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    e.preventDefault();
  }

  function pointerMove(e) {
    if (!drag) return;
    var rect = drag.rect;
    var cx = clamp01((e.clientX - rect.left) / rect.width);
    var cy = clamp01((e.clientY - rect.top) / rect.height);
    var x = Math.min(drag.sx, cx);
    var y = Math.min(drag.sy, cy);
    var w = Math.abs(cx - drag.sx);
    var h = Math.abs(cy - drag.sy);
    drag.last = { x: x, y: y, w: w, h: h };
    setBox(x, y, w, h);
    e.preventDefault();
  }

  function pointerUp(e) {
    if (!drag) return;
    var rect = drag.rect;
    var last = drag.last;
    drag = null;
    var item = current();
    if (item) {
      if (last && last.w * rect.width >= 6 && last.h * rect.height >= 6) {
        item.selection = last;
      } else {
        item.selection = null;
      }
      syncSelection();
    }
    e.preventDefault();
  }

  /* ---------------- 识别模式 ---------------- */
  function setMode(mode) {
    state.mode = mode === 'handwriting' ? 'handwriting' : 'fast';
    if (dom.modeButtons) {
      dom.modeButtons.forEach(function (btn) {
        btn.classList.toggle('active', btn.getAttribute('data-mode') === state.mode);
      });
    }
  }

  /* ---------------- 初始化 ---------------- */
  function init() {
    if (state.initialized) return;
    state.initialized = true;

    dom = {
      notice: $('#ocr-file-notice'),
      dropzone: $('#ocr-dropzone'),
      fileInput: $('#ocr-file-input'),
      folderInput: $('#ocr-folder-input'),
      pickFiles: $('#ocr-pick-files'),
      pickFolder: $('#ocr-pick-folder'),
      filebar: $('#ocr-filebar'),
      fileCount: $('#ocr-file-count'),
      addFiles: $('#ocr-add-files'),
      addFolder: $('#ocr-add-folder'),
      clearFiles: $('#ocr-clear-files'),
      thumbs: $('#ocr-thumbs'),
      workspace: $('#ocr-workspace'),
      mode: $('#ocr-mode'),
      runFull: $('#ocr-run-full'),
      runRegion: $('#ocr-run-region'),
      clearSel: $('#ocr-clear-selection'),
      runAll: $('#ocr-run-all'),
      stop: $('#ocr-stop'),
      progress: $('#ocr-progress'),
      progressBar: $('#ocr-progress-bar'),
      progressText: $('#ocr-progress-text'),
      currentName: $('#ocr-current-name'),
      selectionInfo: $('#ocr-selection-info'),
      canvasWrap: $('#ocr-canvas-wrap'),
      image: $('#ocr-image'),
      selectBox: $('#ocr-select-box'),
      lines: $('#ocr-lines'),
      lineCount: $('#ocr-line-count'),
      copyOne: $('#ocr-copy-one'),
      copyAll: $('#ocr-copy-all'),
      exportTxt: $('#ocr-export-txt'),
      exportDoc: $('#ocr-export-doc'),
      exportHint: $('#ocr-export-hint')
    };

    dom.modeButtons = dom.mode ? Array.prototype.slice.call(dom.mode.querySelectorAll('button[data-mode]')) : [];

    if (!state.available) {
      dom.notice.classList.remove('hidden');
    }

    dom.pickFiles.addEventListener('click', function (e) { e.stopPropagation(); dom.fileInput.click(); });
    dom.pickFolder.addEventListener('click', function (e) { e.stopPropagation(); dom.folderInput.click(); });
    dom.addFiles.addEventListener('click', function () { dom.fileInput.click(); });
    dom.addFolder.addEventListener('click', function () { dom.folderInput.click(); });

    dom.dropzone.addEventListener('click', function (e) {
      if (e.target.closest('button')) return;
      dom.fileInput.click();
    });
    dom.dropzone.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        dom.fileInput.click();
      }
    });

    dom.fileInput.addEventListener('change', function () {
      addFiles(dom.fileInput.files);
      dom.fileInput.value = '';
    });
    dom.folderInput.addEventListener('change', function () {
      addFiles(dom.folderInput.files);
      dom.folderInput.value = '';
    });

    ['dragenter', 'dragover'].forEach(function (name) {
      dom.dropzone.addEventListener(name, function (e) {
        e.preventDefault();
        e.stopPropagation();
        dom.dropzone.classList.add('dragover');
      });
    });
    ['dragleave', 'drop'].forEach(function (name) {
      dom.dropzone.addEventListener(name, function (e) {
        e.preventDefault();
        e.stopPropagation();
        dom.dropzone.classList.remove('dragover');
      });
    });
    dom.dropzone.addEventListener('drop', async function (e) {
      if (!state.available) {
        toast('请双击桌面「工具仓」快捷方式打开后再使用 OCR', 'error');
        return;
      }
      var files = [];
      var items = e.dataTransfer && e.dataTransfer.items;
      if (items && items.length && items[0].webkitGetAsEntry) {
        var entries = [];
        for (var i = 0; i < items.length; i++) {
          var entry = items[i].webkitGetAsEntry();
          if (entry) entries.push(entry);
        }
        var lists = await Promise.all(entries.map(readEntry));
        lists.forEach(function (list) { files = files.concat(list); });
      } else if (e.dataTransfer && e.dataTransfer.files) {
        files = Array.prototype.slice.call(e.dataTransfer.files);
      }
      addFiles(files);
    });

    dom.clearFiles.addEventListener('click', function () {
      if (state.running) {
        toast('识别进行中，暂时无法清空', 'error');
        return;
      }
      resetAll();
      toast('已清空文件列表');
    });

    if (dom.modeButtons.length) {
      dom.modeButtons.forEach(function (btn) {
        btn.addEventListener('click', function () {
          if (state.running) return;
          setMode(btn.getAttribute('data-mode'));
          toast(state.mode === 'handwriting' ? '已切换到手写增强模式（专用手写模型）' : '已切换到快速识别模式');
        });
      });
    }

    dom.runFull.addEventListener('click', function () { runCurrent(false); });
    dom.runRegion.addEventListener('click', function () { runCurrent(true); });
    dom.runAll.addEventListener('click', function () { runAll(); });
    dom.clearSel.addEventListener('click', function () {
      var item = current();
      if (!item) return;
      item.selection = null;
      syncSelection();
    });
    dom.stop.addEventListener('click', function () {
      if (!state.running) return;
      state.stop = true;
      dom.stop.textContent = '停止中…';
      dom.stop.disabled = true;
    });

    dom.copyOne.addEventListener('click', function () {
      var item = current();
      copyText(item ? item.text : '');
    });
    dom.copyAll.addEventListener('click', function () { copyText(combinedText()); });
    dom.exportTxt.addEventListener('click', exportTxt);
    dom.exportDoc.addEventListener('click', exportWord);

    dom.canvasWrap.addEventListener('pointerdown', pointerDown);
    dom.canvasWrap.addEventListener('pointermove', pointerMove);
    dom.canvasWrap.addEventListener('pointerup', pointerUp);
    dom.canvasWrap.addEventListener('pointercancel', pointerUp);

    updateExportHint();
  }

  function readEntry(entry) {
    return new Promise(function (resolve) {
      if (!entry) { resolve([]); return; }
      if (entry.isFile) {
        entry.file(function (file) { resolve([file]); }, function () { resolve([]); });
        return;
      }
      if (entry.isDirectory) {
        var reader = entry.createReader();
        var all = [];
        function readBatch() {
          reader.readEntries(function (entries) {
            if (!entries.length) {
              resolve(all);
              return;
            }
            all = all.concat(entries);
            readBatch();
          }, function () { resolve(all); });
        }
        readBatch();
        return;
      }
      resolve([]);
    });
  }

  function activate() {
    init();
    if (current()) {
      renderViewer();
      renderThumbs();
      renderLines();
    }
    updateExportHint();
  }

  window.OCR = { activate: activate };
})();
