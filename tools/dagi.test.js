// Tests for lib/dagi.js: the kommune outlines the editor offers as a starting
// point for a region, read from the DAGI asset in dagi/dagi-kommune.json.
//
//   npm test

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  checkAsset, decodeRing, joinedText, kommuneList, kommuneOutline, kommuneParts, leftOutText, partLabel, sourceNote
} from "../lib/dagi.js";
import { geomAreaM2 } from "../lib/region-info.js";
import { geomBBox, pointInGeom, M_PER_DEG } from "../lib/scopes.js";
import { ROOT } from "./data.js";

const Q = 1e-5;

// A rectangle the way the asset stores a ring: the first vertex absolute, then
// deltas, all in quantum degrees; the closing vertex is implicit.
function rect(lon, lat, w, h) {
  return [Math.round(lon / Q), Math.round(lat / Q), w, 0, 0, h, -w, 0];
}
function makeAsset(features) {
  return { format: "corescope-dagi/1", layer: "kommune", quantum: Q, credit: "Indeholder data fra X", features };
}

// One kommune with everything a real one can have: an islet that comes first
// in the file, the mainland, a hole in it (a neighbour's enclave), a small
// island inside that hole, and a large island of its own.
const ISLET = rect(10.5, 56.0, 100, 100);
const MAINLAND = rect(10.0, 56.0, 20000, 10000);
const HOLE = rect(10.05, 56.02, 5000, 5000);
const ISLAND_IN_HOLE = rect(10.06, 56.03, 1000, 1000);
const BIG_ISLAND = rect(10.3, 56.0, 4000, 4000);
const synthetic = makeAsset([
  { code: "0001", name: "Testby", areaM2: 1, rings: [ISLET, MAINLAND, HOLE, ISLAND_IN_HOLE, BIG_ISLAND] },
  { code: "0002", name: "Enkel", areaM2: 1, rings: [rect(11, 55, 1000, 1000)] }
]);

const real = JSON.parse(readFileSync(join(ROOT, "dagi/dagi-kommune.json"), "utf8"));

test("decodeRing: first vertex absolute, then deltas, closed, exact to five decimals", () => {
  assert.deepEqual(decodeRing([1000000, 5600000, 20000, 0, 0, 10000, -20000, 0], Q), [
    [10, 56], [10.2, 56], [10.2, 56.1], [10, 56.1], [10, 56]
  ]);
  // No floating-point dust (812345 * 1e-5 is 8.123450000000002).
  assert.deepEqual(decodeRing([812345, 5612345, 1, 1, -1, 1], Q)[0], [8.12345, 56.12345]);
});

test("checkAsset: accepts the kommune asset and says what is wrong with anything else", () => {
  assert.doesNotThrow(() => checkAsset(synthetic));
  assert.doesNotThrow(() => checkAsset(real));
  assert.throws(() => checkAsset(null), /DAGI/);
  assert.throws(() => checkAsset({ ...synthetic, format: "corescope-dagi/2" }), /format/);
  assert.throws(() => checkAsset({ ...synthetic, layer: "postnummer" }), /kommune/);
  assert.throws(() => checkAsset({ ...synthetic, quantum: 0 }), /quantum/);
  assert.throws(() => checkAsset({ ...synthetic, features: [] }), /kommuner/);
});

test("kommuneList: code and name in Danish alphabetical order (Aa sorts as Å, last)", () => {
  const names = ["Aarhus", "Ærø", "Albertslund", "Vordingborg", "Aabenraa", "Odense"];
  const asset = makeAsset(names.map((name, i) => ({ code: "000" + i, name, rings: [rect(10, 56, 10, 10)] })));
  assert.deepEqual(kommuneList(asset).map(k => k.name),
    ["Albertslund", "Odense", "Vordingborg", "Ærø", "Aabenraa", "Aarhus"]);
  assert.deepEqual(kommuneList(asset)[0], { code: "0002", name: "Albertslund" });
});

test("kommuneOutline: the largest part, wherever it is in the file, with its holes", () => {
  const o = kommuneOutline(synthetic, "0001");
  assert.equal(o.code, "0001");
  assert.equal(o.name, "Testby");
  assert.equal(o.geometry.type, "Polygon");
  assert.deepEqual(o.geometry.coordinates, [decodeRing(MAINLAND, Q), decodeRing(HOLE, Q)]);
  assert.equal(o.vertexCount, 8); // 4 + 4, the closing points not counted
});

test("kommuneOutline: an island inside a hole is land again, not a hole", () => {
  const o = kommuneOutline(synthetic, "0001");
  assert.equal(o.geometry.coordinates.length, 2);
  assert.equal(o.leftOut.parts, 3); // the islet, the island in the hole, the big island
});

