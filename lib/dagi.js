// dagi.js - kommune outlines from DAGI, as a starting point for a region.
//
// Pure functions only, like scopes.js: no DOM, no fetch, no Node APIs.
//
// DAGI (Danmarks Administrative Geografiske Inddeling) is Klimadatastyrelsen's
// register of Danish administrative areas. dagi/dagi-kommune.json is the
// simplified kommune layer that CoreScope builds from it (format
// "corescope-dagi/1", at most 60 m from the register's line), kept unchanged:
//
//   { format, layer: "kommune", quantum: 1e-5, credit, license, ...,
//     features: [{ code: "0665", name: "Lemvig", areaM2, rings: [[...], ...] }] }
//
// A ring is one flat array of integers in quantum degrees, [lon0, lat0, dlon1,
// dlat1, ...]: the first vertex absolute, then deltas; the closing vertex is
// implicit. The rings of a feature are tested even-odd, so a hole is just
// another ring, and so is an island in a hole.
//
// A region in regions.json is one Polygon, and a kommune is often several
// pieces (islands, or two halves with a strait between them). kommuneOutline()
// therefore gives the largest piece, vertex for vertex, and says how much it
// left out, so the editor can tell the user instead of handing over half a
// kommune without a word.

import { geomAreaM2 } from "./region-info.js";
import { pointInGeom } from "./scopes.js";

export const DAGI_FORMAT = "corescope-dagi/1";
// A left-out piece of this size is named by its size; below it, it is an islet.
export const LARGE_PART_M2 = 1e6;

// Throws an Error that says what is wrong unless `asset` is the kommune layer
// in the format above.
export function checkAsset(asset) {
  if (!asset || typeof asset !== "object") throw new Error("DAGI-filen er tom eller ikke JSON.");
  if (asset.format !== DAGI_FORMAT) throw new Error("DAGI-filen har et ukendt format: " + asset.format);
  if (asset.layer !== "kommune") throw new Error("DAGI-filen er ikke kommune-laget: " + asset.layer);
  // decodeRing divides by 1/quantum, so that has to be a whole number.
  if (!(asset.quantum > 0) || Math.abs(Math.round(1 / asset.quantum) * asset.quantum - 1) > 1e-9) {
    throw new Error("DAGI-filen har et quantum der ikke kan bruges: " + asset.quantum);
  }
  if (!Array.isArray(asset.features) || !asset.features.length) {
    throw new Error("DAGI-filen indeholder ingen kommuner.");
  }
}

// One ring of the asset as a closed GeoJSON ring, [[lon, lat], ...]. Dividing
// the integer by 1/quantum (not multiplying by quantum) gives the same number
// the decimal text would: 8.12345, not 8.123450000000002.
export function decodeRing(flat, quantum) {
  const scale = Math.round(1 / quantum);
  const ring = [];
  let x = 0, y = 0;
  for (let i = 0; i + 1 < flat.length; i += 2) {
    x += flat[i];
    y += flat[i + 1];
    ring.push([x / scale, y / scale]);
  }
  if (ring.length) ring.push([ring[0][0], ring[0][1]]);
  return ring;
}

// The kommuner as [{ code, name }] in Danish alphabetical order (Aabenraa,
// Aalborg and Aarhus last, as Danish lists have them).
export function kommuneList(asset) {
  const order = new Intl.Collator("da");
  return asset.features
    .map(f => ({ code: f.code, name: f.name }))
    .sort((a, b) => order.compare(a.name, b.name));
}

