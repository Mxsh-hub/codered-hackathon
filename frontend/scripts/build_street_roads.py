"""Build the Street Map road network from a saved Overpass JSON response.

Run python frontend/scripts/build_street_roads.py <extract.json> after exporting
the following query from Overpass Turbo. Coordinates match services/api/mappers.ts.

[out:json][timeout:70];
way[highway~"^(motorway|trunk|primary|secondary|tertiary|residential|unclassified|living_street|service|road)(_link)?$"](12.888,77.586,12.968,77.669);
out body geom;
"""

import json
import math
import sys
from collections import Counter, defaultdict
from pathlib import Path

from scipy.sparse import csr_matrix
from scipy.sparse.csgraph import connected_components

OUTPUT = Path(__file__).resolve().parents[1] / "public" / "bengaluru-roads.json"
CENTER = (12.9279, 77.6271)
DM_PER_DEGREE = 1_113_200
MAX_EDGE_DM = 260


def build_network(data):
    """Encode east/south decimetres and outgoing edges for each routable vertex."""
    nodes = {}
    coords = []
    links = defaultdict(set)

    def node(key, x, z):
        """Only shared OSM node IDs create junctions, preserving bridges."""
        if key not in nodes:
            nodes[key] = len(coords)
            coords.append([round(x), round(z)])
        return nodes[key]

    lat, lon = CENTER
    for way in data["elements"]:
        tags = way["tags"]
        modes = ["motorcycle", "motor_vehicle", "vehicle", "access"]
        access = next((tags[k] for k in modes if k in tags), "yes")
        if access not in ("yes", "permissive", "designated", "destination"):
            continue
        if tags.get("area") == "yes" or tags.get("service") in ("parking_aisle", "emergency_access", "driveway"):
            continue
        implied = tags.get("junction") == "roundabout" or tags["highway"] == "motorway"
        direction = tags.get("oneway:motorcycle", tags.get("oneway", "yes" if implied else "no"))
        prev = None
        for key, geo in zip(way["nodes"], way["geometry"]):
            x = (geo["lon"] - lon) * DM_PER_DEGREE * math.cos(math.radians(lat))
            z = (lat - geo["lat"]) * DM_PER_DEGREE
            if max(abs(x), abs(z)) > 43_700:
                prev = None
                continue
            end = node(key, x, z)
            if prev is not None:
                # Subdivide long segments so stops can snap between junctions.
                ax, az = coords[prev]
                count = max(1, math.ceil(math.hypot(x - ax, z - az) / MAX_EDGE_DM))
                for j in range(1, count + 1):
                    nxt = end if j == count else node(
                        (way["id"], key, j), ax + (x - ax) * j / count, az + (z - az) * j / count
                    )
                    if prev != nxt:
                        if direction != "-1":
                            links[prev].add(nxt)
                        if direction not in ("yes", "1", "true"):
                            links[nxt].add(prev)
                    prev = nxt
            prev = end

    # Isolated compounds and clipped one-way roads cannot support return trips.
    source, target = zip(*[(u, v) for u, adjacent in links.items() for v in adjacent])
    graph = csr_matrix(([1] * len(source), (source, target)), shape=(len(coords), len(coords)))
    _, labels = connected_components(graph, directed=True, connection="strong")
    main = Counter(labels).most_common(1)[0][0]
    connected = (i for i, label in enumerate(labels) if label == main)
    idx = {i: k for k, i in enumerate(connected)}
    return {
        "attribution": "Bengaluru roads derived from OpenStreetMap contributors, ODbL 1.0 https://www.openstreetmap.org/copyright",
        "timestamp": data["osm3s"]["timestamp_osm_base"],
        "nodes": [[*coords[i], *[idx[j] for j in sorted(links[i]) if j in idx]] for i in idx],
    }


if __name__ == "__main__":
    network = build_network(json.loads(Path(sys.argv[1]).read_bytes()))
    OUTPUT.write_text(json.dumps(network, separators=(",", ":")), encoding="utf-8")
