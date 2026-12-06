// Tests for lib/dagi.js: the kommune outlines the editor offers as a starting
// point for a region, read from the DAGI asset in dagi/dagi-kommune.json.
//
//   npm test

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  checkAsset, decodeRing, kommuneList, kommuneOutline, leftOutText, sourceNote
} from "../lib/dagi.js";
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
    "Ikke med: 8 små dele uden for hovedomridset, typisk småøer (under 0,1 km² i alt).");
  assert.equal(leftOutText({ leftOut: { ...leftOut, parts: 1, areaM2: 420000 } }),
    "Ikke med: 1 lille del uden for hovedomridset, typisk en småø (0,4 km² i alt).");
});

test("leftOutText: a large part is named with its size and its share of the kommune", () => {
  const leftOut = { parts: 20, largeParts: 1, areaM2: 385.4e6, largestM2: 385.1e6, share: 0.431 };
  assert.equal(leftOutText({ leftOut }),
    "Ikke med: 20 dele uden for hovedomridset, i alt 385,4 km² (43 % af kommunen). " +
    "Den største er 385,1 km². Skal de høre til regionen, må du udvide omridset ud over dem.");
  assert.equal(leftOutText({ leftOut: { parts: 1, largeParts: 1, areaM2: 3.4e6, largestM2: 3.4e6, share: 0.006 } }),
    "Ikke med: 1 del uden for hovedomridset på 3,4 km² (under 1 % af kommunen). " +
    "Skal den høre til regionen, må du udvide omridset ud over den.");
});

test("sourceNote: names the kommune and carries the credit", () => {
  assert.equal(sourceNote({ code: "0665", name: "Lemvig" }, "Indeholder data fra X"),
    "Omrids fra DAGI: Lemvig (kommunekode 0665). Indeholder data fra X");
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
    /^Ikke med: 20 dele uden for hovedomridset, i alt 388,\d km² \(43 % af kommunen\)\. Den største er 387,\d km²\./);
});

test("the kommuner with an enclave or a lake border keep it as a hole", () => {
  const withHoles = kommuneList(real)
    .filter(k => kommuneOutline(real, k.code).geometry.coordinates.length > 1)
    .map(k => k.name).sort();
  assert.deepEqual(withHoles,
    ["Herning", "Holstebro", "København", "Lemvig", "Rudersdal", "Skanderborg", "Slagelse", "Syddjurs"]);
});

test("the credit the data requires is on the editor page and in the README", () => {
  const strip = html => html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
  assert.match(real.credit, /^Indeholder data fra Klimadatastyrelsen, DAGI, .+ CC BY 4\.0/);
  assert.ok(strip(readFileSync(join(ROOT, "edit.html"), "utf8")).includes(real.credit), "edit.html");
  assert.ok(readFileSync(join(ROOT, "README.md"), "utf8").replace(/\s+/g, " ").includes(real.credit), "README.md");
});