// The pieces of a kommune as [{ rings: [outer, ...holes], areaM2 }], largest
// first. The rings of the asset never cross, so a ring lies inside another
// when its first vertex does; a ring inside an even number of others is the
// outer ring of a piece, and one inside an odd number is a hole in the ring
// one level up.
function pieces(feature, quantum) {
  const rings = feature.rings.map(r => decodeRing(r, quantum)).filter(r => r.length >= 4);
  const within = rings.map((r, i) => rings.map((other, j) =>
    j !== i && pointInGeom(r[0][0], r[0][1], { type: "Polygon", coordinates: [other] })));
  const depth = within.map(row => row.filter(Boolean).length);
  const pieceOf = new Map();
  rings.forEach((r, i) => { if (depth[i] % 2 === 0) pieceOf.set(i, { rings: [r], areaM2: 0 }); });
  rings.forEach((r, i) => {
    if (depth[i] % 2 === 0) return;
    const outer = within[i].findIndex((isIn, j) => isIn && depth[j] === depth[i] - 1);
    if (pieceOf.has(outer)) pieceOf.get(outer).rings.push(r);
  });
  const out = [...pieceOf.values()];
  for (const p of out) p.areaM2 = geomAreaM2({ type: "Polygon", coordinates: p.rings });
  return out.sort((a, b) => b.areaM2 - a.areaM2);
}

// The outline to start a region from: the kommune's largest piece as a GeoJSON
// Polygon (its enclaves as holes), and what the outline leaves out:
//
//   { code, name, geometry, areaM2, vertexCount,
//     leftOut: { parts, largeParts, areaM2, largestM2, share } }
//
// vertexCount does not count the closing points; share is the left-out area
// as a fraction of the whole kommune. null for a code the asset does not have.
export function kommuneOutline(asset, code) {
  const feature = code ? asset.features.find(f => f.code === code) : null;
  if (!feature) return null;
  const [main, ...rest] = pieces(feature, asset.quantum);
  if (!main) return null;
  const restArea = rest.reduce((sum, p) => sum + p.areaM2, 0);
  return {
    code: feature.code,
    name: feature.name,
    geometry: { type: "Polygon", coordinates: main.rings },
    areaM2: main.areaM2,
    vertexCount: main.rings.reduce((n, r) => n + r.length - 1, 0),
    leftOut: {
      parts: rest.length,
      largeParts: rest.filter(p => p.areaM2 >= LARGE_PART_M2).length,
      areaM2: restArea,
      largestM2: rest.length ? rest[0].areaM2 : 0,
      share: restArea ? restArea / (main.areaM2 + restArea) : 0
    }
  };
}

function km2(m2) {
  const v = Math.round(m2 / 1e5) / 10;
  return v < 0.1 ? "under 0,1 km²" : String(v).replace(".", ",") + " km²";
}

// What the outline left out, as a sentence for the user; "" when it is the
// whole kommune.
export function leftOutText(outline) {
  const lo = outline && outline.leftOut;
  if (!lo || !lo.parts) return "";
  const one = lo.parts === 1;
  if (!lo.largeParts) {
    return "Ikke med: " + (one ? "1 lille del" : lo.parts + " små dele") + " uden for hovedomridset, typisk " +
      (one ? "en småø" : "småøer") + " (" + km2(lo.areaM2) + " i alt).";
  }
  const share = "(" + (lo.share < 0.01 ? "under 1 %" : Math.round(lo.share * 100) + " %") + " af kommunen)";
  if (one) {
    return "Ikke med: 1 del uden for hovedomridset på " + km2(lo.areaM2) + " " + share +
      ". Skal den høre til regionen, må du udvide omridset ud over den.";
  }
  return "Ikke med: " + lo.parts + " dele uden for hovedomridset, i alt " + km2(lo.areaM2) + " " + share +
    ". Den største er " + km2(lo.largestM2) + ". Skal de høre til regionen, må du udvide omridset ud over dem.";
}

// Where an outline came from, with the credit the data's licence requires. It
// follows the outline out of the editor (the change block and the GeoJSON
// download), so whoever publishes the region knows what to credit.
export function sourceNote(outline, credit) {
  return "Omrids fra DAGI: " + outline.name + " (kommunekode " + outline.code + "). " + credit;
}
