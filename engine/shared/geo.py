"""Geospatial projection, H3 Res-8 grid, SE Bengaluru road graph, and OSRM routing."""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Sequence, Tuple

import h3
import httpx

from engine.shared.config import (
    DEFAULT_H3_RESOLUTION,
    ROAD_DETOUR_FACTOR,
    settings,
)
from engine.shared.ports import RoutingProvider

# ---------------------------------------------------------------------------
# Canonical SE Bengaluru Tangent-Plane Projection
# +x_km = East (+lon), +z_km = South (-lat) matching src/sim/scenarios.ts
# ---------------------------------------------------------------------------
CLUSTER_CENTER_LAT: float = 12.9279
CLUSTER_CENTER_LON: float = 77.6271
KM_PER_DEG_LAT: float = 111.32
KM_PER_DEG_LON: float = 111.32 * math.cos(math.radians(CLUSTER_CENTER_LAT))
EARTH_RADIUS_KM: float = 6371.0

ARTERIAL_X_ROADS: Tuple[float, ...] = (-2.2, -1.2, -0.3, 0.65, 1.55, 2.35)
ARTERIAL_Z_ROADS: Tuple[float, ...] = (-2.05, -1.15, -0.35, 0.45, 1.25, 2.05)


def local_km_to_latlon(x_km: float, z_km: float) -> Tuple[float, float]:
    """Convert local SE Bengaluru (x_km East, z_km South) to WGS84 (lat, lon)."""
    lat = CLUSTER_CENTER_LAT - (z_km / KM_PER_DEG_LAT)
    lon = CLUSTER_CENTER_LON + (x_km / KM_PER_DEG_LON)
    return (lat, lon)


def latlon_to_local_km(lat: float, lon: float) -> Tuple[float, float]:
    """Convert WGS84 (lat, lon) to local SE Bengaluru (x_km East, z_km South)."""
    x_km = (lon - CLUSTER_CENTER_LON) * KM_PER_DEG_LON
    z_km = (CLUSTER_CENTER_LAT - lat) * KM_PER_DEG_LAT
    return (x_km, z_km)


# ---------------------------------------------------------------------------
# H3 Resolution-8 Cell Helpers (h3 v4 with v3 compatibility fallback)
# ---------------------------------------------------------------------------
def latlng_to_cell(
    lat: float, lon: float, resolution: int = DEFAULT_H3_RESOLUTION
) -> str:
    """Map WGS84 (lat, lon) to an H3 cell index at the given resolution."""
    if hasattr(h3, "latlng_to_cell"):
        return str(h3.latlng_to_cell(lat, lon, resolution))
    return str(h3.geo_to_h3(lat, lon, resolution))  # pragma: no cover


def cell_to_latlng(cell: str) -> Tuple[float, float]:
    """Return the WGS84 (lat, lon) center of an H3 cell."""
    if hasattr(h3, "cell_to_latlng"):
        lat, lon = h3.cell_to_latlng(cell)
        return (float(lat), float(lon))
    lat, lon = h3.h3_to_geo(cell)  # pragma: no cover
    return (float(lat), float(lon))


def local_km_to_h3(
    x_km: float, z_km: float, resolution: int = DEFAULT_H3_RESOLUTION
) -> str:
    """Map local (x_km, z_km) directly to an H3 cell index."""
    lat, lon = local_km_to_latlon(x_km, z_km)
    return latlng_to_cell(lat, lon, resolution=resolution)


def cell_to_local_km(cell: str) -> Tuple[float, float]:
    """Return local (x_km, z_km) coordinates of an H3 cell center."""
    lat, lon = cell_to_latlng(cell)
    return latlon_to_local_km(lat, lon)


def cell_neighbors(cell: str, k: int = 1) -> List[str]:
    """Return H3 cells within k-ring distance of the given cell."""
    if hasattr(h3, "grid_disk"):
        return sorted(str(c) for c in h3.grid_disk(cell, k))
    return sorted(str(c) for c in h3.k_ring(cell, k))  # pragma: no cover


def cluster_h3_grid(
    min_km: float = -3.0,
    max_km: float = 3.0,
    step_km: float = 0.4,
    resolution: int = DEFAULT_H3_RESOLUTION,
) -> List[str]:
    """Generate a deterministic sorted list of H3 cells covering the SE Bengaluru zone."""
    cells: set[str] = set()
    steps = int(round((max_km - min_km) / step_km)) + 1
    for ix in range(steps):
        x = min_km + ix * step_km
        for iz in range(steps):
            z = min_km + iz * step_km
            cells.add(local_km_to_h3(x, z, resolution=resolution))
    return sorted(cells)


