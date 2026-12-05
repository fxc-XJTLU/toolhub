# -*- coding: utf-8 -*-
"""工具仓 OCR 引擎（RapidOCR + ONNX Runtime）

全部模型文件随程序离线分发。
- fast：PP-OCRv5 mobile 检测 + mobile 识别，速度快，适合印刷体
- handwriting：PP-OCRv5 mobile 检测 + 读光手写专用识别模型（ConvNextViT + CTC），
  针对连笔、非规范手写优化，速度也明显快于原 server 识别模型
"""

import os
import threading
import time

DET_MOBILE = "ch_PP-OCRv5_det_mobile.onnx"
REC_MOBILE = "ch_PP-OCRv5_rec_mobile.onnx"
CLS_MODEL = "ch_ppocr_mobile_v2.0_cls_mobile.onnx"

# 读光手写识别模型：输入固定为 3 段 32x300（对应整行 32x804），输出 CTC logits
HW_REC = os.path.join("handwriting", "model.onnx")
HW_VOCAB = os.path.join("handwriting", "vocab.txt")
HW_HEIGHT = 32
HW_WIDTH = 804
HW_CHUNK = 300
HW_STEP = HW_CHUNK - 48

MODES = ("fast", "handwriting")


class OcrEngine:
    def __init__(self, root):
        self.model_dir = os.path.join(root, "vendor", "ocr-models")
        self._lock = threading.Lock()
        self._engines = {}
        self._detector_engine = None
        self._hw_session = None
        self._hw_index = None

    # ---------- 内部 ----------
    def _model(self, name):
        path = os.path.join(self.model_dir, name)
        if not os.path.isfile(path):
            raise RuntimeError("缺少离线模型文件：%s" % name)
        return path

    def missing_models(self):
        names = (DET_MOBILE, REC_MOBILE, CLS_MODEL, HW_REC, HW_VOCAB)
        return [n for n in names if not os.path.isfile(os.path.join(self.model_dir, n))]

    def _build(self):
        try:
            from rapidocr import RapidOCR
            from rapidocr.utils.typings import EngineType
        except Exception as exc:  # pragma: no cover - 环境缺失时提示
            raise RuntimeError("OCR 运行环境未就绪：%s" % exc)

        params = {
            "Global.text_score": 0.45,
            "Global.log_level": "warning",
            "Det.model_path": self._model(DET_MOBILE),
            "Det.engine_type": EngineType.ONNXRUNTIME,
            "Rec.model_path": self._model(REC_MOBILE),
            "Rec.engine_type": EngineType.ONNXRUNTIME,
            "Cls.model_path": self._model(CLS_MODEL),
        }
        return RapidOCR(params=params)

    def _engine(self, mode):
        engine = self._engines.get(mode)
        if engine is None:
            engine = self._build()
            self._engines[mode] = engine
        return engine

    def _detector(self):
        """独立实例做纯检测，避免 use_rec=False 影响快速识别引擎状态。"""
        if self._detector_engine is None:
            try:
                from rapidocr import RapidOCR
                from rapidocr.utils.typings import EngineType
            except Exception as exc:  # pragma: no cover
                raise RuntimeError("OCR 运行环境未就绪：%s" % exc)
            params = {
                "Global.log_level": "warning",
                "Det.model_path": self._model(DET_MOBILE),
                "Det.engine_type": EngineType.ONNXRUNTIME,
                "Rec.model_path": self._model(REC_MOBILE),
                "Rec.engine_type": EngineType.ONNXRUNTIME,
                "Cls.model_path": self._model(CLS_MODEL),
            }
            self._detector_engine = RapidOCR(params=params)
        return self._detector_engine

    def _handwriting_session(self):
        if self._hw_session is None:
            try:
                import onnxruntime as ort
            except Exception as exc:  # pragma: no cover
                raise RuntimeError("手写模型运行环境未就绪：%s" % exc)
            path = self._model(HW_REC)
            self._hw_session = ort.InferenceSession(path, providers=["CPUExecutionProvider"])
        return self._hw_session

    def _handwriting_vocab(self):
        """读取字符表；ConvNextViT 的字符从索引 2 开始。"""
        if self._hw_index is None:
            path = self._model(HW_VOCAB)
            index = {}
            with open(path, "r", encoding="utf-8") as fh:
                for i, line in enumerate(fh):
                    char = line.rstrip("\n")
                    if char:
                        index[i + 2] = char
            self._hw_index = index
        return self._hw_index

    @staticmethod
    def _order_points(points):
        import numpy as np

        pts = np.array(points, dtype="float32")
        rect = np.zeros((4, 2), dtype="float32")
        total = pts.sum(axis=1)
        rect[0] = pts[np.argmin(total)]
        rect[2] = pts[np.argmax(total)]
        diff = np.diff(pts, axis=1).ravel()
        rect[1] = pts[np.argmin(diff)]
        rect[3] = pts[np.argmax(diff)]
        return rect

    def _crop(self, image, box):
        """按四点框做透视裁切，返回 BGR 行图。"""
        import cv2
        import numpy as np

        rect = self._order_points(box)
        top_left, top_right, bottom_right, bottom_left = rect
        width = int(max(np.linalg.norm(bottom_right - bottom_left),
                        np.linalg.norm(top_right - top_left)))
        height = int(max(np.linalg.norm(top_right - bottom_right),
                         np.linalg.norm(top_left - bottom_left)))
        if width < 6 or height < 6:
            return None
        dst = np.array([[0, 0], [width - 1, 0], [width - 1, height - 1], [0, height - 1]],
                       dtype="float32")
        matrix = cv2.getPerspectiveTransform(rect, dst)
        return cv2.warpPerspective(image, matrix, (width, height),
                                   borderMode=cv2.BORDER_REPLICATE)

    @staticmethod
    def _prepare(crop):
        """缩放到 32 高、804 宽（黑底填充），切成 3 段 300 宽堆叠。"""
        import cv2
        import numpy as np

        rgb = cv2.cvtColor(crop, cv2.COLOR_BGR2RGB)
        height, width = rgb.shape[:2]
        ratio = width / float(height)
        if ratio > HW_WIDTH / float(HW_HEIGHT):
            target_w, target_h = HW_WIDTH, HW_HEIGHT
        else:
            target_w, target_h = max(1, int(HW_HEIGHT * ratio)), HW_HEIGHT
        resized = cv2.resize(rgb, (target_w, target_h))
        canvas = np.zeros((HW_HEIGHT, HW_WIDTH, 3), dtype="uint8")
        canvas[:target_h, :target_w, :] = resized
        data = canvas.astype("float32") / 255.0
        chunks = [data[:, HW_STEP * i:HW_STEP * i + HW_CHUNK, :] for i in range(3)]
        return np.stack(chunks, 0).transpose(0, 3, 1, 2)

    def _decode(self, logits):
        """CTC 贪心解码，返回 (文本, 平均置信度)。"""
        import numpy as np

        probs = logits.astype("float32")
        probs = probs - probs.max(axis=-1, keepdims=True)
        probs = np.exp(probs)
        probs = probs / probs.sum(axis=-1, keepdims=True)
        best = probs.argmax(axis=-1)
        confs = probs.max(axis=-1)
        vocab = self._handwriting_vocab()
        chars = []
        scores = []
        last = 0
        for index, conf in zip(best.tolist(), confs.tolist()):
            if index != last and index != 0:
                char = vocab.get(int(index))
                if char:
                    chars.append(char)
                    scores.append(float(conf))
            last = index
        return "".join(chars), (sum(scores) / len(scores) if scores else 0.0)

    def _recognize_handwriting(self, blob):
        import cv2
        import numpy as np

        data = np.frombuffer(blob, dtype="uint8")
        image = cv2.imdecode(data, cv2.IMREAD_COLOR)
        if image is None:
            raise RuntimeError("无法解析图片数据")

        # 窄幅图片通常是单行文本，直接整行识别，避免检测在低分辨率下切碎文字
        if image.shape[0] < 200:
            crops = [image]
        else:
            detected = self._detector()(image, use_det=True, use_cls=False, use_rec=False)
            boxes = [] if detected.boxes is None else list(detected.boxes)
            if not boxes:
                return [], []

            heights = sorted(max(p[1] for p in box) - min(p[1] for p in box) for box in boxes)
            median_h = heights[len(heights) // 2] if heights else 16
            row_gap = max(8.0, median_h * 0.6)

            ordered = []
            for box in boxes:
                top = min(p[1] for p in box)
                left = min(p[0] for p in box)
                bottom = max(p[1] for p in box)
                ordered.append(((top + bottom) / 2.0, left, box))
            ordered.sort(key=lambda item: (int(item[0] // row_gap), item[1]))
            crops = [self._crop(image, box) for _, _, box in ordered]

        session = self._handwriting_session()
        input_name = session.get_inputs()[0].name
        texts = []
        scores = []
        for crop in crops:
            if crop is None:
                continue
            batch = self._prepare(crop)
            logits = session.run(None, {input_name: batch})[0][0]
            text, score = self._decode(logits)
            if text:
                texts.append(text)
                scores.append(round(score, 4))
        return texts, scores

    # ---------- 对外 ----------
    def recognize(self, image_bytes, mode="fast"):
        if mode not in MODES:
            mode = "fast"
        started = time.time()
        with self._lock:
            if mode == "handwriting":
                texts, scores = self._recognize_handwriting(image_bytes)
            else:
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
