"""Coordinate and PostGIS WKT helpers aligned with engine.shared.geo (SRID 4326)."""

from __future__ import annotations

import math
from typing import Tuple

# Canonical SE Bengaluru tangent-plane projection (exact parity with engine.shared.geo)
CLUSTER_CENTER_LAT: float = 12.9279
CLUSTER_CENTER_LON: float = 77.6271
KM_PER_DEG_LAT: float = 111.32
KM_PER_DEG_LON: float = KM_PER_DEG_LAT * math.cos(math.radians(CLUSTER_CENTER_LAT))

# Backward-compatible aliases
CENTER_LAT: float = CLUSTER_CENTER_LAT
CENTER_LON: float = CLUSTER_CENTER_LON
_KM_PER_DEG_LAT: float = KM_PER_DEG_LAT
_KM_PER_DEG_LON: float = KM_PER_DEG_LON

# Canonical local km offsets (x_km East, z_km South) matching engine.shared.geo.BENGALURU_DARK_STORES
DARK_STORE_LOCAL_KM: dict[int, Tuple[float, float]] = {
    0: (-0.65, -0.35),  # DS-1 Koramangala 4th Block
    1: (0.75, 0.95),    # DS-2 HSR Layout Sector 2
    2: (0.85, -1.65),   # DS-3 Indiranagar 100ft Rd
    3: (-1.65, 1.15),   # DS-4 BTM Layout 2nd Stage
    4: (2.05, 0.35),    # DS-5 Bellandur Sarjapur Rd
}


def make_point_wkt(lon: float, lat: float) -> str:
    """Build PostGIS EWKT point string in strict (lon, lat) order for EPSG:4326."""
    if not (-180.0 <= lon <= 180.0):
        raise ValueError(f"Longitude out of range [-180, 180]: {lon}")
    if not (-90.0 <= lat <= 90.0):
        raise ValueError(f"Latitude out of range [-90, 90]: {lat}")
    return f"SRID=4326;POINT({lon:.6f} {lat:.6f})"


def km_to_latlon(x_km: float, z_km: float) -> Tuple[float, float]:
    """Convert simulator km offset (x=East, z=South) to (lat, lon) in Bengaluru."""
    lat = CLUSTER_CENTER_LAT - (z_km / KM_PER_DEG_LAT)
    lon = CLUSTER_CENTER_LON + (x_km / KM_PER_DEG_LON)
    return (lat, lon)


def latlon_to_km(lat: float, lon: float) -> Tuple[float, float]:
    """Convert (lat, lon) in Bengaluru back to simulator km offset (x_km, z_km)."""
    x_km = (lon - CLUSTER_CENTER_LON) * KM_PER_DEG_LON
    z_km = (CLUSTER_CENTER_LAT - lat) * KM_PER_DEG_LAT
    return (x_km, z_km)


# Exact WGS84 coordinates for the 5 Bengaluru dark stores (derived identically to engine.shared.geo)
DARK_STORE_COORDS: dict[int, Tuple[float, float]] = {
    store_id: km_to_latlon(x_km, z_km)
    for store_id, (x_km, z_km) in DARK_STORE_LOCAL_KM.items()
}
