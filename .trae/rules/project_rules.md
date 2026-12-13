# 工具仓 TOOLHUB · 项目上下文与开发规则

> 用途：本文件是项目的长期上下文。每次新会话开始前先读这里，不必再追问项目背景。
> 维护原则：架构、约定、坑发生变化时同步更新本文件；一次性调试过程不要写进来。

## 一、项目定位

纯本地离线运行的「工具集合」桌面应用：一个静态页面 + 可选的 Python 本地服务，用 Edge/Chrome 的 `--app` 窗口模式打开，视觉与交互按桌面软件设计。

两条不可让步的产品底线：

1. **完全离线**：不引入 CDN，不发起外部网络请求，第三方库一律放 `vendor/` 本地引用。
2. **数据不出本机**：所有文件解析、OCR 推理都在本地完成，界面上明确写「数据不上传」。

## 二、技术栈与硬约束

- 前端：原生 HTML / CSS / JavaScript，**无框架、无构建、无 npm**。JS 用 IIFE + ES5 风格写法（`var`、`function`），新增模块沿用这个风格。
- 本地服务：Python 3 标准库 `http.server`（`ThreadingTCPServer`），只绑定 `127.0.0.1` 的随机端口，暴露 `/api/health` 与 `/api/ocr`。
- OCR 引擎：RapidOCR + ONNX Runtime，模型为 PaddleOCR PP-OCRv5 系列，随程序离线分发。
- 界面文案全部中文；代码注释中文，只写「为什么」，不复述代码。

## 三、目录结构

```
index.html                单页入口：侧边栏工具导航 + 两个工具视图（idcard / ocr）
launcher.py               桌面启动器：起本地服务 → 找 Edge/Chrome → --app 窗口打开
ocr_engine.py             OcrEngine：按 mode 懒加载 RapidOCR 实例，返回 texts/scores/elapsed
启动工具仓.bat            优先启动已打包的 ToolHub.exe，否则回落 python launcher.py
manifest.webmanifest      PWA 清单
assets/css/style.css      全部样式（深色科技风，bg-grid + bg-glow 背景层）
assets/js/app.js          身份证校验工具：单号渲染、批量解析/检测列/校验/导出、视图切换
assets/js/idcard.js       IDCard.validate 纯校验逻辑（无 DOM），挂到 window.IDCard
assets/js/region-data.js  window.REGION_DATA = {p:省, c:市, a:区县}，国家统计局 2024 版
assets/js/region-history.js window.REGION_HISTORY，GB2260 历史区划（来源 xihan123/gb2260，CC0）
assets/js/ocr.js          OCR 工具全部交互：导入/PDF 拆分/框选/识别/校对/导出
assets/js/calllog.js      话单分析：HD(手机号码).csv 导入、去重、通话统计与自绘图表
assets/js/cdr-geo.js      话单分析：全国区县中心点（离线反查基站地址，生成产物）
assets/js/cdr-roads.js    话单分析：徐州道路名格网（离线反查“附近道路”，生成产物）
sample data/              话单样本（HD(手机号码).csv），仅本地测试用
vendor/                   离线依赖：xlsx.full.min.js、pdfjs、tesseract（历史遗留）、ocr-models(未入库)
```

## 四、关键数据流

**启动链**：`启动工具仓.bat` → `launcher.py` → 起服务 → `open_app_window()` 用独立 `BrowserProfile` 启动 `--app=http://127.0.0.1:<随机端口>/index.html`。启动前会先杀掉占用同一 profile 的旧窗口（否则 Edge 会把 URL 转交旧进程然后自身退出）。异常写 `%LOCALAPPDATA%\ToolHub\launcher.log`，地址写 `url.txt`。

**工具切换**：`app.js` 的 `initTabs` 管视图显隐；`ocr.js` 暴露 `window.OCR.activate()`，首次进入 OCR 视图时才初始化。

**OCR 链路**：`ocr.js` 用 `location.protocol` 判断是否跑在本地服务下；不是（直接双击 index.html）就显示「需要通过本地程序打开」提示。识别时 `canvas` 截取整图或框选区域 → `POST api/ocr`（base64，上限 60MB）→ `ocr_engine.recognize()`。PDF 用 pdf.js 逐页转 canvas 后按「图」处理，长边压到 3200px。

**批量校验链路**：`app.js` 读 xlsx/xls/csv/txt → `detectDelimiter`/`parseDelimited`/SheetJS → `detectColumn()` 自动猜身份证列 → 逐行 `IDCard.validate(..., {includeRegion:false})` → 导出时用 `insertColumn()` 在**身份证号列右侧插入「身份证号校验结果」列**，每行填 `item.message`。xlsx 走 SheetJS（需同步处理 `!ref`/`!cols`/`!merges` 右移），csv/txt 走文本拼接。

## 五、已实现功能（按提交脉络）

