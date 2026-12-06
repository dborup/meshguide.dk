// Tests for lib/region-changes.js: what the editor's polygons amount to as
// changes to regions.json, and what it means to give a polygon a region.
//
//   npm test

import { test } from "node:test";
import assert from "node:assert/strict";
import { assignRegion, dropRegion, regionChanges } from "../lib/region-changes.js";

// A geometry that is told from the others by its number.
const shape = n => ({ type: "Polygon", coordinates: [[[n, 0], [n + 1, 0], [n + 1, 1], [n, 0]]] });

// The editor, as far as regions go: the polygons it holds and the originals
// it has deleted. It applies assignRegion() and dropRegion() the way edit.js
// does.
function editor(regions) {
  const ed = {
    records: Object.entries(regions).map(([key, geometry]) =>
      ({ key, origKey: key, origGeom: JSON.stringify(geometry), geometry })),
    deleted: [],
    of(key) { return ed.records.find(r => r.key === key); },
    give(rec, key) {
      const a = assignRegion(rec, key, ed.records, ed.deleted);
      if (a.replaced) ed.records = ed.records.filter(r => r !== a.replaced);
      if (a.released) { a.released.origKey = undefined; a.released.origGeom = undefined; }
      rec.key = key;
      rec.origKey = a.origKey;
      rec.origGeom = a.origGeom;
      ed.deleted = a.deleted;
      if (!ed.records.includes(rec)) ed.records.push(rec);
      return a;
    },
    draw(geometry, key, source) {
      const rec = { geometry, source };
      ed.give(rec, key);
      return rec;
    },
    remove(rec) {
      ed.deleted = dropRegion(rec, ed.deleted);
      ed.records = ed.records.filter(r => r !== rec);
    },
    changes() { return regionChanges(ed.records, ed.deleted); },
    now() { return Object.fromEntries(ed.records.map(r => [r.key, r.geometry])); }
  };
  return ed;
}

// The changes as "NEW dk-a", "MODIFIED dk-b", "MODIFIED dk-n (was dk-a)",
// "DELETED dk-c", sorted.
function summary(changes) {
  return changes.map(c => c.change + " " + c.region +
    (c.oldRegion && c.oldRegion !== c.region ? " (was " + c.oldRegion + ")" : "")).sort();
}

// What regions.json holds after whoever maintains it has followed the change
// block: removed the deleted keys, replaced the changed entries (removing the
// old key of a renamed one) and added the new ones. Fails when a step cannot
// be followed: a key to remove or replace that is not there, or one to add
// that is.
function applied(regions, changes) {
  const out = { ...regions };
  for (const c of changes.filter(x => x.change === "DELETED")) {
    assert.ok(c.region in out, "deletes " + c.region + ", which is not there");
    delete out[c.region];
  }
  for (const c of changes.filter(x => x.change === "MODIFIED")) {
    assert.ok(c.oldRegion in out, "changes " + c.oldRegion + ", which is not there");
    delete out[c.oldRegion];
    assert.ok(!(c.region in out), "renames to " + c.region + ", which is taken");
    out[c.region] = c.geometry;
  }
  for (const c of changes.filter(x => x.change === "NEW")) {
    assert.ok(!(c.region in out), "adds " + c.region + ", which is there already");
    out[c.region] = c.geometry;
  }
  return out;
}

// Every key the change block mentions, the old key of a renamed entry too.
function mentioned(changes) {
  return changes.flatMap(c => (c.oldRegion && c.oldRegion !== c.region ? [c.region, c.oldRegion] : [c.region]));
}

const START = { "dk-a": shape(1), "dk-b": shape(2), "dk-c": shape(3) };

test("regionChanges: nothing to report for regions that are as they were loaded", () => {
  assert.deepEqual(editor(START).changes(), []);
});

test("regionChanges: a moved corner is a changed entry, with the new geometry", () => {
  const ed = editor(START);
  ed.of("dk-b").geometry = shape(20);
  assert.deepEqual(ed.changes(), [{ change: "MODIFIED", region: "dk-b", oldRegion: "dk-b", geometry: shape(20), source: undefined }]);
});

