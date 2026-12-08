import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";

export const LANDMARK_TILE_ZOOM = 14;
const TILE_COUNT = 2 ** LANDMARK_TILE_ZOOM;
const MAX_TILES = 48;
const categories: Record<string, string> = {
  archaeological_site: "archaeology",
  ruins: "archaeology",
  castle: "architecture",
  fort: "architecture",
  battlefield: "history",
  memorial: "history",
  monument: "history",
  wayside_cross: "religion",
  wayside_shrine: "religion",
};

export interface PlaceItem {
  id: string;
  title: string;
  description: string;
  category: string;
  kind: string;
  lat: number;
  lng: number;
  source: string;
  license: string;
  link: string;
  wikidata: string | null;
  wikipedia: string | null;
}

interface Bounds {
  north: number;
  south: number;
  west: number;
  east: number;
}

export function visibleTiles(box: Bounds) {
  const x = (lng: number) => Math.floor((lng + 180) / 360 * TILE_COUNT);
  const y = (lat: number) => {
    const radians = Math.max(-85.05112878, Math.min(85.05112878, lat)) * Math.PI / 180;
    return Math.max(0, Math.min(TILE_COUNT - 1,
      Math.floor((1 - Math.asinh(Math.tan(radians)) / Math.PI) / 2 * TILE_COUNT)));
  };
  const left = x(box.west), right = x(box.east);
  const top = y(box.north), bottom = y(box.south);
  if ((right - left + 1) * (bottom - top + 1) > MAX_TILES) return null;
  const tiles = [];
  for (let tx = left; tx <= right; tx++) {
    for (let ty = top; ty <= bottom; ty++) {
      tiles.push({ x: ((tx % TILE_COUNT) + TILE_COUNT) % TILE_COUNT, y: ty });
    }
  }
  return tiles;
}

export function readLandmarks(bytes: Uint8Array, x: number, y: number, lang: string) {
  const points = new VectorTile(new PbfReader(bytes)).layers.pois;
  const landmarks: PlaceItem[] = [];
  if (!points) return landmarks;
  for (let i = 0; i < points.length; i++) {
    const feature = points.feature(i);
    const kind = feature.properties.historic;
    if (typeof kind !== "string" || !Object.hasOwn(categories, kind) || feature.type !== 1) continue;
    const title = feature.properties[`name_${lang}`] || feature.properties.name;
    if (typeof title !== "string" || !title.trim()) continue;
    const geometry = feature.toGeoJSON(x, y, LANDMARK_TILE_ZOOM).geometry;
    if (geometry.type !== "Point") continue;
    const [lng, lat] = geometry.coordinates;
    landmarks.push({
      id: JSON.stringify([kind, title, lat.toFixed(5), lng.toFixed(5)]),
      title, description: "", category: categories[kind], kind, lat, lng,
      source: "OpenStreetMap", license: "ODbL",
      link: `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=18/${lat}/${lng}`,
      wikidata: null, wikipedia: null,
    });
  }
  return landmarks;
}

export async function fetchLandmarks(
  tiles: { x: number; y: number }[], lang: string, signal: AbortSignal,
) {
  const items = new Map<string, PlaceItem>();
  let failed = 0;
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(4, tiles.length) }, async () => {
    while (next < tiles.length && !signal.aborted) {
      const { x, y } = tiles[next++];
      try {
        const response = await fetch(
          `https://vector.openstreetmap.org/shortbread_v1/${LANDMARK_TILE_ZOOM}/${x}/${y}.mvt`,
          { signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]) },
        );
        if (response.status === 204) continue;
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        for (const item of readLandmarks(new Uint8Array(await response.arrayBuffer()), x, y, lang)) {
          items.set(item.id, item);
        }
      } catch {
        if (!signal.aborted) failed++;
      }
    }
  }));
  return { items: [...items.values()], failed };
}
