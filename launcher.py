# -*- coding: utf-8 -*-
"""工具仓 TOOLHUB 桌面启动器

在 127.0.0.1 上启动一个本地静态服务，然后用 Edge 的应用窗口模式打开。
所有资源均来自本地，不需要联网。OCR 的 Worker / WASM / 语言模型也由此服务加载。
"""

import base64
import ctypes
import functools
import http.server
import json
import os
import shutil
import socket
import socketserver
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import urllib.parse
import webbrowser

from ocr_engine import OcrEngine

APP_NAME = "工具仓 TOOLHUB"


def base_dir():
    """打包后资源位于 PyInstaller 的临时目录，开发时位于脚本目录。"""
    if getattr(sys, "frozen", False):
        return getattr(sys, "_MEIPASS", os.path.dirname(os.path.abspath(sys.executable)))
    return os.path.dirname(os.path.abspath(__file__))


def data_dir():
    path = os.path.join(os.environ.get("LOCALAPPDATA", tempfile.gettempdir()), "ToolHub")
    os.makedirs(path, exist_ok=True)
    return path


def write_text(path, text):
    try:
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(text)
    except OSError:
        pass


def log(message):
    """记录运行日志，打包为无控制台程序后便于排查问题。"""
    try:
        stamp = time.strftime("%Y-%m-%d %H:%M:%S")
        with open(os.path.join(data_dir(), "launcher.log"), "a", encoding="utf-8") as fh:
            fh.write("[%s] %s\n" % (stamp, message))
    except OSError:
        pass


def message_box(text):
    try:
        ctypes.windll.user32.MessageBoxW(0, text, APP_NAME, 0x10)
    except Exception:
        pass


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    extensions_map = dict(http.server.SimpleHTTPRequestHandler.extensions_map)
    extensions_map[".webmanifest"] = "application/manifest+json"
    extensions_map[".wasm"] = "application/wasm"
    extensions_map[".gz"] = "application/gzip"

    def log_message(self, fmt, *args):
        pass

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def send_json(self, payload, status=200):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = urllib.parse.urlparse(self.path).path
        if path == "/api/health":
            engine = getattr(self.server, "ocr", None)
            self.send_json({
                "ok": True,
                "engine": "RapidOCR · PP-OCRv5 + 读光手写",
                "modes": ["fast", "handwriting"],
                "missing_models": engine.missing_models() if engine else [],
            })
            return
        super().do_GET()

    def do_POST(self):
        path = urllib.parse.urlparse(self.path).path
        if path != "/api/ocr":
            self.send_error(404, "Not Found")
            return

        try:
            length = int(self.headers.get("Content-Length") or 0)
            if length <= 0 or length > 60 * 1024 * 1024:
                raise ValueError("图片数据大小异常")
            data = json.loads(self.rfile.read(length).decode("utf-8"))
            image = data.get("image") or ""
            if image.startswith("data:"):
                image = image.split(",", 1)[1]
            blob = base64.b64decode(image)
            if not blob:
                raise ValueError("空图片数据")
            mode = "handwriting" if data.get("mode") == "handwriting" else "fast"
            result = self.server.ocr.recognize(blob, mode)
            result["ok"] = True
            self.send_json(result)
        except Exception as exc:
            log("OCR 失败：%s\n%s" % (exc, traceback.format_exc()))
            self.send_json({"ok": False, "error": str(exc)})


def start_server(root):
    handler = functools.partial(QuietHandler, directory=root)
    server = socketserver.ThreadingTCPServer(("127.0.0.1", 0), handler)
    server.daemon_threads = True
    server.allow_reuse_address = True
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server


def find_browser():
    candidates = []
    for env in ("ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"):
        root = os.environ.get(env)
        if not root:
            continue
        candidates.extend([
            os.path.join(root, "Microsoft", "Edge", "Application", "msedge.exe"),
            os.path.join(root, "Google", "Chrome", "Application", "chrome.exe"),
        ])
    for path in candidates:
        if path and os.path.isfile(path):
            return path
    for name in ("msedge.exe", "chrome.exe"):
        found = shutil.which(name)
        if found:
            return found
    return None


def close_profile_browser(profile):
    """关闭上次遗留的应用窗口，避免新实例被 Edge 交给旧进程后立即退出。"""
    if not os.path.isdir(profile):
        return
    script = (
        "$p = '%s'; "
        "Get-CimInstance Win32_Process -Filter \"Name='msedge.exe'\" | "
        "Where-Object { $_.CommandLine -and $_.CommandLine.Contains($p) } | "
        "ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"
    ) % profile.replace("'", "''")
    try:
        subprocess.run(
            ["powershell", "-NoProfile", "-NonInteractive", "-Command", script],
            creationflags=0x08000000,
            timeout=20,
            check=False,
        )
    except Exception as exc:
        log("关闭旧应用窗口失败：%s" % exc)
    time.sleep(0.8)


def open_app_window(browser, url):
    profile = os.path.join(data_dir(), "BrowserProfile")
    os.makedirs(profile, exist_ok=True)
    write_text(os.path.join(profile, "First Run"), "")
    close_profile_browser(profile)

    args = [
        browser,
        "--app=" + url,
        "--user-data-dir=" + profile,
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-background-mode",
        "--disable-background-networking",
        "--disable-component-update",
        "--disable-sync",
        "--disable-features=msEdgeFirstRunExperience,msImplicitSignin",
        "--window-size=1500,980",
    ]
    return subprocess.Popen(args)


def main():
    root = base_dir()
    index = os.path.join(root, "index.html")
    if not os.path.isfile(index):
        message_box("未找到 index.html，请确认程序文件完整。")
        return 1

    server = start_server(root)
    server.ocr = OcrEngine(root)
    port = server.server_address[1]
    url = "http://127.0.0.1:%d/index.html" % port
    log("启动本地服务 %s" % url)
    missing = server.ocr.missing_models()
    if missing:
        log("缺少 OCR 模型：%s" % ", ".join(missing))

    # 记录地址，便于排查与自动化测试
    write_text(os.path.join(data_dir(), "url.txt"), url)

    if os.environ.get("TOOLHUB_NO_BROWSER") == "1":
        try:
            while True:
                time.sleep(3600)
        except KeyboardInterrupt:
            pass
        finally:
            server.shutdown()
        return 0

    browser = find_browser()
    proc = None
    try:
        if browser:
            proc = open_app_window(browser, url)
            proc.wait()
        else:
            webbrowser.open(url)
            # 没有 Chromium 浏览器时无法感知窗口关闭，保持服务运行
            while True:
                time.sleep(3600)
    except Exception as exc:
        message_box("启动失败：%s" % exc)
        return 1
    finally:
        try:
            server.shutdown()
        except Exception:
            pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
