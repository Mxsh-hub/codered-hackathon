"""Coordinate and PostGIS WKT helpers (always lon, lat order for SRID 4326)."""

from __future__ import annotations

import math
from typing import Tuple

# Cluster center near Koramangala / HSR boundary (aligned with BENGALURU_DARK_STORES)
CENTER_LAT = 12.9300
CENTER_LON = 77.6380
_KM_PER_DEG_LAT = 110.574
_KM_PER_DEG_LON = 111.320 * math.cos(math.radians(CENTER_LAT))

# Approximate WGS84 coordinates for the 5 Bengaluru dark stores (from spec & plan §4.1)
DARK_STORE_COORDS: dict[int, Tuple[float, float]] = {
    0: (12.9352, 77.6245),  # DS-1 Koramangala 4th Block
    1: (12.9116, 77.6474),  # DS-2 HSR Layout Sector 2
    2: (12.9784, 77.6408),  # DS-3 Indiranagar 100ft Rd
    3: (12.9166, 77.6101),  # DS-4 BTM Layout 2nd Stage
    4: (12.9260, 77.6762),  # DS-5 Bellandur Sarjapur Rd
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
    lat = CENTER_LAT - (z_km / _KM_PER_DEG_LAT)
    lon = CENTER_LON + (x_km / _KM_PER_DEG_LON)
    return round(lat, 6), round(lon, 6)


def latlon_to_km(lat: float, lon: float) -> Tuple[float, float]:
    """Convert (lat, lon) in Bengaluru back to simulator km offset (x_km, z_km)."""
    x_km = (lon - CENTER_LON) * _KM_PER_DEG_LON
    z_km = (CENTER_LAT - lat) * _KM_PER_DEG_LAT
    return round(x_km, 4), round(z_km, 4)