# ---------------------------------------------------------------------------
# Canonical 5 Dark Stores (exact parity with src/sim/scenarios.ts)
# ---------------------------------------------------------------------------
@dataclass(frozen=True)
class DarkStoreGeo:
    """Static geospatial and capacity metadata for a SE Bengaluru dark store."""

    store_id: int
    code: str
    name: str
    zone: str
    x_km: float
    z_km: float
    lat: float
    lon: float
    h3_cell: str
    pickers_normal: int
    pickers_peak: int
    demand_weight: float
    gated_society_share: float


def _make_store(
    store_id: int,
    code: str,
    name: str,
    zone: str,
    x_km: float,
    z_km: float,
    pickers_normal: int,
    pickers_peak: int,
    demand_weight: float,
    gated_society_share: float,
) -> DarkStoreGeo:
    lat, lon = local_km_to_latlon(x_km, z_km)
    cell = latlng_to_cell(lat, lon, resolution=DEFAULT_H3_RESOLUTION)
    return DarkStoreGeo(
        store_id=store_id,
        code=code,
        name=name,
        zone=zone,
        x_km=x_km,
        z_km=z_km,
        lat=lat,
        lon=lon,
        h3_cell=cell,
        pickers_normal=pickers_normal,
        pickers_peak=pickers_peak,
        demand_weight=demand_weight,
        gated_society_share=gated_society_share,
    )


BENGALURU_DARK_STORES: Tuple[DarkStoreGeo, ...] = (
    _make_store(
        0, "DS-1", "Koramangala 4th Block", "Koramangala",
        -0.65, -0.35, 7, 11, 0.28, 0.42,
    ),
    _make_store(
        1, "DS-2", "HSR Layout Sector 2", "HSR Layout",
        0.75, 0.95, 6, 10, 0.22, 0.55,
    ),
    _make_store(
        2, "DS-3", "Indiranagar 100ft Rd", "Indiranagar",
        0.85, -1.65, 6, 9, 0.18, 0.35,
    ),
    _make_store(
        3, "DS-4", "BTM Layout 2nd Stage", "BTM Layout",
        -1.65, 1.15, 5, 8, 0.16, 0.38,
    ),
    _make_store(
        4, "DS-5", "Bellandur Sarjapur Rd", "Bellandur",
        2.05, 0.35, 6, 9, 0.16, 0.72,
    ),
)

_STORE_BY_ID: Dict[int, DarkStoreGeo] = {
    s.store_id: s for s in BENGALURU_DARK_STORES
}


def get_dark_store_by_id(store_id: int) -> DarkStoreGeo:
    """Return canonical DarkStoreGeo metadata by store_id (0..4)."""
    if store_id not in _STORE_BY_ID:
        raise KeyError(f"Unknown Bengaluru dark store_id={store_id}")
    return _STORE_BY_ID[store_id]


