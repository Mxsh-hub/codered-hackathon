"""Single-threaded CPU ONNX Runtime inference for P50 Tweedie + P90 conformal demand forecasts."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple, Union

import numpy as np

try:
    import onnxruntime as ort
except ImportError:  # pragma: no cover - optional on runtimes without onnxruntime wheels
    ort = None  # type: ignore[assignment]

from engine.demand.features import (
    DEMAND_FEATURE_NAMES,
    FEATURE_INDEX,
    build_feature_matrix,
)

DEFAULT_DEMAND_P50_PATH = "data/models/demand_p50.onnx"
DEFAULT_DEMAND_P90_PATH = "data/models/demand_p90.onnx"
DEFAULT_DEMAND_CALIBRATOR_PATH = "data/models/demand_calibrator.json"
DEFAULT_DEMAND_METRICS_PATH = "data/models/demand_metrics.json"
DEFAULT_DEMAND_IMPORTANCES_PATH = "data/models/demand_feature_importances.json"
DEFAULT_HAWKES_PARAMS_PATH = "data/models/hawkes_params.json"


def _read_json_dict(path: Path) -> Dict[str, Any]:
    """Read a JSON object from disk, returning empty dict if absent or invalid."""
    if not path.is_file():
        return {}
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        return raw if isinstance(raw, dict) else {}
    except (OSError, ValueError, TypeError):
        return {}


class OnnxDemandModel:
    """Low-latency CPU ONNX Runtime predictor for 30-min P50/P90 spatio-temporal demand.

    Loads two single-threaded CPU ``InferenceSession`` graphs (Tweedie P50 intensity
    and Quantile P90 surge head) plus conformal calibration, evaluation metrics,
    feature importances, and per-store Hawkes MLE parameters. Falls back gracefully
    (``is_loaded = False``) when ``onnxruntime`` or model files are unavailable.
    """

    def __init__(
        self,
        p50_path: Union[str, Path] = DEFAULT_DEMAND_P50_PATH,
        p90_path: Union[str, Path] = DEFAULT_DEMAND_P90_PATH,
        calibrator_path: Union[str, Path] = DEFAULT_DEMAND_CALIBRATOR_PATH,
        metrics_path: Union[str, Path] = DEFAULT_DEMAND_METRICS_PATH,
        importances_path: Union[str, Path] = DEFAULT_DEMAND_IMPORTANCES_PATH,
        hawkes_path: Union[str, Path] = DEFAULT_HAWKES_PARAMS_PATH,
    ) -> None:
        self.p50_path = Path(p50_path)
        self.p90_path = Path(p90_path)
        self.calibrator_path = Path(calibrator_path)
        self.metrics_path = Path(metrics_path)
        self.importances_path = Path(importances_path)
        self.hawkes_path = Path(hawkes_path)

        self.is_loaded: bool = False
        self.calibrator_loaded: bool = False
        self.input_name_p50: str = "float_input"
        self.output_name_p50: str = "variable"
        self.input_name_p90: str = "float_input"
        self.output_name_p90: str = "variable"
        self.p90_conformal_offset: float = 0.0
        self.calibrator_metadata: Dict[str, Any] = {}
        self._metrics: Dict[str, Any] = {}
        self._importances: List[Dict[str, Any]] = []
        self._hawkes_params: Dict[str, Any] = {}
        self._session_p50: Optional[Any] = None
        self._session_p90: Optional[Any] = None

        self._load_metadata()
        self._load_sessions()

    def _load_metadata(self) -> None:
        """Load calibrator, metrics, feature importances, and Hawkes MLE JSON metadata."""
        cal = _read_json_dict(self.calibrator_path)
        if cal:
            self.calibrator_metadata = cal
            self.calibrator_loaded = True
            if cal.get("onnx_input_name"):
                self.input_name_p50 = str(cal["onnx_input_name"])
                self.input_name_p90 = str(cal["onnx_input_name"])
            if cal.get("onnx_output_name_p50"):
                self.output_name_p50 = str(cal["onnx_output_name_p50"])
            if cal.get("onnx_output_name_p90"):
                self.output_name_p90 = str(cal["onnx_output_name_p90"])
            if cal.get("p90_conformal_offset") is not None:
                self.p90_conformal_offset = float(cal["p90_conformal_offset"])

        self._metrics = _read_json_dict(self.metrics_path)
        self._hawkes_params = _read_json_dict(self.hawkes_path)

        if self.importances_path.is_file():
            try:
                raw_imp = json.loads(self.importances_path.read_text(encoding="utf-8"))
                if isinstance(raw_imp, list):
                    self._importances = [
                        item for item in raw_imp if isinstance(item, dict)
                    ]
                elif isinstance(raw_imp, dict) and isinstance(raw_imp.get("features"), list):
                    self._importances = [
                        item for item in raw_imp["features"] if isinstance(item, dict)
                    ]
            except (OSError, ValueError, TypeError):
                self._importances = []

    def _build_session(self, path: Path) -> Optional[Any]:
        """Create a single-threaded sequential CPU ORT InferenceSession."""
        if ort is None or not path.is_file():
            return None
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = 1
        opts.inter_op_num_threads = 1
        opts.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        return ort.InferenceSession(
            str(path),
            sess_options=opts,
            providers=["CPUExecutionProvider"],
        )

    def _load_sessions(self) -> None:
        """Load both P50 and P90 ONNX sessions if available."""
        if ort is None or not self.p50_path.is_file() or not self.p90_path.is_file():
            self.is_loaded = False
            return
        try:
            sess_p50 = self._build_session(self.p50_path)
            sess_p90 = self._build_session(self.p90_path)
            if sess_p50 is None or sess_p90 is None:
                self.is_loaded = False
                return
            in50 = sess_p50.get_inputs()
            out50 = sess_p50.get_outputs()
            if in50:
                self.input_name_p50 = in50[0].name
            if out50:
                self.output_name_p50 = out50[0].name

            in90 = sess_p90.get_inputs()
            out90 = sess_p90.get_outputs()
            if in90:
                self.input_name_p90 = in90[0].name
            if out90:
                self.output_name_p90 = out90[0].name

            self._session_p50 = sess_p50
            self._session_p90 = sess_p90
            self.is_loaded = True
        except Exception:
            self._session_p50 = None
            self._session_p90 = None
            self.is_loaded = False

    @staticmethod
    def _prepare_batch(X: np.ndarray) -> np.ndarray:
        """Coerce input feature array to contiguous float32 shape (N, len(DEMAND_FEATURE_NAMES))."""
        arr = np.asarray(X, dtype=np.float32)
        width = len(DEMAND_FEATURE_NAMES)
        if arr.ndim == 1:
            if arr.shape[0] != width:
                raise ValueError(f"Expected {width} demand features, got {arr.shape[0]}")
            arr = arr.reshape(1, width)
        elif arr.ndim == 2:
            if arr.shape[1] != width:
                raise ValueError(f"Expected feature width {width}, got {arr.shape[1]}")
        else:
            raise ValueError(f"Expected 1D or 2D feature array, got shape {arr.shape}")
        return np.ascontiguousarray(arr, dtype=np.float32)

    @staticmethod
    def _fallback_predict(batch: np.ndarray) -> Tuple[np.ndarray, np.ndarray]:
        """Analytical EWMA fallback when ONNX artifacts are missing."""
        idx15 = FEATURE_INDEX["orders_last_15m"]
        idx30 = FEATURE_INDEX["orders_last_30m"]
        idx60 = FEATURE_INDEX["orders_last_60m"]
        p50 = np.maximum(
            0.0,
            0.55 * (2.0 * batch[:, idx15])
            + 0.30 * batch[:, idx30]
            + 0.15 * (0.5 * batch[:, idx60]),
        ).astype(np.float32)
        p90 = np.maximum(p50, p50 * 1.35 + 1.0).astype(np.float32)
        return p50, p90

    def predict_batch(self, X: np.ndarray) -> Tuple[np.ndarray, np.ndarray]:
        """Predict calibrated (p50, p90) 30-min order demand arrays for an (N, F) matrix."""
        batch = self._prepare_batch(X)
        if batch.shape[0] == 0:
            empty = np.empty(0, dtype=np.float32)
            return empty, empty

        if not self.is_loaded or self._session_p50 is None or self._session_p90 is None:
            return self._fallback_predict(batch)

        raw_p50 = self._session_p50.run(
            [self.output_name_p50], {self.input_name_p50: batch}
        )[0]
        raw_p90 = self._session_p90.run(
            [self.output_name_p90], {self.input_name_p90: batch}
        )[0]

        p50 = np.maximum(0.0, np.asarray(raw_p50, dtype=np.float32).reshape(-1))
        p90 = np.maximum(
            p50,
            np.asarray(raw_p90, dtype=np.float32).reshape(-1)
            + np.float32(self.p90_conformal_offset),
        )
        return p50, p90

    def predict_records(
        self, records: Sequence[Mapping[str, Any]]
    ) -> List[Dict[str, float]]:
        """Predict calibrated P50/P90 demand forecasts for a sequence of raw feature dicts."""
        if not records:
            return []
        X = build_feature_matrix(list(records))
        p50_arr, p90_arr = self.predict_batch(X)
        results: List[Dict[str, float]] = []
        for p50, p90 in zip(p50_arr.tolist(), p90_arr.tolist()):
            p50_r = round(float(p50), 3)
            p90_r = round(float(p90), 3)
            spread_r = round(max(0.0, p90_r - p50_r), 3)
            results.append(
                {
                    "p50": p50_r,
                    "p90": p90_r,
                    "spread": spread_r,
                    "conformal_offset": round(float(self.p90_conformal_offset), 4),
                }
            )
        return results

    def get_metrics_summary(self) -> Dict[str, Any]:
        """Return loaded evaluation metrics metadata comparing LightGBM vs 3 baselines."""
        return dict(self._metrics)

    def get_top_features(self, limit: int = 5) -> List[Dict[str, Any]]:
        """Return top-k feature importances sorted descending by gain percentage."""
        k = max(0, int(limit))
        return [dict(item) for item in self._importances[:k]]

    def get_hawkes_params(self) -> Dict[str, Any]:
        """Return fitted per-store Hawkes MLE parameters and summary statistics."""
        return dict(self._hawkes_params)
