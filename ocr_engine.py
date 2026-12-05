# -*- coding: utf-8 -*-
"""工具仓 OCR 引擎（RapidOCR + ONNX Runtime）

使用 PaddleOCR 的 PP-OCRv5 中文模型，全部模型文件随程序离线分发。
- fast：mobile 检测 + mobile 识别，速度快
- handwriting：server 检测 + server 识别，手写/复杂排版更准，速度较慢
"""

import os
import threading
import time

DET_MOBILE = "ch_PP-OCRv5_det_mobile.onnx"
DET_SERVER = "ch_PP-OCRv5_det_server.onnx"
REC_MOBILE = "ch_PP-OCRv5_rec_mobile.onnx"
REC_SERVER = "ch_PP-OCRv5_rec_server.onnx"
CLS_MODEL = "ch_ppocr_mobile_v2.0_cls_mobile.onnx"

MODES = ("fast", "handwriting")


class OcrEngine:
    def __init__(self, root):
        self.model_dir = os.path.join(root, "vendor", "ocr-models")
        self._lock = threading.Lock()
        self._engines = {}

    # ---------- 内部 ----------
    def _model(self, name):
        path = os.path.join(self.model_dir, name)
        if not os.path.isfile(path):
            raise RuntimeError("缺少离线模型文件：%s" % name)
        return path

    def missing_models(self):
        names = (DET_MOBILE, DET_SERVER, REC_MOBILE, REC_SERVER, CLS_MODEL)
        return [n for n in names if not os.path.isfile(os.path.join(self.model_dir, n))]

    def _build(self, mode):
        try:
            from rapidocr import RapidOCR
            from rapidocr.utils.typings import EngineType
        except Exception as exc:  # pragma: no cover - 环境缺失时提示
            raise RuntimeError("OCR 运行环境未就绪：%s" % exc)

        if mode == "handwriting":
            det, rec = DET_SERVER, REC_SERVER
        else:
            mode = "fast"
            det, rec = DET_MOBILE, REC_MOBILE

        params = {
            "Global.text_score": 0.45,
            "Global.log_level": "warning",
            "Det.model_path": self._model(det),
            "Det.engine_type": EngineType.ONNXRUNTIME,
            "Rec.model_path": self._model(rec),
            "Rec.engine_type": EngineType.ONNXRUNTIME,
            "Cls.model_path": self._model(CLS_MODEL),
        }
        return RapidOCR(params=params)

    def _engine(self, mode):
        engine = self._engines.get(mode)
        if engine is None:
            engine = self._build(mode)
            self._engines[mode] = engine
        return engine

    # ---------- 对外 ----------
    def recognize(self, image_bytes, mode="fast"):
        if mode not in MODES:
            mode = "fast"
        started = time.time()
        with self._lock:
            engine = self._engine(mode)
            result = engine(image_bytes)

        texts = [str(t) for t in (getattr(result, "txts", None) or [])]
        scores = [float(s) for s in (getattr(result, "scores", None) or [])]
        return {
            "mode": mode,
            "texts": texts,
            "scores": scores,
            "elapsed": round(time.time() - started, 2),
        }