# ---------------------------------------------------------------------------
# Road Distance, Arterial Polylines & Bearing Helpers (src/sim/cityGraph.ts)
# ---------------------------------------------------------------------------
def euclidean_km(ax: float, az: float, bx: float, bz: float) -> float:
    """Compute Euclidean distance in km between two local (x_km, z_km) points."""
    return math.hypot(ax - bx, az - bz)


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Compute WGS84 great-circle distance in kilometers."""
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    d_phi = math.radians(lat2 - lat1)
    d_lam = math.radians(lon2 - lon1)
    a = (
        math.sin(d_phi / 2.0) ** 2
        + math.cos(phi1) * math.cos(phi2) * (math.sin(d_lam / 2.0) ** 2)
    )
    return 2.0 * EARTH_RADIUS_KM * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))


def road_distance_km(
    ax: float,
    az: float,
    bx: float,
    bz: float,
    detour_factor: float = ROAD_DETOUR_FACTOR,
) -> float:
    """Road distance in km blending 1.32x Euclidean circuity and Manhattan grid."""
    euclid = euclidean_km(ax, az, bx, bz)
    manhattan = abs(ax - bx) + abs(az - bz)
    return max(0.08, 0.55 * euclid * detour_factor + 0.45 * manhattan)


def haversine_road_distance_km(
    lat1: float,
    lon1: float,
    lat2: float,
    lon2: float,
    detour_factor: float = ROAD_DETOUR_FACTOR,
) -> float:
    """Circuity-adjusted Haversine road distance in km (used for OSRM fallback)."""
    return max(0.08, haversine_km(lat1, lon1, lat2, lon2) * detour_factor)


def _nearest_arterial(val: float, coords: Tuple[float, ...]) -> float:
    """Return the arterial coordinate closest to val."""
    return min(coords, key=lambda c: abs(val - c))


def build_road_polyline(
    ax: float, az: float, bx: float, bz: float
) -> List[Tuple[float, float]]:
    """Build a road-following polyline on the SE Bengaluru arterial grid."""
    if euclidean_km(ax, az, bx, bz) < 0.25:
        return [(ax, az), (bx, bz)]

    pts: List[Tuple[float, float]] = [(ax, az)]
    ax1 = _nearest_arterial(ax, ARTERIAL_X_ROADS)
    az2 = _nearest_arterial(bz, ARTERIAL_Z_ROADS)

    waypoints = [(ax1, az), (ax1, az2), (bx, az2)]
    for wx, wz in waypoints:
        if euclidean_km(pts[-1][0], pts[-1][1], wx, wz) > 0.06:
            pts.append((wx, wz))
    if euclidean_km(pts[-1][0], pts[-1][1], bx, bz) > 0.04:
        pts.append((bx, bz))
    return pts


def build_multi_stop_route(
    stops: Sequence[Tuple[float, float]],
) -> List[Tuple[float, float]]:
    """Build a concatenated arterial polyline through multiple (x_km, z_km) stops."""
    if not stops:
        return []
    if len(stops) == 1:
        return [stops[0]]
    combined: List[Tuple[float, float]] = [stops[0]]
    for i in range(len(stops) - 1):
        seg = build_road_polyline(
            stops[i][0], stops[i][1], stops[i + 1][0], stops[i + 1][1]
        )
        combined.extend(seg[1:])
    return combined


def bearing_rad(ax: float, az: float, bx: float, bz: float) -> float:
    """Bearing angle in radians from (ax, az) to (bx, bz)."""
    return math.atan2(bz - az, bx - ax)


def angle_diff_deg(a_rad: float, b_rad: float) -> float:
    """Smallest angular difference in degrees in [0, 180]."""
    diff = abs(a_rad - b_rad) % (2.0 * math.pi)
    if diff > math.pi:
        diff = 2.0 * math.pi - diff
    return math.degrees(diff)


# ---------------------------------------------------------------------------
# OSRM Routing Provider with Automatic 1.32x Circuity Fallback
# ---------------------------------------------------------------------------
class OsrmRoutingProvider(RoutingProvider):
    """OSRM HTTP Table API client with automatic 1.32x Haversine fallback."""

    def __init__(
        self,
        base_url: Optional[str] = None,
        timeout_sec: float = 0.5,
        detour_factor: float = ROAD_DETOUR_FACTOR,
    ) -> None:
        self.base_url = (
            settings.OSRM_BASE_URL if base_url is None else base_url
        ).rstrip("/")
        self.timeout_sec = timeout_sec
        self.detour_factor = detour_factor
        self.last_used_fallback: bool = False

    def _build_table_request(
        self,
        origins: Sequence[Tuple[float, float]],
        destinations: Sequence[Tuple[float, float]],
    ) -> Tuple[str, Dict[str, str]]:
        """Build OSRM /table/v1/driving URL and query params."""
        coords = list(origins) + list(destinations)
        coord_str = ";".join(f"{lon:.6f},{lat:.6f}" for lat, lon in coords)
        sources = ";".join(str(i) for i in range(len(origins)))
        dests = ";".join(
            str(len(origins) + j) for j in range(len(destinations))
        )
        url = f"{self.base_url}/table/v1/driving/{coord_str}"
        params = {
            "sources": sources,
            "destinations": dests,
            "annotations": "distance,duration",
        }
        return url, params

    def _fallback_matrix(
        self,
        origins: Sequence[Tuple[float, float]],
        destinations: Sequence[Tuple[float, float]],
        speed_kmh: float,
    ) -> Tuple[List[List[float]], List[List[float]]]:
        """Compute circuity-adjusted Haversine distance (km) & duration (min) matrices."""
        self.last_used_fallback = True
        eff_speed = max(1.0, speed_kmh)
        dist_mat: List[List[float]] = []
        dur_mat: List[List[float]] = []
        for o_lat, o_lon in origins:
            d_row: List[float] = []
            t_row: List[float] = []
            for d_lat, d_lon in destinations:
                if abs(o_lat - d_lat) < 1e-9 and abs(o_lon - d_lon) < 1e-9:
                    dist_km = 0.0
                    dur_min = 0.0
                else:
                    dist_km = haversine_road_distance_km(
                        o_lat, o_lon, d_lat, d_lon, detour_factor=self.detour_factor
                    )
                    dur_min = (dist_km / eff_speed) * 60.0
                d_row.append(dist_km)
                t_row.append(dur_min)
            dist_mat.append(d_row)
            dur_mat.append(t_row)
        return dist_mat, dur_mat

    def _parse_osrm_response(
        self,
        payload: Dict[str, Any],
        origins: Sequence[Tuple[float, float]],
        destinations: Sequence[Tuple[float, float]],
        speed_kmh: float,
    ) -> Tuple[List[List[float]], List[List[float]]]:
        """Parse OSRM table JSON into (distance_km, duration_min) matrices."""
        if payload.get("code") != "Ok":
            return self._fallback_matrix(origins, destinations, speed_kmh)

        raw_dist = payload.get("distances")
        raw_dur = payload.get("durations")
        if not raw_dist or not raw_dur:
            return self._fallback_matrix(origins, destinations, speed_kmh)

        eff_speed = max(1.0, speed_kmh)
        dist_mat: List[List[float]] = []
        dur_mat: List[List[float]] = []
        for i, (o_lat, o_lon) in enumerate(origins):
            d_row: List[float] = []
            t_row: List[float] = []
            for j, (d_lat, d_lon) in enumerate(destinations):
                meters = raw_dist[i][j]
                seconds = raw_dur[i][j]
                if meters is None or seconds is None:
                    dist_km = haversine_road_distance_km(
                        o_lat, o_lon, d_lat, d_lon, detour_factor=self.detour_factor
                    )
                    dur_min = (dist_km / eff_speed) * 60.0
                else:
                    dist_km = float(meters) / 1000.0
                    dur_min = float(seconds) / 60.0
                d_row.append(dist_km)
                t_row.append(dur_min)
            dist_mat.append(d_row)
            dur_mat.append(t_row)

        self.last_used_fallback = False
        return dist_mat, dur_mat

    async def get_distance_matrix(
        self,
        origins: Sequence[Tuple[float, float]],
        destinations: Sequence[Tuple[float, float]],
        speed_kmh: float = 25.5,
    ) -> Tuple[List[List[float]], List[List[float]]]:
        """Async OSRM table lookup with automatic 1.32x Haversine fallback."""
        if not origins or not destinations:
            self.last_used_fallback = False
            return ([[] for _ in origins], [[] for _ in origins])
        if not self.base_url:
            return self._fallback_matrix(origins, destinations, speed_kmh)

        url, params = self._build_table_request(origins, destinations)
        try:
            async with httpx.AsyncClient(timeout=self.timeout_sec) as client:
                resp = await client.get(url, params=params)
                resp.raise_for_status()
                return self._parse_osrm_response(
                    resp.json(), origins, destinations, speed_kmh
                )
        except (httpx.HTTPError, ValueError, KeyError):
            return self._fallback_matrix(origins, destinations, speed_kmh)

    async def get_route_distance_km(
        self, origin_latlon: Tuple[float, float], dest_latlon: Tuple[float, float]
    ) -> float:
        """Async point-to-point road distance in km."""
        dist_mat, _ = await self.get_distance_matrix([origin_latlon], [dest_latlon])
        return dist_mat[0][0]

    def get_distance_matrix_sync(
        self,
        origins: Sequence[Tuple[float, float]],
        destinations: Sequence[Tuple[float, float]],
        speed_kmh: float = 25.5,
    ) -> Tuple[List[List[float]], List[List[float]]]:
        """Sync OSRM table lookup with automatic 1.32x Haversine fallback."""
        if not origins or not destinations:
            self.last_used_fallback = False
            return ([[] for _ in origins], [[] for _ in origins])
        if not self.base_url:
            return self._fallback_matrix(origins, destinations, speed_kmh)

        url, params = self._build_table_request(origins, destinations)
        try:
            with httpx.Client(timeout=self.timeout_sec) as client:
                resp = client.get(url, params=params)
                resp.raise_for_status()
                return self._parse_osrm_response(
                    resp.json(), origins, destinations, speed_kmh
                )
        except (httpx.HTTPError, ValueError, KeyError):
            return self._fallback_matrix(origins, destinations, speed_kmh)

    def get_route_distance_km_sync(
        self, origin_latlon: Tuple[float, float], dest_latlon: Tuple[float, float]
    ) -> float:
        """Sync point-to-point road distance in km."""
        dist_mat, _ = self.get_distance_matrix_sync([origin_latlon], [dest_latlon])
        return dist_mat[0][0]
