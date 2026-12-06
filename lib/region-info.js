// region-info.js - what the map shows about regions: their names and sizes.
//
// Pure functions only, like scopes.js: no DOM, no fetch, no Node APIs. The
// scope rules stay in scopes.js; this module only answers "what is this area
// called and how big is it", so the map can name the regions at a point (the
// named regions smallest first - the most local one is what people look for -
// and then the postal code) and draw the region outlines with the small ones
// on top of the large ones.
//
// A "dataset" is what buildDataset() in scopes.js returns.

import { M_PER_DEG } from "./scopes.js";

// Area of one ring in m2 (shoelace on a local equirectangular projection at
// the ring's middle latitude). Good to a percent or so at Danish sizes, which
// is plenty for sorting regions by size.
function ringAreaM2(ring) {
  if (!ring || ring.length < 3) return 0;
  let minLat = Infinity, maxLat = -Infinity;
  for (const pt of ring) {
    if (pt[1] < minLat) minLat = pt[1];
    if (pt[1] > maxLat) maxLat = pt[1];
  }
  const sx = M_PER_DEG * Math.cos((minLat + maxLat) / 2 * Math.PI / 180);
  const sy = M_PER_DEG;
  let sum = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    sum += (ring[j][0] * sx) * (ring[i][1] * sy) - (ring[i][0] * sx) * (ring[j][1] * sy);
  }
  return Math.abs(sum) / 2;
}

function polygonAreaM2(rings) {
  if (!rings || !rings.length) return 0;
  let area = ringAreaM2(rings[0]);
  for (let i = 1; i < rings.length; i++) area -= ringAreaM2(rings[i]); // holes
  return Math.max(area, 0);
}

// Area of a Polygon or MultiPolygon in m2; 0 for anything else.
export function geomAreaM2(geom) {
  if (!geom) return 0;
  if (geom.type === "Polygon") return polygonAreaM2(geom.coordinates);
  if (geom.type === "MultiPolygon") {
    let area = 0;
    for (const poly of geom.coordinates) area += polygonAreaM2(poly);
    return area;
  }
  return 0;
}

// The name to show for a key. Regions carry a hand-written name; the postal
// code entries are named after their own key (dk5000), which reads better as
// "Postnummer 5000".
function displayName(key, entry, kind) {
  const name = entry && typeof entry.name === "string" ? entry.name.trim() : "";
  if (kind === "postnummer" && (!name || name === key)) return "Postnummer " + key.replace(/^dk/, "");
  return name || key;
}

function bySizeThenKey(a, b) {
  return a.areaM2 - b.areaM2 || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
}

// The hit polygons of scopesForPoint() (its `hits`), described for people:
// [{ key, name, kind: "region" | "postnummer", areaM2 }]. The hand-named
// regions come first, smallest first, then the postal code: "Odense, Fyn,
// Postnummer 5000" reads the way people name a place. A key the dataset does
// not know is left out.
export function hitDetails(ds, hits) {
  const out = [];
  for (const key of hits) {
    const kind = ds.regions[key] ? "region" : "postnummer";
    const entry = ds.regions[key] ?? ds.postnumre[key];
    if (!entry || !entry.geometry) continue;
    out.push({ key, name: displayName(key, entry, kind), kind, areaM2: geomAreaM2(entry.geometry) });
  }
  return out.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "region" ? -1 : 1) || bySizeThenKey(a, b));
}

// Every region with a geometry as { key, name, areaM2, geometry }, largest
// first: drawn in this order, a small region ends up on top of the large ones
// it lies in, so it is the one the pointer finds. Postal codes are not
// included (there are hundreds, and they tile the country).
export function regionsLargestFirst(ds) {
  const out = [];
  for (const [key, entry] of Object.entries(ds.regions)) {
    if (!entry || !entry.geometry) continue;
    out.push({ key, name: displayName(key, entry, "region"), areaM2: geomAreaM2(entry.geometry), geometry: entry.geometry });
  }
  return out.sort((a, b) => bySizeThenKey(b, a));
}