test("kommuneOutline: says how much of the kommune is outside the outline", () => {
  const o = kommuneOutline(synthetic, "0001");
  assert.equal(o.leftOut.largeParts, 1); // only the big island is over 1 km2
  // The big island is 0.04 x 0.04 degrees at 56 N: about 2.49 km x 4.45 km.
  assert.ok(Math.abs(o.leftOut.largestM2 - 11.09e6) < 0.05e6, String(o.leftOut.largestM2));
  assert.ok(o.leftOut.areaM2 > o.leftOut.largestM2);
  assert.ok(Math.abs(o.leftOut.share - o.leftOut.areaM2 / (o.areaM2 + o.leftOut.areaM2)) < 1e-12);
  assert.ok(o.leftOut.share > 0.08 && o.leftOut.share < 0.12, String(o.leftOut.share));
});

test("kommuneOutline: a kommune in one piece leaves nothing out; an unknown code gives null", () => {
  const o = kommuneOutline(synthetic, "0002");
  assert.deepEqual(o.leftOut, { parts: 0, largeParts: 0, areaM2: 0, largestM2: 0, share: 0 });
  assert.equal(o.geometry.coordinates.length, 1);
  assert.equal(kommuneOutline(synthetic, "9999"), null);
  assert.equal(kommuneOutline(synthetic, ""), null);
});

test("leftOutText: nothing to say when the outline is the whole kommune", () => {
  assert.equal(leftOutText(kommuneOutline(synthetic, "0002")), "");
});

test("leftOutText: islets only", () => {
  const leftOut = { parts: 8, largeParts: 0, areaM2: 32000, largestM2: 9000, share: 0.00006 };
  assert.equal(leftOutText({ leftOut }),
    "Ikke med: 8 små dele uden for omridset, typisk småøer (under 0,1 km² i alt).");
  assert.equal(leftOutText({ leftOut: { ...leftOut, parts: 1, areaM2: 420000 } }),
    "Ikke med: 1 lille del uden for omridset, typisk en småø (0,4 km² i alt).");
});

test("leftOutText: a large part is named with its size and its share of the kommune", () => {
  const leftOut = { parts: 20, largeParts: 1, areaM2: 385.4e6, largestM2: 385.1e6, share: 0.431 };
  assert.equal(leftOutText({ leftOut }),
    "Ikke med: 20 dele uden for omridset, i alt 385,4 km² (43 % af kommunen). Den største er 385,1 km².");
  assert.equal(leftOutText({ leftOut: { parts: 1, largeParts: 1, areaM2: 3.4e6, largestM2: 3.4e6, share: 0.006 } }),
    "Ikke med: 1 del uden for omridset på 3,4 km² (under 1 % af kommunen).");
});

test("sourceNote: names the kommune and carries the credit", () => {
  assert.equal(sourceNote({ code: "0665", name: "Lemvig" }, "Indeholder data fra X"),
    "Omrids fra DAGI: Lemvig (kommunekode 0665). Indeholder data fra X");
});

// --- several pieces joined into one outline ---

// A mainland and two islands in a row east of it, the far one written
// clockwise (the others are counter-clockwise).
const CHAIN_MAIN = rect(10.0, 56.0, 20000, 10000);      // 10.00-10.20 E, 56.00-56.10 N
const CHAIN_NEAR = rect(10.21, 56.02, 4000, 4000);      // 10.21-10.25 E, 56.02-56.06 N, 11 km2
const CHAIN_FAR = [1027000, 5603000, 0, 3000, 3000, 0, 0, -3000]; // 10.27-10.30 E, 56.03-56.06 N, 6 km2
const chain = makeAsset([{ code: "0003", name: "Kæde", areaM2: 1, rings: [CHAIN_MAIN, CHAIN_NEAR, CHAIN_FAR] }]);

// Whole numbers of 1e-6 degrees: the corners of the data are on the 1e-5 grid
// and the two extra corners of a connector on the 1e-6 grid.
const toInt = ([x, y]) => [Math.round(x * 1e6), Math.round(y * 1e6)];
const orient = (a, b, c) => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
const between = (a, b, c) => Math.min(a[0], b[0]) <= c[0] && c[0] <= Math.max(a[0], b[0]) &&
  Math.min(a[1], b[1]) <= c[1] && c[1] <= Math.max(a[1], b[1]);