test("regionChanges: a new polygon with a new key is a new entry and carries its source", () => {
  const ed = editor(START);
  ed.draw(shape(9), "dk-n", "Omrids fra DAGI: X");
  assert.deepEqual(ed.changes(), [{ change: "NEW", region: "dk-n", oldRegion: undefined, geometry: shape(9), source: "Omrids fra DAGI: X" }]);
});

test("regionChanges: a removed region is a deleted key", () => {
  const ed = editor(START);
  ed.remove(ed.of("dk-c"));
  assert.deepEqual(summary(ed.changes()), ["DELETED dk-c"]);
  assert.deepEqual(ed.changes()[0].geometry, shape(3));
});

test("regionChanges: a region given a new key is a renamed entry", () => {
  const ed = editor(START);
  ed.give(ed.of("dk-a"), "dk-n");
  assert.deepEqual(summary(ed.changes()), ["MODIFIED dk-n (was dk-a)"]);
});

test("a new outline given a region that exists replaces it: one changed entry, nothing new", () => {
  const ed = editor(START);
  const old = ed.of("dk-b");
  const a = ed.give({ geometry: shape(9), source: "Omrids fra DAGI: B" }, "dk-b");
  assert.equal(a.replaced, old);
  assert.equal(ed.records.length, 3);
  const changes = ed.changes();
  assert.deepEqual(summary(changes), ["MODIFIED dk-b"]);
  assert.deepEqual(changes[0].geometry, shape(9));
  assert.equal(changes[0].source, "Omrids fra DAGI: B");
  assert.deepEqual(applied(START, changes), { "dk-a": shape(1), "dk-b": shape(9), "dk-c": shape(3) });
});

test("a new outline that is the region's own geometry changes nothing", () => {
  const ed = editor(START);
  ed.draw(shape(2), "dk-b");
  assert.deepEqual(ed.changes(), []);
});

test("replacing the same region twice is still one changed entry", () => {
  const ed = editor(START);
  ed.draw(shape(8), "dk-b");
  ed.draw(shape(9), "dk-b");
  assert.equal(ed.records.length, 3);
  assert.deepEqual(summary(ed.changes()), ["MODIFIED dk-b"]);
  assert.deepEqual(ed.changes()[0].geometry, shape(9));
});

test("a new outline given a region made in this session replaces that one: still one new entry", () => {
  const ed = editor(START);
  ed.draw(shape(8), "dk-n");
  ed.draw(shape(9), "dk-n");
  assert.equal(ed.records.length, 4);
  assert.deepEqual(summary(ed.changes()), ["NEW dk-n"]);
  assert.deepEqual(ed.changes()[0].geometry, shape(9));
});

test("a region moved onto another one replaces it, and its own key is deleted", () => {
  const ed = editor(START);
  const a = ed.give(ed.of("dk-a"), "dk-b");
  assert.equal(a.replaced.origKey, "dk-b");
  assert.equal(ed.records.length, 2);
  const changes = ed.changes();
  assert.deepEqual(summary(changes), ["DELETED dk-a", "MODIFIED dk-b"]);
  assert.deepEqual(applied(START, changes), { "dk-b": shape(1), "dk-c": shape(3) });
});

test("removing an outline that replaced a region deletes that region", () => {
  const ed = editor(START);
  const fresh = ed.draw(shape(9), "dk-b");
  ed.remove(fresh);
  assert.deepEqual(summary(ed.changes()), ["DELETED dk-b"]);
  assert.deepEqual(ed.changes()[0].geometry, shape(2)); // the region as it was loaded
});

test("a new outline given a region that was removed brings it back as a changed entry", () => {
  const ed = editor(START);
  ed.remove(ed.of("dk-c"));
  ed.draw(shape(9), "dk-c");
  assert.deepEqual(summary(ed.changes()), ["MODIFIED dk-c"]);
  assert.deepEqual(ed.deleted, []);
});

test("a new outline given the old key of a renamed region takes that entry; the renamed one becomes new", () => {
  const ed = editor(START);
  const renamed = ed.of("dk-a");
  ed.give(renamed, "dk-n");
  const a = ed.give({ geometry: shape(9) }, "dk-a");
  assert.equal(a.released, renamed);
  assert.equal(a.replaced, null);
  const changes = ed.changes();
  assert.deepEqual(summary(changes), ["MODIFIED dk-a", "NEW dk-n"]);
  assert.deepEqual(applied(START, changes), { "dk-a": shape(9), "dk-b": shape(2), "dk-c": shape(3), "dk-n": shape(1) });
});

