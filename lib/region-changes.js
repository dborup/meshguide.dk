// region-changes.js - what the editor's polygons amount to as changes to
// regions.json, and what it means to give a polygon a region.
//
// Pure functions only, like scopes.js: no DOM, no fetch, no Node APIs.
//
// regions.json has one entry per key, and an entry has one Polygon. The
// editor holds one record per polygon:
//
//   { key, origKey, origGeom, geometry, source }
//
// `key` is the region the polygon is now. origKey and origGeom say which
// entry of regions.json it stands for and what that entry's geometry was when
// it was loaded (as a JSON string); a polygon made in this session has
// neither. `deleted` is the list of entries that have no polygon any more:
// [{ region, geometry }].
//
// Two things are kept true, so that the change block can be followed line by
// line: no two polygons have the same key, and a polygon whose key is an
// entry of regions.json stands for that entry.

// What it means to give the polygon `rec` the region `key`:
//
//   { replaced, released, origKey, origGeom, deleted }
//
// `replaced` is the polygon that is that region now and has to leave the
// editor (or null): a region has one outline, so the new one takes its place.
// origKey and origGeom are what `rec` stands for from now on, and `deleted`
// is the new list of deleted entries. `released` is a polygon that has to
// give up its origKey and origGeom (or null). Nothing given is changed.
//
// - If `key` is an entry of regions.json, `rec` stands for it from now on. It
//   takes the entry over from whoever has it: the polygon it replaces, the
//   list of deleted entries, or a polygon that was given another key earlier
//   (`released`: that one is a new region from now on).
// - Otherwise `rec` goes on standing for what it did. If that is nothing, it
//   takes over what the polygon it replaces stood for: the new outline of a
//   renamed region is still that renamed region.
// - An entry that is left without a polygon is deleted: the one `rec` stood
//   for before, and the one the replaced polygon stood for, unless `rec`
//   took it over.
export function assignRegion(rec, key, records, deleted) {
  const replaced = records.find(r => r !== rec && r.key === key) || null;
  const out = { replaced, released: null, origKey: rec.origKey, origGeom: rec.origGeom, deleted };
  const orphan = r => { out.deleted = [...out.deleted, { region: r.origKey, geometry: JSON.parse(r.origGeom) }]; };

  const holder = records.find(r => r !== rec && r.origKey === key) || null;
  const gone = deleted.find(d => d.region === key) || null;
  if (rec.origKey !== key && (holder || gone)) {
    if (rec.origKey) orphan(rec);
    out.origKey = key;
    out.origGeom = holder ? holder.origGeom : JSON.stringify(gone.geometry);
    out.deleted = out.deleted.filter(d => d !== gone);
    if (holder && holder !== replaced) out.released = holder;
  } else if (replaced && replaced.origKey && !rec.origKey) {
    out.origKey = replaced.origKey;
    out.origGeom = replaced.origGeom;
  }
  if (replaced && replaced.origKey && replaced.origKey !== out.origKey) orphan(replaced);
  return out;
}

// The list of deleted entries once the polygon `rec` is removed.
export function dropRegion(rec, deleted) {
  return rec.origKey ? [...deleted, { region: rec.origKey, geometry: JSON.parse(rec.origGeom) }] : deleted;
}

// The changes to regions.json, one per entry:
//   [{ change: "NEW" | "MODIFIED" | "DELETED", region, oldRegion, geometry, source }]
export function regionChanges(records, deleted) {
  const changes = [];
  for (const r of records) {
    if (!r.key) continue;
    if (!r.origKey) {
      changes.push({ change: "NEW", region: r.key, oldRegion: undefined, geometry: r.geometry, source: r.source });
    } else if (r.origKey !== r.key || r.origGeom !== JSON.stringify(r.geometry)) {
      changes.push({ change: "MODIFIED", region: r.key, oldRegion: r.origKey, geometry: r.geometry, source: r.source });
    }
  }
  for (const d of deleted) {
    changes.push({ change: "DELETED", region: d.region, oldRegion: undefined, geometry: d.geometry, source: undefined });
  }
  return changes;
}