// Do two segments have a point in common? (Exact: the coordinates are whole numbers.)
function meet(p, q, r, s) {
  const o1 = orient(p, q, r), o2 = orient(p, q, s), o3 = orient(r, s, p), o4 = orient(r, s, q);
  if (o1 * o2 < 0 && o3 * o4 < 0) return true;
  return (o1 === 0 && between(p, q, r)) || (o2 === 0 && between(p, q, s)) ||
    (o3 === 0 && between(r, s, p)) || (o4 === 0 && between(r, s, q));
}
// What keeps a closed ring from being a simple polygon: a corner used twice,
// or two edges that are not neighbours and still touch or cross.
function ringFaults(ring) {
  const pts = ring.slice(0, -1).map(toInt), n = pts.length;
  const faults = [];
  if (new Set(pts.map(String)).size !== n) faults.push("a corner is used twice");
  for (let i = 0; i < n; i++) {
    const p = pts[i], q = pts[(i + 1) % n];
    const lox = Math.min(p[0], q[0]), hix = Math.max(p[0], q[0]), loy = Math.min(p[1], q[1]), hiy = Math.max(p[1], q[1]);
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue; // neighbours across the closing point
      const r = pts[j], t = pts[(j + 1) % n];
      if (Math.max(r[0], t[0]) < lox || Math.min(r[0], t[0]) > hix || Math.max(r[1], t[1]) < loy || Math.min(r[1], t[1]) > hiy) continue;
      if (meet(p, q, r, t)) faults.push("edges " + i + " and " + j + " meet");
    }
  }
  return faults;
}
// What keeps Polygon coordinates from being a simple polygon: a fault in one
// of the rings, or two rings that have a point in common. (Rings that meet in
// one corner are valid GeoJSON, but Leaflet-Geoman reads them as a polygon
// that crosses itself and then refuses to move its corners.)
function polygonFaults(rings) {
  const faults = rings.flatMap((ring, k) => ringFaults(ring).map(f => "ring " + k + ": " + f));
  const open = rings.map(ring => ring.slice(0, -1).map(toInt));
  for (let a = 0; a < open.length; a++) {
    for (let b = a + 1; b < open.length; b++) {
      const A = open[a], B = open[b];
      let meets = false;
      for (let i = 0; i < A.length && !meets; i++) {
        const p = A[i], q = A[(i + 1) % A.length];
        const lox = Math.min(p[0], q[0]), hix = Math.max(p[0], q[0]), loy = Math.min(p[1], q[1]), hiy = Math.max(p[1], q[1]);
        for (let j = 0; j < B.length && !meets; j++) {
          const r = B[j], t = B[(j + 1) % B.length];
          if (Math.max(r[0], t[0]) < lox || Math.min(r[0], t[0]) > hix || Math.max(r[1], t[1]) < loy || Math.min(r[1], t[1]) > hiy) continue;
          meets = meet(p, q, r, t);
        }
      }
      if (meets) faults.push("rings " + a + " and " + b + " meet");
    }
  }
  return faults;
}
// A ring that had one corner cut encloses what it did before, but for the
// corner (under 2 m2) and for its two edges at that corner, which now end up
// to 5 cm to the side (the new corners are rounded to 1e-6 degrees).
function assertSameAreaButForACut(was, now, lat) {
  const m2 = M_PER_DEG * M_PER_DEG * Math.cos(lat * Math.PI / 180);
  const longest = Math.max(...was.slice(0, -1).map((p, i) => metres(p, was[i + 1])));
  const change = Math.abs(degrees2(was) - degrees2(now)) * m2;
  assert.ok(change > 0 && change < 2 + 2 * longest * 0.05 / 2, "area changed by " + change + " m2");
}
function metres(p, q) {
  const sx = M_PER_DEG * Math.cos((p[1] + q[1]) / 2 * Math.PI / 180);
  return Math.hypot((p[0] - q[0]) * sx, (p[1] - q[1]) * M_PER_DEG);
}
function metresToSegment(p, a, b) {
  const sx = M_PER_DEG * Math.cos(p[1] * Math.PI / 180), sy = M_PER_DEG;
  const ax = (a[0] - p[0]) * sx, ay = (a[1] - p[1]) * sy, bx = (b[0] - p[0]) * sx, by = (b[1] - p[1]) * sy;
  const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
  return Math.hypot(ax + t * dx, ay + t * dy);
}
function random(seed) { // small deterministic generator, so a failure can be repeated
  let s = seed >>> 0;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
}
// The joined outline covers exactly its pieces: a point is in it when, and
// only when, it is in the main piece or in one of the joined parts. Points
// within 5 m of a connector are skipped; the connector is a strip about a
// metre wide and is the one place where the two may differ.
function assertCoversItsPieces(asset, code, ids, samples, seed) {
  const info = kommuneParts(asset, code);
  const o = kommuneOutline(asset, code, ids);
  const chosen = [info.main, ...info.parts.filter(p => o.joined.includes(p.id))]
    .map(p => ({ type: "Polygon", coordinates: p.rings }));
  const [minx, miny, maxx, maxy] = geomBBox(o.geometry);
  const rnd = random(seed);
  let tested = 0, inside = 0;
  for (let k = 0; k < samples; k++) {
    const pt = [minx + rnd() * (maxx - minx), miny + rnd() * (maxy - miny)];
    if (o.connectors.some(c => metresToSegment(pt, c.from, c.to) < 5)) continue;
    const want = chosen.some(g => pointInGeom(pt[0], pt[1], g));
    assert.equal(pointInGeom(pt[0], pt[1], o.geometry), want, info.name + " at " + pt);
    tested++;
    if (want) inside++;
  }
  assert.ok(tested > samples * 0.9 && inside > samples * 0.05, info.name + ": " + tested + " tested, " + inside + " inside");
}
function pieceArea(p) {
  return geomAreaM2({ type: "Polygon", coordinates: p.rings });
}
// The area a closed ring encloses, in square degrees.
function degrees2(ring) {
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i++) sum += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  return Math.abs(sum) / 2;
}