test("a new outline given the new key of a renamed region is that renamed region", () => {
  const ed = editor(START);
  ed.give(ed.of("dk-a"), "dk-n");
  ed.draw(shape(9), "dk-n");
  assert.deepEqual(summary(ed.changes()), ["MODIFIED dk-n (was dk-a)"]);
  assert.deepEqual(applied(START, ed.changes()), { "dk-b": shape(2), "dk-c": shape(3), "dk-n": shape(9) });
});

test("a region moved onto a renamed one keeps its own entry, and the renamed one's key is deleted", () => {
  const ed = editor(START);
  ed.give(ed.of("dk-a"), "dk-n");
  ed.give(ed.of("dk-b"), "dk-n");
  const changes = ed.changes();
  assert.deepEqual(summary(changes), ["DELETED dk-a", "MODIFIED dk-n (was dk-b)"]);
  assert.deepEqual(applied(START, changes), { "dk-c": shape(3), "dk-n": shape(2) });
});

test("moving a region onto another and back again leaves it as it was, and the other one deleted", () => {
  const ed = editor(START);
  const a = ed.of("dk-a");
  ed.give(a, "dk-b");
  ed.give(a, "dk-a");
  const changes = ed.changes();
  assert.deepEqual(summary(changes), ["DELETED dk-b"]);
  assert.deepEqual(applied(START, changes), { "dk-a": shape(1), "dk-c": shape(3) });
});

test("giving a polygon the region it already is changes nothing", () => {
  const ed = editor(START);
  const a = ed.give(ed.of("dk-a"), "dk-a");
  assert.equal(a.replaced, null);
  assert.equal(a.released, null);
  assert.deepEqual(ed.changes(), []);
});

test("assignRegion and dropRegion leave what they are given untouched", () => {
  const ed = editor(START);
  const records = ed.records.map(r => ({ ...r })), deleted = [{ region: "dk-x", geometry: shape(7) }];
  const before = JSON.stringify([records, deleted]);
  assignRegion(records[0], "dk-b", records, deleted);
  assignRegion({ geometry: shape(9) }, "dk-x", records, deleted);
  dropRegion(records[1], deleted);
  assert.equal(JSON.stringify([records, deleted]), before);
});

// Whatever is done in the editor, in whatever order: no two polygons have the
// same key, the change block mentions no key twice, and following it turns
// regions.json into exactly what the editor shows.
test("any sequence of drawing, moving, reshaping and removing gives a change block that can be followed", () => {
  let seed = 20261206;
  const rnd = n => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % n; };
  const keys = [...Object.keys(START), "dk-n1", "dk-n2", "dk-n3"];
  let next = 100, steps = 0;
  for (let run = 0; run < 400; run++) {
    const ed = editor(START), log = [];
    for (let step = 0; step < 20; step++) {
      const op = rnd(6), rec = ed.records.length ? ed.records[rnd(ed.records.length)] : null;
      if (op < 2 || !rec) { const key = keys[rnd(keys.length)]; ed.draw(shape(next++), key); log.push("draw " + key); }
      else if (op < 4) { const key = keys[rnd(keys.length)]; log.push("move " + rec.key + " to " + key); ed.give(rec, key); }
      else if (op === 4) { log.push("reshape " + rec.key); rec.geometry = shape(next++); }
      else { log.push("remove " + rec.key); ed.remove(rec); }
      const where = "run " + run + ": " + log.join(", ");
      const now = ed.now(), changes = ed.changes();
      assert.equal(Object.keys(now).length, ed.records.length, "two polygons with one key after " + where);
      const said = mentioned(changes);
      assert.equal(new Set(said).size, said.length, "a key mentioned twice (" + summary(changes).join("; ") + ") after " + where);
      assert.deepEqual(applied(START, changes), now, where);
      steps++;
    }
  }
  assert.equal(steps, 8000);
});