| 提交 | 内容 |
| --- | --- |
| `817cb0c` | 平台骨架 + 身份证号校验（单号 + 批量） |
| `b4ea5e4` | 新增 OCR 工具（当时用 tesseract.js），放大校验结果字号 |
| `4eb0e07` | 桌面启动器 + 品牌图标，支持完全离线运行 |
| `d05ce90` | OCR 换 PaddleOCR PP-OCRv5，支持 PDF 与手写增强 |
| `5e62b6a` → `9c4189c` | 手写增强改读光专用手写模型，随后整体回退到 PP-OCRv5 方案 |
| `aba3cce` | 身份证校验支持历史行政区划识别与历史区划展示 |

## 六、必须遵守的实现约定

**身份证校验（`idcard.js`）**
- 校验码用 ISO 7064 MOD 11-2，权重表 `WEIGHTS`，尾码可为 `X`。
- 兼容 15 位旧号，内部先升位为 18 位再校验，结果里 `isLegacy15` 标记并在界面注明「15 位升位」。
- `resolveRegion(code)` 的兜底顺序固定为：区县精确匹配 → 历史区划 → 市级 → 省级。不要调换，否则历史区划的号码会被误判为「区县不存在」。
- 历史区划条目结构：`REGION_HISTORY[code] = [省, 市, 区县, 起始年, 结束年, 新码]`；命中时 `historical=true`，新码能在现行 `REGION_DATA.a` 里查到就补 `newName`，界面上用 `#region-note` 提示「已撤销/更名」。
- 同一城市的通用市名（`GENERIC_CITY`）不展示，避免出现「省 / 省辖市 / 区」这类冗余路径。

**OCR（`ocr.js` / `ocr_engine.py`）**
- 两种模式不可合并：`fast` = mobile 检测 + mobile 识别；`handwriting` = server 检测 + server 识别。改模型只改 `ocr_engine.py` 顶部的常量。
- 引擎实例按 mode 缓存（`_engines`），并且推理全程持 `_lock`，不要去掉——RapidOCR 实例不是线程安全的。
- `Global.text_score` 固定 0.45，调低会明显增加噪声行。
- Word 导出是 HTML 伪装成 `.doc` 的 Blob，不引第三方 docx 库。

**话单分析（`calllog.js`）**
- 输入固定为 `HD(手机号码).csv`，GB18030 编码；单元格是 `"值\t"` 形式，解析后必须清掉尾随制表符。本机号码从文件名括号里取。导入成功后隐藏导入面板、直接进入分析区。
- 「一键清洗」同时做两件事：删除通话时长为 0 的记录，再删重复记录。**清洗后的数据就是唯一统计口径，不要再加「仅有效通话 / 全部记录」这类切换**——加过一版已被用户否掉。
- 去重键固定为「对方号码 + 通话时长 + 开始时间 + 事件类型」，同组保留字段最完整的一条（IMEI/IMSI/LAC/CI/经纬度非空多者优先）。
- 明细与统计是同一个面板，自上而下顺序固定为：维度筛选 → 统计卡 → 明细表 → 可视化。**不要再加「绘制图表」按钮**，切换维度即自动重绘。
- 统计数字只用卡片展示；图分两类：按天的「通话次数 / 通话时长」平滑趋势折线（SVG，hover 显示当天次数与时长），以及对方号码 TOP 20 条形图，标题必须写清维度。
- 月份下拉只列出该年份真正有数据的月份（如 2024 年只有 12 月），不要固定给 12 个月。
- 所有明细表都要支持列头点击排序、按对方号码筛选、分页（每页 100 条）。明细里的号码筛选会同时改变**顶部六张统计卡与两张折线趋势图**的口径（关键词匹配对方号码，标题与明细标题会带上该号码），**TOP 20 排行仍按整个维度统计**，明细表自身照旧只展示匹配行。
- 一键清洗只展示一行汇总，不再展示「已删除记录明细」。
- 夜间通话固定为 21:00–次日 09:00。
- 图表全部用 DOM / CSS / SVG 自绘，**不要引入任何图表库**（离线约束）。
- **位置分析（04 面板）**：数据源同样是清洗后的记录，只取经纬度有效的行（`0,0`、空值、越界坐标一律视为无位置）。站点按 **LAC + CI 归并**，缺 LAC/CI 时退回按坐标四位小数归并；面板自上而下为「维度筛选（年份/月份/时段/对方号码）→ 基站位置数统计卡 → 位置明细表」。只展示「基站位置数」一张卡，不再加别的统计卡。
- 地址来源是 `assets/js/cdr-geo.js` 里的**全国区县中心点**（`window.CDR_GEO`，由 AreaCity-JsSpider-StatsGov 的 `ok_geo.csv` 离线抽取，条目格式 `省 市 区县|经度|纬度`），用最近中心点反查，精度到区县，**不是基站库真实地址**。该文件是生成产物，行政区划调整后需重新生成，不要手改。
- **徐州范围**额外叠加 `assets/js/cdr-roads.js` 的道路名格网（`window.CDR_ROADS`，来源 OpenStreetMap 江苏省抽取、ODbL 许可，0.005° 约 500 米格网，格网内取出现最多的带名道路），地址显示为「省 市 区县 · XX路附近」；该文件只覆盖徐州及紧邻区域，其他地区仍只有区县。找不到道路时自动只显示区县，不要为此加兜底文案。
- 界面文案必须写明「徐州范围精确到附近道路，其他地区到区县」，不要暗示这是基站库的门牌级定位。
- 明细表的「基站地址」列紧跟在「基站经纬度」之后，与位置分析共用同一个反查函数（按坐标 3 位小数缓存，避免逐行全量扫描）。