test("kommuneParts: the main piece, the other pieces over 1 km2 with size and distance, and the islets", () => {
  const info = kommuneParts(synthetic, "0001");
  assert.equal(info.code, "0001");
  assert.equal(info.name, "Testby");
  assert.deepEqual(info.main.rings, [decodeRing(MAINLAND, Q), decodeRing(HOLE, Q)]);
  assert.equal(info.parts.length, 1);
  assert.equal(info.parts[0].id, 1);
  assert.deepEqual(info.parts[0].rings, [decodeRing(BIG_ISLAND, Q)]);
  assert.ok(Math.abs(info.parts[0].areaM2 - 11.08e6) < 0.05e6, String(info.parts[0].areaM2));
  // From the mainland's corner at 10.2 E to the island's at 10.3 E, along 56 N.
  assert.ok(Math.abs(info.parts[0].distanceM - 6225) < 15, String(info.parts[0].distanceM));
  assert.equal(info.islets.count, 2); // the islet and the island in the hole
  assert.ok(info.islets.areaM2 > 0.6e6 && info.islets.areaM2 < 0.8e6, String(info.islets.areaM2));
  assert.equal(kommuneParts(synthetic, "9999"), null);
});

test("kommuneParts: parts are numbered largest first; a kommune in one piece has none", () => {
  const info = kommuneParts(chain, "0003");
  assert.deepEqual(info.parts.map(p => p.id), [1, 2]);
  assert.ok(info.parts[0].areaM2 > info.parts[1].areaM2);
  assert.deepEqual(kommuneParts(synthetic, "0002").parts, []);
  assert.deepEqual(kommuneParts(synthetic, "0002").islets, { count: 0, areaM2: 0 });
});

test("kommuneOutline: without parts chosen it is the main piece, as before", () => {
  assert.deepEqual(kommuneOutline(synthetic, "0001", []), kommuneOutline(synthetic, "0001"));
  const o = kommuneOutline(synthetic, "0001");
  assert.deepEqual(o.joined, []);
  assert.deepEqual(o.connectors, []);
});

test("kommuneOutline: a chosen part is joined to the main piece in one ring", () => {
  const info = kommuneParts(synthetic, "0001");
  const o = kommuneOutline(synthetic, "0001", [1]);
  assert.deepEqual(o.joined, [1]);
  assert.equal(o.geometry.type, "Polygon");
  assert.equal(o.geometry.coordinates.length, 2); // the joined ring and the mainland's hole
  assert.deepEqual(o.geometry.coordinates[1], decodeRing(HOLE, Q));
  // 4 + 4 corners, 2 for the connector, 4 for the hole.
  assert.equal(o.vertexCount, 14);
  assert.deepEqual(ringFaults(o.geometry.coordinates[0]), []);
  // The connector is about a metre wide, so the area is that of the pieces.
  const pieces = pieceArea(info.main) + pieceArea(info.parts[0]);
  assert.ok(Math.abs(o.areaM2 - pieces) < 3 * 6300, o.areaM2 + " vs " + pieces);
  assert.equal(o.connectors.length, 1);
  assert.ok(Math.abs(o.connectors[0].lengthM - 6225) < 15, String(o.connectors[0].lengthM));
  assert.ok(Math.abs(metres(o.connectors[0].from, o.connectors[0].to) - o.connectors[0].lengthM) < 1);
  // Only the islets are left out now.
  assert.equal(o.leftOut.parts, 2);
  assert.equal(o.leftOut.largeParts, 0);
  assertCoversItsPieces(synthetic, "0001", [1], 4000, 1);
});

test("kommuneOutline: every corner of the pieces is kept, in the main piece's own order", () => {
  const o = kommuneOutline(chain, "0003", [1, 2]);
  const ring = o.geometry.coordinates[0];
  const have = new Set(ring.map(String));
  for (const flat of [CHAIN_MAIN, CHAIN_NEAR, CHAIN_FAR]) {
    for (const pt of decodeRing(flat, Q)) assert.ok(have.has(String(pt)), String(pt));
  }
  assert.equal(ring.length - 1, 4 + 4 + 4 + 2 * 2); // two connectors, two extra corners each
  const main = decodeRing(CHAIN_MAIN, Q).slice(0, -1);
  const mainSet = new Set(main.map(String));
  assert.deepEqual(ring.slice(0, -1).filter(pt => mainSet.has(String(pt))), main);
});

