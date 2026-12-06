// Tests for lib/region-info.js: what the map says about the regions at a point
// (their names: the regions smallest first, then the postal code) and the
// order the region outlines are drawn in.
//
//   npm test
//
// The expected orders were worked out by hand from the areas of the polygons in
// regions.json and postnumre/. If a polygon is redrawn so that two regions swap
// size, update the fixtures here in the same commit.

import { test } from "node:test";
import assert from "node:assert/strict";
import { buildDataset, scopesForPoint } from "../lib/scopes.js";
import { geomAreaM2, hitDetails, regionsLargestFirst } from "../lib/region-info.js";
import { loadData } from "./data.js";

const { regions, postnumreFiles } = loadData();
const ds = buildDataset(regions, postnumreFiles);

const square = (lon, lat, size) => [[lon, lat], [lon + size, lat], [lon + size, lat + size], [lon, lat + size], [lon, lat]];

test("geomAreaM2: a 0.1 degree square at 56 N is about 69.2 km2", () => {
  const area = geomAreaM2({ type: "Polygon", coordinates: [square(10, 56, 0.1)] });
  assert.ok(Math.abs(area / 1e6 - 69.2) < 0.7, "got " + area / 1e6 + " km2");
});

test("geomAreaM2: a hole is subtracted, the parts of a MultiPolygon are added", () => {
  const outer = geomAreaM2({ type: "Polygon", coordinates: [square(10, 56, 0.1)] });
  const hole = geomAreaM2({ type: "Polygon", coordinates: [square(10.02, 56.02, 0.05)] });
  const withHole = geomAreaM2({ type: "Polygon", coordinates: [square(10, 56, 0.1), square(10.02, 56.02, 0.05)] });
  assert.ok(Math.abs(withHole - (outer - hole)) < 1, "hole not subtracted");
  const two = geomAreaM2({ type: "MultiPolygon", coordinates: [[square(10, 56, 0.1)], [square(11, 56, 0.1)]] });
  assert.ok(Math.abs(two - 2 * outer) < 1, "parts not added");
});

test("geomAreaM2: the winding order does not matter, and no geometry is 0", () => {
  const ring = square(10, 56, 0.1);
  const a = geomAreaM2({ type: "Polygon", coordinates: [ring] });
  const b = geomAreaM2({ type: "Polygon", coordinates: [[...ring].reverse()] });
  assert.equal(a, b);
  assert.equal(geomAreaM2(null), 0);
  assert.equal(geomAreaM2({ type: "Point", coordinates: [10, 56] }), 0);
  assert.equal(geomAreaM2({ type: "Polygon", coordinates: [] }), 0);
});

const POINTS = [
  {
    name: "Aarhus - the town region comes first, Jylland last",
    lat: 56.1629, lon: 10.2039,
    expect: [["dk-aarhus", "Århus", "region"], ["dk-oj", "Østjylland", "region"], ["dk-mj", "Midtjylland", "region"], ["dk-jylland", "Jylland", "region"]]
  },
  {
    name: "Odense centre - the named regions first, then the postal code with a readable name",
    lat: 55.3959, lon: 10.3883,
    expect: [["dk-fyn-odense", "Odense", "region"], ["dk-fyn", "Fyn", "region"], ["dk5000", "Postnummer 5000", "postnummer"]]
  },
  {
    name: "Copenhagen - four overlapping regions, the city first",
    lat: 55.6760916, lon: 12.568838,
    expect: [["dk-kbh", "København", "region"], ["dk-sjl", "Sjælland", "region"], ["oresund", "Øresund", "region"], ["se12", "SydSvergie", "region"]]
  }
];

for (const p of POINTS) {
  test("hitDetails: " + p.name, () => {
    const res = scopesForPoint(ds, p.lat, p.lon);
    const details = hitDetails(ds, res.hits);
    assert.deepEqual(details.map(d => [d.key, d.name, d.kind]), p.expect);
    const named = details.filter(d => d.kind === "region");
    for (let i = 1; i < named.length; i++) assert.ok(named[i - 1].areaM2 <= named[i].areaM2, "regions not smallest first");
    for (const d of details) assert.ok(d.areaM2 > 0, d.key + " has no area");
  });
}

test("hitDetails: no hits gives an empty list, an unknown key is left out", () => {
  assert.deepEqual(hitDetails(ds, []), []);
  assert.deepEqual(hitDetails(ds, ["no-such-region"]), []);
  assert.deepEqual(hitDetails(ds, ["no-such-region", "dk-aarhus"]).map(d => d.key), ["dk-aarhus"]);
});

test("hitDetails: a region without a name is shown by its key, equal areas keep a fixed order", () => {
  const geometry = { type: "Polygon", coordinates: [square(10, 56, 0.1)] };
  const small = buildDataset({ "b-region": { geometry }, "a-region": { name: "", geometry }, "named": { name: "Navn", geometry } }, []);
  assert.deepEqual(hitDetails(small, ["named", "b-region", "a-region"]).map(d => [d.key, d.name]),
    [["a-region", "a-region"], ["b-region", "b-region"], ["named", "Navn"]]);
});

test("regionsLargestFirst: every region with a geometry once, largest first", () => {
  const list = regionsLargestFirst(ds);
  const withGeometry = Object.keys(regions).filter(k => regions[k] && regions[k].geometry);
  assert.deepEqual(list.map(r => r.key).sort(), withGeometry.sort());
  for (let i = 1; i < list.length; i++) assert.ok(list[i - 1].areaM2 >= list[i].areaM2, "not largest first");
  assert.equal(list[0].key, "se12");
  assert.equal(list[1].key, "dk-jylland");
  assert.equal(list[list.length - 1].key, "risskov");
  const aarhus = list.find(r => r.key === "dk-aarhus");
  assert.equal(aarhus.name, "Århus");
  assert.equal(aarhus.geometry, regions["dk-aarhus"].geometry);
});

test("regionsLargestFirst: postal codes are not drawn as outlines", () => {
  assert.ok(!regionsLargestFirst(ds).some(r => /^dk\d{4}$/.test(r.key)));
});