**界面**
- 校验结果区域的字号是用户特意要求放大的，不要为了「视觉平衡」调小。
- 新增工具时，在侧边栏 `tool-nav` 增加 `button.tool-item[data-tool]`，在 `main` 里加一个 `.view` 区块，并把顶部面包屑与 `top-chip` 一起换掉。
- 主题由 `<html data-theme="dark|light">` 控制，配色令牌集中在 `style.css` 顶部的 `:root` 与 `html[data-theme="light"]`；新增颜色一律先加令牌，不要在规则里写死深色值，否则浅色主题会露出深色块。用户的选择存在 `localStorage` 的 `toolhub-theme` / `toolhub-sidebar`，由 `index.html` `<head>` 的内联脚本在首帧前写入，避免闪烁。
- 侧边栏收起由 `<html data-sidebar="collapsed">` 控制（`.side-toggle` 按钮触发），收起后宽度 84px、只留图标，同时把 `.view` 的 `max-width` 从 1080 放到 1320；小屏（≤720px）不做收起。
- 字号整体比初版放大了约一级（见 `style.css` 末尾「排版：整体放大字号与字重」段落），后续新增模块请沿用该段里的字号基准，不要退回 9–11px 的小字。

## 七、已知坑与待办

1. **`vendor/ocr-models/` 未入库**（`.gitignore` 排除）。git clone 后 OCR 直接不可用，需要补齐 5 个 ONNX：`ch_PP-OCRv5_det_mobile/server.onnx`、`ch_PP-OCRv5_rec_mobile/server.onnx`、`ch_ppocr_mobile_v2.0_cls_mobile.onnx`。缺哪个由 `/api/health` 的 `missing_models` 报出来。
   - 补法：从 ModelScope 的 `RapidAI/RapidOCR` 仓库取，路径 `onnx/PP-OCRv5/det/`、`onnx/PP-OCRv5/rec/`。
   - **cls 必须用 `onnx/PP-OCRv4/cls/ch_ppocr_mobile_v2.0_cls_mobile.onnx`**：PP-OCRv5 目录下已换成 LCNet 版，文件名与 `ocr_engine.py` 顶部的常量对不上。
   - 参考大小：det_mobile 4.8MB、rec_mobile 16.6MB、det_server 88.1MB、rec_server 84.6MB、cls 0.6MB。大小不符就是没下全，用这个对账。
2. **`onnxruntime` 必须锁 1.19.2**。在 i7-8750H + Python 3.12 上，1.22 报 `ImportError: DLL load failed ... 动态链接库(DLL)初始化例程失败`，1.31 直接 access violation 崩进程（连 `import onnxruntime` 都过不去）。装 `rapidocr` 时若把它顺带升级，整条 OCR 链路就废了，表现为「OCR 运行环境未就绪」或进程瞬间退出。恢复：`python -m pip install --no-deps --force-reinstall onnxruntime==1.19.2`。
3. 手写增强曾试过「读光专用手写模型」（`5e62b6a`），随后被 `9c4189c` 整体回退。回退原因在仓库里没有记录；如果还想往这个方向走，先看这两个提交的 diff，并重新评估识别质量与耗时的取舍。
4. `vendor/tesseract`、`vendor/tessdata` 是早期 OCR 方案的遗留资源，当前代码已不引用，可清理（确认无引用后再删）。
5. 侧边栏只剩一个「更多工具」占位按钮（`disabled`），新增工具时替换它，并同步 `03 / 04` 这个计数。
6. `ToolHub.exe` / `ToolHub/` / `build/` / `dist/` 均不入库，打包用 PyInstaller（`--noconsole`，把 `vendor/ocr-models` 一起打进去）。

## 八、运行与验证

```powershell
python launcher.py                    # 正常启动（自动开应用窗口）
$env:TOOLHUB_NO_BROWSER=1; python launcher.py   # 只起服务，便于自动化测试
```

- 只想看 UI：直接双击 `index.html` 即可，身份证工具全功能可用；OCR 会提示必须走本地程序。
- 改完 OCR 或校验逻辑，至少验证：`/api/health` 返回 `ok:true`、单号「有效号码」示例 `440305199005201233` 通过、批量导出文件里新列位置正确。

## 九、提交规范

`feat:` / `fix:` / `revert:` / `docs:` + 中文说明，一次提交只做一件事；对外行为变化写在标题里，方便后续追溯需求演进。