test("kommuneOutline: a part is joined to the nearest piece already in, and a clockwise ring joins too", () => {
  const info = kommuneParts(chain, "0003");
  const o = kommuneOutline(chain, "0003", [1, 2]);
  assert.deepEqual(o.joined, [1, 2]);
  assert.deepEqual(ringFaults(o.geometry.coordinates[0]), []);
  assert.equal(o.connectors.length, 2);
  // The far island hangs on the near one, not on the mainland: its connector
  // starts east of the mainland (which ends at 10.2 E).
  assert.ok(o.connectors[1].from[0] > 10.2, String(o.connectors[1].from));
  const pieces = pieceArea(info.main) + pieceArea(info.parts[0]) + pieceArea(info.parts[1]);
  assert.ok(Math.abs(o.areaM2 - pieces) < 3 * 5000, o.areaM2 + " vs " + pieces);
  assert.equal(o.leftOut.parts, 0);
  assertCoversItsPieces(chain, "0003", [1, 2], 4000, 2);
});

test("kommuneOutline: only the chosen parts are joined; the others are reported as left out", () => {
  const info = kommuneParts(chain, "0003");
  const o = kommuneOutline(chain, "0003", [2]);
  assert.deepEqual(o.joined, [2]);
  assert.equal(o.connectors.length, 1);
  assert.deepEqual(ringFaults(o.geometry.coordinates[0]), []);
  assert.equal(o.leftOut.parts, 1);
  assert.equal(o.leftOut.largeParts, 1);
  assert.ok(Math.abs(o.leftOut.areaM2 - info.parts[0].areaM2) < 1);
  assertCoversItsPieces(chain, "0003", [2], 4000, 3);
  // An id the kommune does not have is ignored.
  assert.deepEqual(kommuneOutline(chain, "0003", [7]).joined, []);
});

test("partLabel: number, size and distance to the main piece", () => {
  assert.equal(partLabel({ id: 1, areaM2: 69.6e6, distanceM: 38 }), "Del 1: 69,6 km², 40 m fra hoveddelen");
  assert.equal(partLabel({ id: 2, areaM2: 7.5e6, distanceM: 2740 }), "Del 2: 7,5 km², 2,7 km fra hoveddelen");
  assert.equal(partLabel({ id: 3, areaM2: 21.5e6, distanceM: 44445 }), "Del 3: 21,5 km², 44 km fra hoveddelen");
  assert.equal(partLabel({ id: 4, areaM2: 1.2e6, distanceM: 4 }), "Del 4: 1,2 km², under 10 m fra hoveddelen");
});

test("joinedText: says what was joined on, and nothing when nothing was", () => {
  assert.equal(joinedText(kommuneOutline(synthetic, "0001")), "");
  assert.equal(joinedText({ joined: [1], joinedM2: 69.6e6 }),
    "Med: hoveddelen og 1 del på 69,6 km², koblet på med en stribe på ca. 1 m.");
  assert.equal(joinedText({ joined: [1, 2, 4], joinedM2: 81.4e6 }),
    "Med: hoveddelen og 3 dele på i alt 81,4 km², koblet på med striber på ca. 1 m.");
});

// Rings that meet in a corner. "Hjørne" has an enclave that hangs on the south
// west corner of the kommune by one point (as Ringkøbing-Skjern has in the
// real data); "Nabo" has a part that touches the north east corner of the
// main piece, listed first in the file.
const CORNER_MAIN = rect(10.0, 56.0, 20000, 10000);
const CORNER_HOLE = [1000000, 5600000, 2000, 1000, -1000, 1000]; // (10.00,56.00) (10.02,56.01) (10.01,56.02)
const CORNER_PART = rect(10.2, 56.1, 3000, 3000);
const corners = makeAsset([
  { code: "0004", name: "Hjørne", areaM2: 1, rings: [CORNER_MAIN, CORNER_HOLE] },
  { code: "0005", name: "Nabo", areaM2: 1, rings: [CORNER_PART, CORNER_MAIN] }
]);

test("kommuneOutline: a hole that meets the outer ring in a corner lets go of it, a metre in", () => {
  const o = kommuneOutline(corners, "0004");
  const [outer, hole] = o.geometry.coordinates;
  assert.deepEqual(outer, decodeRing(CORNER_MAIN, Q)); // the kommune's own line is not touched
  assert.deepEqual(polygonFaults(o.geometry.coordinates), []);
  // The corner it shared is replaced by two, each on one of the hole's own
  // edges and under 2 m from where the corner was; the other corners stay.
  const was = decodeRing(CORNER_HOLE, Q);
  assert.equal(hole.length, was.length + 1);
  assert.equal(o.vertexCount, 4 + 4);
  assert.ok(hole.some(p => p[0] === 10.02 && p[1] === 56.01) && hole.some(p => p[0] === 10.01 && p[1] === 56.02));
  const fresh = hole.slice(0, -1).filter(p => !was.some(w => w[0] === p[0] && w[1] === p[1]));
  assert.equal(fresh.length, 2);
  for (const p of fresh) {
    const d = metres(p, [10.0, 56.0]);
    assert.ok(d > 0.5 && d < 2, "moved " + d + " m");
    assert.ok(Math.min(metresToSegment(p, was[0], was[1]), metresToSegment(p, was[2], was[0])) < 0.1, "off the hole's edge: " + p);
  }
  // Still a hole: its middle is not in the outline, and its area is what it
  // was, give or take what a cut corner can cost.
  assert.equal(pointInGeom(10.01, 56.01, o.geometry), false);
  assertSameAreaButForACut(was, hole, 56);
});

