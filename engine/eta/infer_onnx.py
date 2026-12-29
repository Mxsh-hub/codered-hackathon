"""Single-threaded CPU ONNX Runtime inference and conformal interval calibration for ETA residuals."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Dict, Mapping, Optional, Sequence, Tuple, Union

import numpy as np

try:
    import onnxruntime as ort
except ImportError:  # pragma: no cover - optional on runtimes without onnxruntime wheels
    ort = None  # type: ignore[assignment]

from engine.shared.config import settings
from engine.shared.contracts import OperationalRegime

ETA_FEATURE_NAMES: Tuple[str, ...] = (
    "road_dist_km",
    "transit_speed_kmh",
    "item_count",
    "basket_weight_kg",
    "is_gated_society",
    "active_pickers",
    "pick_backlog",
    "packed_wait_count",
    "near_riders",
    "picker_utilization",
    "is_raining",
    "fleet_drop_active",
    "h3_speed_mult",
    "gridlock_extra_min",
    "analytical_base_min",
    "hour_of_day",
)

DEFAULT_CALIBRATOR_PATH = "data/models/conformal_calibrator.json"


class OnnxETAModel:
    """
    Low-latency ONNX Runtime LightGBM residual predictor with MAPIE split-conformal calibration.

    Loads a single-threaded CPU ``InferenceSession`` and conformal calibrator metadata
    when available, and falls back gracefully (``is_loaded = False``) when artifacts are absent.
    """

    def __init__(
        self,
        model_path: Union[str, Path] = settings.ONNX_ETA_MODEL_PATH,
        calibrator_path: Union[str, Path] = DEFAULT_CALIBRATOR_PATH,
    ) -> None:
        """Initialize ONNX session and split-conformal calibration metadata if present on disk."""
        self.model_path = Path(model_path)
        self.calibrator_path = Path(calibrator_path)
        self.is_loaded: bool = False
        self.calibrator_loaded: bool = False
        self.input_name: str = "float_input"
        self.output_name: str = "variable"
        self.global_halfwidth_min: float = 1.65
        self.regime_halfwidths_min: Dict[str, float] = {}
        self.calibrator_metadata: Dict[str, Any] = {}
        self._session: Optional[Any] = None

        self._load_calibrator()
        self._load_session()

    def _load_calibrator(self) -> None:
        """Load split-conformal half-width metadata from JSON when present."""
        if not self.calibrator_path.is_file():
            return
        try:
            raw = json.loads(self.calibrator_path.read_text(encoding="utf-8"))
        except (OSError, ValueError, TypeError):
            return
        if not isinstance(raw, dict):
            return

        self.calibrator_metadata = raw
        self.calibrator_loaded = True
        if raw.get("onnx_input_name"):
            self.input_name = str(raw["onnx_input_name"])
        if raw.get("onnx_output_name"):
            self.output_name = str(raw["onnx_output_name"])
        if raw.get("global_halfwidth_min") is not None:
            self.global_halfwidth_min = max(0.3, float(raw["global_halfwidth_min"]))

        regime_map = raw.get("regime_halfwidths_min")
        if isinstance(regime_map, dict):
            self.regime_halfwidths_min = {
                str(k): max(0.3, float(v)) for k, v in regime_map.items()
            }

    def _load_session(self) -> None:
        """Load single-threaded CPU ONNX Runtime session for sub-millisecond inference."""
        if ort is None or not self.model_path.is_file():
            self.is_loaded = False
            return
        try:
            opts = ort.SessionOptions()
            opts.intra_op_num_threads = 1
            opts.inter_op_num_threads = 1
            opts.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
            opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL

            session = ort.InferenceSession(
                str(self.model_path),
                sess_options=opts,
                providers=["CPUExecutionProvider"],
            )
            inputs = session.get_inputs()
            outputs = session.get_outputs()
            if inputs:
                self.input_name = inputs[0].name
            if outputs:
                self.output_name = outputs[0].name
            self._session = session
            self.is_loaded = True
        except Exception:
            self._session = None
            self.is_loaded = False

    @staticmethod
    def _prepare_batch(
        features: Union[np.ndarray, Sequence[float], Sequence[Sequence[float]]],
    ) -> np.ndarray:
        """Coerce input vector/matrix to contiguous float32 shape (N, 16)."""
        arr = np.asarray(features, dtype=np.float32)
        expected_dim = len(ETA_FEATURE_NAMES)
        if arr.ndim == 1:
            if arr.shape[0] != expected_dim:
                raise ValueError(
                    f"Expected {expected_dim} ETA features, got {arr.shape[0]}"
                )
            arr = arr.reshape(1, expected_dim)
        elif arr.ndim == 2:
            if arr.shape[1] != expected_dim:
                raise ValueError(
                    f"Expected feature width {expected_dim}, got {arr.shape[1]}"
                )
        else:
            raise ValueError(
                f"Expected 1D or 2D feature array, got shape {arr.shape}"
            )
        return np.ascontiguousarray(arr, dtype=np.float32)

    def predict_residuals(
        self,
        features: Union[np.ndarray, Sequence[Sequence[float]]],
    ) -> np.ndarray:
        """Predict batch of ETA residuals (minutes) for an (N, 16) float32 feature matrix."""
        batch = self._prepare_batch(features)
        if batch.shape[0] == 0:
            return np.empty(0, dtype=np.float32)
        if not self.is_loaded or self._session is None:
            return np.zeros(batch.shape[0], dtype=np.float32)

        outputs = self._session.run([self.output_name], {self.input_name: batch})
        return np.asarray(outputs[0], dtype=np.float32).reshape(-1)

    def predict_residual(
        self,
        features: Union[np.ndarray, Sequence[float]],
    ) -> float:
        """Predict a single ETA residual (minutes) from a 16-element feature vector."""
        preds = self.predict_residuals(features)
        return float(preds[0]) if preds.size > 0 else 0.0

    def predict_from_mapping(self, feature_map: Mapping[str, float]) -> float:
        """Build ordered 16-feature vector from a dictionary and predict residual (minutes)."""
        vec = np.array(
            [float(feature_map[name]) for name in ETA_FEATURE_NAMES],
            dtype=np.float32,
        )
        return self.predict_residual(vec)

    def conformal_halfwidth(
        self,
        regime: OperationalRegime,
        is_raining: bool,
        residual_abs: float,
        gridlock_extra: float,
    ) -> float:
        """Return calibrated split-conformal 80% prediction interval half-width (minutes)."""
        regime_key = regime.value if isinstance(regime, OperationalRegime) else str(regime)
        res_mag = abs(float(residual_abs))
        gridlock = max(0.0, float(gridlock_extra))

        if self.calibrator_loaded and (
            self.regime_halfwidths_min or "global_halfwidth_min" in self.calibrator_metadata
        ):
            base = self.regime_halfwidths_min.get(regime_key, self.global_halfwidth_min)
            if is_raining and regime_key not in (
                OperationalRegime.RAIN_SURGE.value,
                OperationalRegime.RAIN_AND_STOCKOUT.value,
                OperationalRegime.CRISIS_OVERLOAD.value,
            ):
                rain_base = self.regime_halfwidths_min.get(
                    OperationalRegime.RAIN_SURGE.value, base + 0.5
                )
                base = max(base, rain_base)
            tail = min(1.5, res_mag * 0.15 + gridlock * 0.20)
            return round(max(0.5, base + tail), 3)

        # Analytical fallback conformal scaling when calibrator JSON is absent
        hw = self.global_halfwidth_min
        if is_raining:
            hw += 0.9
        if regime == OperationalRegime.CRISIS_OVERLOAD:
            hw += 1.25
        elif regime in (
            OperationalRegime.RAIN_AND_STOCKOUT,
            OperationalRegime.PEAK_SURGE,
        ):
            hw += 0.55
        hw += min(2.0, res_mag * 0.35 + gridlock * 0.25)
        return round(max(0.5, hw), 3)
