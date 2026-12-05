# -*- coding: utf-8 -*-
"""工具仓 TOOLHUB 桌面启动器

在 127.0.0.1 上启动一个本地静态服务，然后用 Edge 的应用窗口模式打开。
所有资源均来自本地，不需要联网。OCR 的 Worker / WASM / 语言模型也由此服务加载。
"""

import ctypes
import functools
import http.server
import os
import shutil
import socket
import socketserver
import subprocess
import sys
import tempfile
import threading
import time
import webbrowser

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


def open_app_window(browser, url):
    profile = os.path.join(data_dir(), "BrowserProfile")
    os.makedirs(profile, exist_ok=True)
    write_text(os.path.join(profile, "First Run"), "")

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
    port = server.server_address[1]
    url = "http://127.0.0.1:%d/index.html" % port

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