test("kommuneOutline: a part that meets the main piece in a corner lets go, and is joined on by a strip", () => {
  const info = kommuneParts(corners, "0005");
  assert.deepEqual(info.main.rings[0], decodeRing(CORNER_MAIN, Q)); // the larger ring is the one that stays
  assert.equal(info.parts.length, 1);
  assert.ok(info.parts[0].distanceM > 0.5 && info.parts[0].distanceM < 2, String(info.parts[0].distanceM));
  const o = kommuneOutline(corners, "0005", [1]);
  assert.deepEqual(o.joined, [1]);
  assert.equal(o.connectors.length, 1);
  assert.deepEqual(polygonFaults(o.geometry.coordinates), []);
  for (const p of decodeRing(CORNER_MAIN, Q).slice(0, -1)) {
    assert.ok(o.geometry.coordinates[0].some(q => q[0] === p[0] && q[1] === p[1]), "main corner kept: " + p);
  }
});

// "Sydøst" has a part south west of the main piece's south east corner. From
// that corner the strip has to open towards the corner before it; opening
// towards the corner after it, the way out and the way back would cross.
const SOUTH_MAIN = rect(10.0, 56.0, 20000, 10000);   // 10.00-10.20 E, 56.00-56.10 N
const SOUTH_PART = rect(10.17, 55.95, 2000, 4000);   // 10.17-10.19 E, 55.95-55.99 N, 5.5 km2
const south = makeAsset([{ code: "0006", name: "Sydøst", areaM2: 1, rings: [SOUTH_MAIN, SOUTH_PART] }]);

test("kommuneOutline: the strip is at the two closest corners, whichever way it has to open", () => {
  const o = kommuneOutline(south, "0006", [1]);
  assert.deepEqual(o.joined, [1]);
  assert.equal(o.connectors.length, 1);
  const c = o.connectors[0];
  assert.ok(metres(c.from, [10.2, 56.0]) < 2, "from " + c.from);
  assert.ok(metres(c.to, [10.19, 55.99]) < 2, "to " + c.to);
  assert.ok(Math.abs(c.lengthM - metres([10.2, 56.0], [10.19, 55.99])) < 3, String(c.lengthM));
  assert.deepEqual(polygonFaults(o.geometry.coordinates), []);
  assert.equal(o.vertexCount, 4 + 4 + 2);
  for (const p of [...decodeRing(SOUTH_MAIN, Q), ...decodeRing(SOUTH_PART, Q)]) {
    assert.ok(o.geometry.coordinates[0].some(q => q[0] === p[0] && q[1] === p[1]), "corner kept: " + p);
  }
  assertCoversItsPieces(south, "0006", [1], 4000, 21);
});

// --- the real asset ---

test("the asset holds the 99 kommuner, each with a usable outline", () => {
  const list = kommuneList(real);
  assert.equal(list.length, 99);
  assert.equal(new Set(list.map(k => k.code)).size, 99);
  assert.deepEqual(list.slice(-3).map(k => k.name), ["Aabenraa", "Aalborg", "Aarhus"]);
  for (const { code, name } of list) {
    const o = kommuneOutline(real, code);
    assert.equal(o.geometry.type, "Polygon", name);
    assert.deepEqual(polygonFaults(o.geometry.coordinates), [], name);
    for (const ring of o.geometry.coordinates) {
      assert.ok(ring.length >= 4, name);
      assert.deepEqual(ring[0], ring[ring.length - 1], name);
      for (const [lon, lat] of ring) {
        assert.ok(lon > 7.5 && lon < 15.5 && lat > 54.4 && lat < 58, name + " " + lon + "," + lat);
      }
    }
  }
});

// The asset's areaM2 is the register's own figure. Within 1 % of it says that
// every ring was decoded and that holes and islands were told apart. The fixed
// 0.02 km2 on top is for Christiansø (0.35 km2 in five islets), where the
// 60 m simplification itself is 4 % of the area.
test("outline plus what is left out is the whole kommune (the asset's own area)", () => {
  for (const f of real.features) {
    const o = kommuneOutline(real, f.code);
    const land = o.areaM2 + o.leftOut.areaM2;
    assert.ok(Math.abs(land - f.areaM2) < 0.01 * f.areaM2 + 20000, f.name + ": " + land + " vs " + f.areaM2);
  }
});

test("Lemvig: the outline is the DAGI ring vertex for vertex, with its enclave as a hole", () => {
  const f = real.features.find(x => x.code === "0665");
  const o = kommuneOutline(real, "0665");
  assert.equal(o.name, "Lemvig");
  const rings = f.rings.map(r => decodeRing(r, real.quantum));
  const longest = rings.reduce((a, b) => (b.length > a.length ? b : a));
  assert.deepEqual(o.geometry.coordinates[0], longest);
  assert.equal(o.geometry.coordinates[0].length, 383); // 382 vertices + the closing one
  assert.equal(o.geometry.coordinates.length, 2);
  assert.equal(o.leftOut.parts, 8);
  assert.equal(o.leftOut.largeParts, 0);
});

test("Guldborgsund: the outline is Falster, and the half on Lolland is reported missing", () => {
  const o = kommuneOutline(real, real.features.find(x => x.name === "Guldborgsund").code);
  assert.ok(o.areaM2 > 500e6 && o.areaM2 < 530e6, String(o.areaM2)); // Falster is 514 km2
  assert.ok(o.leftOut.share > 0.42 && o.leftOut.share < 0.44, String(o.leftOut.share));
  assert.equal(o.leftOut.largeParts, 1);
  assert.match(leftOutText(o),
    /^Ikke med: 20 dele uden for omridset, i alt 388,\d km² \(43 % af kommunen\)\. Den største er 387,\d km²\.$/);
});

// Herning owns 2.4 ha inside Ringkøbing-Skjern that hang on to the rest of
// Herning by one corner, on the border between the two. The asset has that
// ring in both kommuner, and in both it meets the main ring in that corner.
// To Ringkøbing-Skjern it is a hole, to Herning an islet; telling which by a
// point that is on the border itself gave the opposite answer.
test("Herning and Ringkøbing-Skjern: the field on their border is an islet of one and a hole in the other", () => {
  const herning = real.features.find(x => x.name === "Herning");
  const skjern = real.features.find(x => x.name === "Ringkøbing-Skjern");
  const field = decodeRing(herning.rings[1], real.quantum);
  assert.equal(herning.rings.length, 2);
  assert.equal(polygonFaults([decodeRing(herning.rings[0], real.quantum), field]).length, 1); // as the asset has it, they meet
  assert.equal(polygonFaults([decodeRing(skjern.rings[0], real.quantum), decodeRing(skjern.rings[1], real.quantum)]).length, 1);

  const h = kommuneOutline(real, herning.code);
  assert.deepEqual(h.geometry.coordinates, [decodeRing(herning.rings[0], real.quantum)]); // vertex for vertex, no hole
  assert.equal(h.leftOut.parts, 1);
  assert.ok(h.leftOut.areaM2 > 24000 && h.leftOut.areaM2 < 24700, String(h.leftOut.areaM2));

  const s = kommuneOutline(real, skjern.code);
  assert.equal(s.geometry.coordinates.length, 2);
  assert.deepEqual(s.geometry.coordinates[0], decodeRing(skjern.rings[0], real.quantum)); // the kommune's own line is not touched
  assert.deepEqual(polygonFaults(s.geometry.coordinates), []);
  const hole = s.geometry.coordinates[1];
  assert.equal(hole.length, field.length + 1); // one corner became two
  assertSameAreaButForACut(field, hole, 56.13);
  assert.equal(pointInGeom(8.6356, 56.1275, { type: "Polygon", coordinates: [hole] }), true);
  assert.equal(pointInGeom(8.6356, 56.1275, s.geometry), false); // the field is not Ringkøbing-Skjern
  assert.equal(pointInGeom(8.6356, 56.1275, h.geometry), false); // and not in Herning's outline: it is left out
});

test("the kommuner with an enclave or a lake border keep it as a hole", () => {
  const withHoles = kommuneList(real)
    .filter(k => kommuneOutline(real, k.code).geometry.coordinates.length > 1)
    .map(k => k.name).sort();
  assert.deepEqual(withHoles,
    ["Holstebro", "København", "Lemvig", "Ringkøbing-Skjern", "Rudersdal", "Skanderborg", "Slagelse", "Syddjurs"]);
});

test("31 kommuner have parts over 1 km2, and every one of them can be joined into a simple polygon", () => {
  let kommuner = 0, connectors = 0;
  for (const { code, name } of kommuneList(real)) {
    const info = kommuneParts(real, code);
    if (!info.parts.length) continue;
    kommuner++;
    const ids = info.parts.map(p => p.id);
    const o = kommuneOutline(real, code, ids);
    assert.deepEqual(o.joined, ids, name);
    assert.equal(o.connectors.length, ids.length, name);
    connectors += o.connectors.length;
    assert.deepEqual(polygonFaults(o.geometry.coordinates), [], name);
    // Same area as the pieces. Measured in square degrees, where areas add up
    // exactly (geomAreaM2 projects each ring at its own latitude, which is
    // good to 0.01 % and no better). A connector adds its length times its
    // width, 3e-5 degrees at the most, and its two extra corners lie within
    // 5e-7 degrees of the edges they split.
    const pieces = [info.main, ...info.parts].reduce((sum, p) => sum + degrees2(p.rings[0]), 0);
    const strips = o.connectors.reduce((sum, c) => sum + c.lengthM / 59000 * 3e-5 + 1e-7, 0);
    const joinedArea = degrees2(o.geometry.coordinates[0]);
    assert.ok(joinedArea >= pieces - strips && joinedArea <= pieces + strips, name + ": " + joinedArea + " vs " + pieces + " +- " + strips);
    // Every corner of every piece is in the ring, plus two per connector.
    const corners = [info.main, ...info.parts].reduce((n, p) => n + p.rings[0].length - 1, 0);
    assert.equal(o.geometry.coordinates[0].length - 1, corners + 2 * o.connectors.length, name);
    // Only islets are left out.
    assert.equal(o.leftOut.largeParts, 0, name);
    assert.equal(o.leftOut.parts, info.islets.count, name);
  }
  assert.equal(kommuner, 31);
  assert.equal(connectors, 58);
});

// Which two pieces a strip joins, and how far apart their closest corners are.
function closestCornersOf(info, connector) {
  const rings = [info.main, ...info.parts].map(p => p.rings[0]);
  const at = end => rings.findIndex(ring => ring.some(p => metres(p, end) < 3));
  const A = rings[at(connector.from)], B = rings[at(connector.to)];
  let gap = Infinity;
  for (const p of A) for (const q of B) gap = Math.min(gap, metres(p, q));
  return gap;
}

// A strip is where the two pieces it joins are closest, corner to corner. A
// few are a little longer: the closest corners sit on an edge too short to
// split, or the straight line between them runs over a third piece.
test("the strips are at the closest corners of the pieces they join, or nearly", () => {
  let atClosest = 0, longer = 0;
  for (const { code, name } of kommuneList(real)) {
    const info = kommuneParts(real, code);
    if (!info.parts.length) continue;
    const o = kommuneOutline(real, code, info.parts.map(p => p.id));
    for (const c of o.connectors) {
      const gap = closestCornersOf(info, c);
      if (c.lengthM < gap + 1) atClosest++;
      else longer++;
      assert.ok(c.lengthM < 1.35 * gap + 60, name + ": a strip of " + Math.round(c.lengthM) + " m where the corners are " + Math.round(gap) + " m apart");
    }
  }
  assert.equal(atClosest + longer, 58);
  assert.ok(atClosest >= 50, atClosest + " of 58 at the closest corners");
});

test("Svendborg, Vordingborg, Norddjurs and Læsø: the joined outline covers exactly its pieces", () => {
  for (const [name, seed] of [["Svendborg", 11], ["Vordingborg", 12], ["Norddjurs", 13], ["Læsø", 14]]) {
    const code = real.features.find(f => f.name === name).code;
    assertCoversItsPieces(real, code, kommuneParts(real, code).parts.map(p => p.id), 6000, seed);
  }
});

test("Svendborg without its largest part: that part is left out and the rest is joined", () => {
  const code = real.features.find(f => f.name === "Svendborg").code;
  const info = kommuneParts(real, code);
  assert.equal(info.parts.length, 4);
  const o = kommuneOutline(real, code, [2, 3, 4]);
  assert.deepEqual(o.joined, [2, 3, 4]);
  assert.deepEqual(ringFaults(o.geometry.coordinates[0]), []);
  assert.equal(o.leftOut.largeParts, 1);
  assert.ok(Math.abs(o.leftOut.largestM2 - info.parts[0].areaM2) < 1);
  assertCoversItsPieces(real, code, [2, 3, 4], 6000, 15);
});

test("Norddjurs: Anholt is one part, 44 km from the rest", () => {
  const info = kommuneParts(real, real.features.find(f => f.name === "Norddjurs").code);
  assert.equal(info.parts.length, 1);
  assert.ok(info.parts[0].areaM2 > 20e6 && info.parts[0].areaM2 < 23e6, String(info.parts[0].areaM2));
  assert.ok(info.parts[0].distanceM > 43000 && info.parts[0].distanceM < 46000, String(info.parts[0].distanceM));
  assert.equal(partLabel(info.parts[0]), "Del 1: 21,6 km², 44 km fra hoveddelen");
});

test("the credit the data requires is on the editor page and in the README", () => {
  const strip = html => html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
  assert.match(real.credit, /^Indeholder data fra Klimadatastyrelsen, DAGI, .+ CC BY 4\.0/);
  assert.ok(strip(readFileSync(join(ROOT, "edit.html"), "utf8")).includes(real.credit), "edit.html");
  assert.ok(readFileSync(join(ROOT, "README.md"), "utf8").replace(/\s+/g, " ").includes(real.credit), "README.md");
});
