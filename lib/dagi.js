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
// left out. The other pieces of 1 km2 and more (kommuneParts() lists them) can
// be joined on: each is tied to the nearest piece already in the outline by a
// strip about a metre wide, so the result is still one ring. A strip and not a
// line without width, because a ring that runs out and back along the same
// line touches itself, and the editor's drawing tool (Leaflet-Geoman) then
// refuses to move its corners. For the same reason two rings of a kommune
// that meet in a corner are parted (see detach()): the smaller one gives up
// that corner, a metre in. Nothing else is moved.

import { geomAreaM2 } from "./region-info.js";
import { pointInGeom, M_PER_DEG } from "./scopes.js";

export const DAGI_FORMAT = "corescope-dagi/1";
// A piece of this size can be joined on and is named by its size; below it,
// it is an islet.
export const LARGE_PART_M2 = 1e6;

// Joining works in tenths of a quantum (1e-6 degrees, what regions.json
// stores), so the two extra corners of a strip can lie on the edge they split
// to within 5 cm, and every crossing test is exact integer arithmetic.
const SUB = 10;
const STRIP = 15;      // how far along an edge a new corner is put: 1.5 quanta, 1 to 1.7 m
const MAX_TRIES = 200; // corner pairs tried between two pieces before giving up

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

// One ring of the asset in whole quanta, open: [[x, y], ...].
function decodeQuanta(flat) {
  const pts = [];
  let x = 0, y = 0;
  for (let i = 0; i + 1 < flat.length; i += 2) {
    x += flat[i];
    y += flat[i + 1];
    pts.push([x, y]);
  }
  return pts;
}

// Integer points as a closed GeoJSON ring. Dividing by the scale (not
// multiplying by the quantum) gives the same number the decimal text would:
// 8.12345, not 8.123450000000002.
function closedDegrees(pts, scale) {
  const ring = pts.map(p => [p[0] / scale, p[1] / scale]);
  if (ring.length) ring.push([ring[0][0], ring[0][1]]);
  return ring;
}

// One ring of the asset as a closed GeoJSON ring, [[lon, lat], ...].
export function decodeRing(flat, quantum) {
  return closedDegrees(decodeQuanta(flat), Math.round(1 / quantum));
}

// The kommuner as [{ code, name }] in Danish alphabetical order (Aabenraa,
// Aalborg and Aarhus last, as Danish lists have them).
export function kommuneList(asset) {
  const order = new Intl.Collator("da");
  return asset.features
    .map(f => ({ code: f.code, name: f.name }))
    .sort((a, b) => order.compare(a.name, b.name));
}

// --- exact geometry on whole numbers -----------------------------------------

const turn = (a, b, c) => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
const same = (a, b) => a[0] === b[0] && a[1] === b[1];
// Is c, known to be on the line through a and b, on the segment a-b?
const onSegment = (a, b, c) => Math.min(a[0], b[0]) <= c[0] && c[0] <= Math.max(a[0], b[0]) &&
  Math.min(a[1], b[1]) <= c[1] && c[1] <= Math.max(a[1], b[1]);

// Do the segments p-q and r-s get in each other's way? They do when they
// cross, when an end of one lies on the other, or when they are the same
// segment. Two segments that only share an end do not: that is how the edges
// of a ring meet. Exact, the points being integers.
function clash(p, q, r, s) {
  if ((same(p, r) && same(q, s)) || (same(p, s) && same(q, r))) return true;
  const o1 = turn(p, q, r), o2 = turn(p, q, s), o3 = turn(r, s, p), o4 = turn(r, s, q);
  if (o1 * o2 < 0 && o3 * o4 < 0) return true;
  if (o1 === 0 && onSegment(p, q, r) && !same(r, p) && !same(r, q)) return true;
  if (o2 === 0 && onSegment(p, q, s) && !same(s, p) && !same(s, q)) return true;
  if (o3 === 0 && onSegment(r, s, p) && !same(p, r) && !same(p, s)) return true;
  if (o4 === 0 && onSegment(r, s, q) && !same(q, r) && !same(q, s)) return true;
  return false;
}

// Twice the signed area of an open ring: positive when it runs counter-clockwise.
function signedArea2(ring) {
  let sum = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    sum += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  }
  return sum;
}

// The point `dist` units from `p` along the edge towards `next`; null when
// the edge is too short to be split at both ends (under 4 quanta for STRIP).
function stepAlong(p, next, dist = STRIP) {
  const vx = next[0] - p[0], vy = next[1] - p[1], len = Math.hypot(vx, vy);
  if (len < 2 * dist + SUB) return null;
  return [p[0] + Math.round(vx / len * dist), p[1] + Math.round(vy / len * dist)];
}

// Rings of the asset can meet in a corner: Herning owns a field inside
// Ringkøbing-Skjern that hangs on to the rest of Herning by one point, so
// that ring meets the main ring of both. Where two rings share a corner, the
// one that encloses less lets go: that corner is cut off, STRIP units in
// along its own two edges (further in if that is not clear of everything
// else). Takes and returns open rings in 1e-6 degrees; a corner that cannot
// be cut cleanly is left as it is.
function detach(rings) {
  const at = new Map(); // "x,y" -> where that corner is: [{ r, i }]
  rings.forEach((ring, r) => ring.forEach((p, i) => {
    const key = p[0] + "," + p[1];
    if (!at.has(key)) at.set(key, []);
    at.get(key).push({ r, i });
  }));
  const size = rings.map(ring => Math.abs(signedArea2(ring)));
  const cuts = new Map(); // ring index -> Map(corner index -> the two corners that replace it)
  for (const where of at.values()) {
    if (where.length < 2) continue;
    const stays = where.reduce((a, b) => (size[b.r] > size[a.r] ? b : a));
    for (const w of where) {
      const cut = w === stays ? null : cutCorner(rings, w.r, w.i);
      if (!cut) continue;
      if (!cuts.has(w.r)) cuts.set(w.r, new Map());
      cuts.get(w.r).set(w.i, cut);
    }
  }
  return rings.map((ring, r) => (cuts.has(r) ? ring.flatMap((p, i) => cuts.get(r).get(i) || [p]) : ring));
}

// The two corners to put in place of corner i of rings[r]: one on the edge
// from the corner before it, one on the edge to the corner after it. null
// when the cut would get in the way of another edge.
function cutCorner(rings, r, i) {
  const ring = rings[r], n = ring.length, before = (i - 1 + n) % n;
  const prev = ring[before], corner = ring[i], next = ring[(i + 1) % n];
  for (const dist of [STRIP, 2 * STRIP, 4 * STRIP]) {
    const p1 = stepAlong(corner, prev, dist), p2 = stepAlong(corner, next, dist);
    if (!p1 || !p2) continue;
    const fresh = [[prev, p1], [p1, p2], [p2, next]];
    const clear = rings.every((other, o) => other.every((p, k) =>
      (o === r && (k === i || k === before)) || // the two edges the cut replaces
      fresh.every(e => !clash(e[0], e[1], p, other[(k + 1) % other.length]))));
    if (clear) return [p1, p2];
  }
  return null;
}


// --- the pieces of a kommune ---------------------------------------------------

// The pieces of a kommune, largest first:
//   [{ rings: [outer, ...holes], fine: [outer, ...holes], areaM2 }]
// (`rings` closed and in degrees, `fine` the same rings open and in whole
// numbers of 1e-6 degrees). The rings never cross and, once detached, never
// meet, so a ring lies inside another when its first vertex does (a vertex
// on the other ring would be a toss-up, which is one more reason to detach
// first); a ring inside an even number of others is the outer ring of a
// piece, and one inside an odd number is a hole in the ring one level up.
function pieces(feature, quantum) {
  const scale = Math.round(1 / quantum) * SUB;
  const all = detach(feature.rings.map(decodeQuanta).filter(q => q.length >= 3)
    .map(q => q.map(p => [p[0] * SUB, p[1] * SUB])))
    .map(q => ({ q, ring: closedDegrees(q, scale) }));
  const within = all.map((r, i) => all.map((other, j) =>
    j !== i && pointInGeom(r.ring[0][0], r.ring[0][1], { type: "Polygon", coordinates: [other.ring] })));
  const depth = within.map(row => row.filter(Boolean).length);
  const pieceOf = new Map();
  all.forEach((r, i) => {
    if (depth[i] % 2 === 0) pieceOf.set(i, { rings: [r.ring], fine: [r.q], areaM2: 0 });
  });
  all.forEach((r, i) => {
    if (depth[i] % 2 === 0) return;
    const outer = within[i].findIndex((isIn, j) => isIn && depth[j] === depth[i] - 1);
    if (pieceOf.has(outer)) {
      pieceOf.get(outer).rings.push(r.ring);
      pieceOf.get(outer).fine.push(r.q);
    }
  });
  const out = [...pieceOf.values()];
  for (const p of out) p.areaM2 = geomAreaM2({ type: "Polygon", coordinates: p.rings });
  return out.sort((a, b) => b.areaM2 - a.areaM2);
}

// The pieces of the kommune with `code`, split the way the picker shows them:
// [main, large (>= 1 km2, largest first), small]; null for an unknown code.
function sortedPieces(asset, code) {
  const feature = code ? asset.features.find(f => f.code === code) : null;
  if (!feature) return null;
  const [main, ...rest] = pieces(feature, asset.quantum);
  if (!main) return null;
  return {
    feature,
    main,
    large: rest.filter(p => p.areaM2 >= LARGE_PART_M2),
    small: rest.filter(p => p.areaM2 < LARGE_PART_M2)
  };
}

// Metres between two integer points `unit` degrees apart per step.
function metresBetween(p, q, unit) {
  const sy = M_PER_DEG * unit;
  const sx = sy * Math.cos((p[1] + q[1]) / 2 * unit * Math.PI / 180);
  return Math.hypot((p[0] - q[0]) * sx, (p[1] - q[1]) * sy);
}

// The two corners, one on each ring, that are closest to each other:
// { i, j } (-1 when none is left). `kx` is cos(latitude), `skip(i, j)` leaves
// a pair out.
function closestCorners(A, B, kx, skip) {
  let bi = -1, bj = -1, best = Infinity;
  for (let i = 0; i < A.length; i++) {
    for (let j = 0; j < B.length; j++) {
      const dx = (A[i][0] - B[j][0]) * kx, dy = A[i][1] - B[j][1], d = dx * dx + dy * dy;
      if (d < best && !(skip && skip(i, j))) { best = d; bi = i; bj = j; }
    }
  }
  return { i: bi, j: bj };
}

function cosMidLat(ring, unit) {
  let lo = Infinity, hi = -Infinity;
  for (const p of ring) { if (p[1] < lo) lo = p[1]; if (p[1] > hi) hi = p[1]; }
  return Math.cos((lo + hi) / 2 * unit * Math.PI / 180);
}

// What a kommune consists of, for the picker:
//
//   { code, name,
//     main:   { areaM2, rings },
//     parts:  [{ id, areaM2, distanceM, rings }],
//     islets: { count, areaM2 } }
//
// `main` is the largest piece. `parts` are the other pieces of 1 km2 and
// more, largest first and numbered from 1; distanceM is from the main piece,
// corner to nearest corner. `rings` are GeoJSON Polygon coordinates. The
// islets are the pieces under 1 km2, which are never joined on. null for a
// code the asset does not have.
export function kommuneParts(asset, code) {
  const s = sortedPieces(asset, code);
  if (!s) return null;
  const unit = asset.quantum / SUB;
  const mainRing = s.main.fine[0], kx = cosMidLat(mainRing, unit);
  return {
    code: s.feature.code,
    name: s.feature.name,
    main: { areaM2: s.main.areaM2, rings: s.main.rings },
    parts: s.large.map((p, k) => {
      const near = closestCorners(mainRing, p.fine[0], kx);
      return {
        id: k + 1,
        areaM2: p.areaM2,
        distanceM: metresBetween(mainRing[near.i], p.fine[0][near.j], unit),
        rings: p.rings
      };
    }),
    islets: { count: s.small.length, areaM2: s.small.reduce((sum, p) => sum + p.areaM2, 0) }
  };
}

// --- joining pieces into one ring -------------------------------------------

// Joins list[0] (the main piece) and the other pieces of `list` into one
// ring. Each piece is tied to the nearest piece already in (Prim's algorithm
// on the closest corners) by a strip between a corner of each. At either end
// the strip has a mouth: the corner and a second point STRIP units along one
// of the corner's two edges. The ring leaves the first piece at one point of
// its mouth, goes all the way round the new piece from one point of that
// mouth to the other, and comes back to the other point of the first:
//
//      ... a --------------- b ...          a2 is on the edge from a to the
//      ... a2 -------------- b2 ...         next corner, b2 on the edge to b
//                                           from the corner before it
//
// A mouth can open along the edge after its corner or along the edge before
// it. Which of the two it has to be depends on where the other piece lies
// (with the wrong one, the way out and the way back would cross), so all four
// combinations are tried.
//
// Every corner of every piece is kept and no edge is moved by more than 5 cm
// (the second points are rounded to the 1e-6 degree grid). The pair of
// corners is the closest pair whose strip gets in the way of nothing - no
// edge of any piece in the list, no hole, no earlier strip - so the ring is a
// simple polygon. A piece that cannot be reached that way is left out.
//
// Returns { rings, joined, connectors }: the Polygon coordinates, the indexes
// into `list` of the pieces that were joined on, in the order they were, and
// one { from, to, lengthM } per strip (the way out, in degrees).
function joinPieces(list, quantum) {
  const unit = quantum / SUB, scale = Math.round(1 / quantum) * SUB;
  const direction = Math.sign(signedArea2(list[0].fine[0]));
  // The outer rings, all running the way the main ring does.
  const outer = list.map(p => (Math.sign(signedArea2(p.fine[0])) === direction ? p.fine[0] : [...p.fine[0]].reverse()));
  const kx = cosMidLat(outer[0], unit);

  // Every edge the outline has so far. edgeFrom[k][i] is the edge of piece k
  // that starts at its corner i.
  const edges = [];
  const edgeFrom = outer.map(ring => ring.map((p, i) => {
    const e = { p, q: ring[(i + 1) % ring.length], live: true };
    edges.push(e);
    return e;
  }));
  for (const piece of list) {
    for (const hole of piece.fine.slice(1)) {
      hole.forEach((p, i) => edges.push({ p, q: hole[(i + 1) % hole.length], live: true }));
    }
  }
  const used = outer.map(() => new Set());   // corners a strip starts or ends at, and their split edges' far ends
  const leaves = outer.map(() => new Map()); // corner index -> the strip that leaves the piece there

  // The mouths a strip can have at corner i of piece k: { lo, hi, far, old,
  // split }. lo and hi are its two points in the order the ring runs, `old`
  // is the edge it splits, `split` what is left of that edge, and `far` the
  // corner at the other end of it.
  function mouths(k, i) {
    const ring = outer[k], n = ring.length, corner = ring[i], out = [];
    const after = (i + 1) % n, before = (i - 1 + n) % n;
    if (!used[k].has(after)) {
      const extra = stepAlong(corner, ring[after]);
      if (extra) out.push({ lo: corner, hi: extra, far: after, old: edgeFrom[k][i], split: [extra, ring[after]] });
    }
    if (!used[k].has(before)) {
      const extra = stepAlong(corner, ring[before]);
      if (extra) out.push({ lo: extra, hi: corner, far: before, old: edgeFrom[k][before], split: [ring[before], extra] });
    }
    return out;
  }

  // The strip from corner i of piece x to corner j of piece y, or null when
  // every way of making it gets in the way of something.
  function strip(x, i, y, j) {
    for (const from of mouths(x, i)) {
      for (const to of mouths(y, j).reverse()) {
        // Out from the first piece and back to it, and what is left of the
        // two edges that were split.
        const fresh = [[from.lo, to.hi], [to.lo, from.hi], from.split, to.split];
        const clear = fresh.every((e, u) =>
          fresh.every((f, v) => v <= u || !clash(e[0], e[1], f[0], f[1])) &&
          edges.every(old => !old.live || old === from.old || old === to.old || !clash(e[0], e[1], old.p, old.q)));
        if (clear) return { x, i, y, j, from, to, fresh };
      }
    }
    return null;
  }

  // The shortest usable strip between two pieces.
  function shortestStrip(x, y) {
    const width = outer[y].length, rejected = new Set();
    const skip = (i, j) => used[x].has(i) || used[y].has(j) || rejected.has(i * width + j);
    for (let tries = 0; tries < MAX_TRIES; tries++) {
      const near = closestCorners(outer[x], outer[y], kx, skip);
      if (near.i < 0) return null;
      const s = strip(x, near.i, y, near.j);
      if (s) return s;
      rejected.add(near.i * width + near.j);
    }
    return null;
  }

  const gaps = new Map(); // "x:y" -> squared distance between the closest corners
  function gap(x, y) {
    const key = x + ":" + y;
    if (!gaps.has(key)) {
      const near = closestCorners(outer[x], outer[y], kx);
      const dx = (outer[x][near.i][0] - outer[y][near.j][0]) * kx, dy = outer[x][near.i][1] - outer[y][near.j][1];
      gaps.set(key, dx * dx + dy * dy);
    }
    return gaps.get(key);
  }

  const inside = [0], waiting = new Set(list.map((p, k) => k).slice(1)), hopeless = new Set();
  const connectors = [];
  for (;;) {
    let best = null;
    for (const x of inside) {
      for (const y of waiting) {
        if (hopeless.has(x + ":" + y)) continue;
        const d = gap(x, y);
        if (!best || d < best.d) best = { x, y, d };
      }
    }
    if (!best) break;
    const s = shortestStrip(best.x, best.y);
    if (!s) { hopeless.add(best.x + ":" + best.y); continue; }
    s.from.old.live = false;
    s.to.old.live = false;
    for (const [p, q] of s.fresh) edges.push({ p, q, live: true });
    used[s.x].add(s.i).add(s.from.far);
    used[s.y].add(s.j).add(s.to.far);
    leaves[s.x].set(s.i, s);
    inside.push(s.y);
    waiting.delete(s.y);
    const [a, b] = s.fresh[0];
    connectors.push({
      from: [a[0] / scale, a[1] / scale],
      to: [b[0] / scale, b[1] / scale],
      lengthM: metresBetween(a, b, unit)
    });
  }

  // Walk the main ring from its first corner; at a corner a strip leaves
  // from, go out through its mouth, round the piece at the other end (and
  // whatever hangs on it) and back in.
  const ring = [];
  (function walk(k, first, count) {
    const pts = outer[k];
    for (let n = 0; n < count; n++) {
      const i = (first + n) % pts.length, s = leaves[k].get(i);
      if (!s) { ring.push(pts[i]); continue; }
      ring.push(s.from.lo, s.to.hi);
      walk(s.y, s.j + 1, outer[s.y].length - 1); // every corner but the mouth's own
      ring.push(s.to.lo, s.from.hi);
    }
  })(0, 0, outer[0].length);

  const rings = [closedDegrees(ring, scale)];
  for (const k of inside) rings.push(...list[k].rings.slice(1)); // the holes
  return { rings, joined: inside.slice(1), connectors };
}

// The outline to start a region from: the kommune's largest piece as a GeoJSON
// Polygon (its enclaves as holes), with the parts in `partIds` (ids from
// kommuneParts) joined on, and what the outline leaves out:
//
//   { code, name, geometry, areaM2, vertexCount,
//     joined, joinedM2, connectors: [{ from, to, lengthM }],
//     leftOut: { parts, largeParts, areaM2, largestM2, share } }
//
// `joined` are the ids of the parts that were joined on and joinedM2 their
// area; `connectors` are the strips that tie them on. vertexCount does not
// count the closing points; share is the left-out area as a fraction of the
// whole kommune. null for a code the asset does not have.
export function kommuneOutline(asset, code, partIds = []) {
  const s = sortedPieces(asset, code);
  if (!s) return null;
  const wanted = s.large.filter((p, k) => partIds.includes(k + 1));
  let rings = s.main.rings, joinedPieces = [], connectors = [];
  if (wanted.length) {
    const list = [s.main, ...wanted];
    const j = joinPieces(list, asset.quantum);
    rings = j.rings;
    joinedPieces = j.joined.map(k => list[k]);
    connectors = j.connectors;
  }
  const geometry = { type: "Polygon", coordinates: rings };
  const areaM2 = geomAreaM2(geometry);
  const rest = [...s.large, ...s.small].filter(p => !joinedPieces.includes(p)); // still largest first
  const restArea = rest.reduce((sum, p) => sum + p.areaM2, 0);
  return {
    code: s.feature.code,
    name: s.feature.name,
    geometry,
    areaM2,
    vertexCount: rings.reduce((n, r) => n + r.length - 1, 0),
    joined: joinedPieces.map(p => s.large.indexOf(p) + 1).sort((a, b) => a - b),
    joinedM2: joinedPieces.reduce((sum, p) => sum + p.areaM2, 0),
    connectors,
    leftOut: {
      parts: rest.length,
      largeParts: rest.filter(p => p.areaM2 >= LARGE_PART_M2).length,
      areaM2: restArea,
      largestM2: rest.length ? rest[0].areaM2 : 0,
      share: restArea ? restArea / (areaM2 + restArea) : 0
    }
  };
}

// --- texts -------------------------------------------------------------------

function km2(m2) {
  const v = Math.round(m2 / 1e5) / 10;
  return v < 0.1 ? "under 0,1 km²" : String(v).replace(".", ",") + " km²";
}

function distance(m) {
  if (m < 10) return "under 10 m";
  if (m < 995) return Math.round(m / 10) * 10 + " m";
  if (m < 9950) return String(Math.round(m / 100) / 10).replace(".", ",") + " km";
  return Math.round(m / 1000) + " km";
}

// One part of kommuneParts() as the picker lists it.
export function partLabel(part) {
  return "Del " + part.id + ": " + km2(part.areaM2) + ", " + distance(part.distanceM) + " fra hoveddelen";
}

// What was joined onto the main piece, as a sentence for the user; "" when
// the outline is the main piece alone.
export function joinedText(outline) {
  const n = outline && outline.joined ? outline.joined.length : 0;
  if (!n) return "";
  return n === 1
    ? "Med: hoveddelen og 1 del på " + km2(outline.joinedM2) + ", koblet på med en stribe på ca. 1 m."
    : "Med: hoveddelen og " + n + " dele på i alt " + km2(outline.joinedM2) + ", koblet på med striber på ca. 1 m.";
}

// What the outline left out, as a sentence for the user; "" when it is the
// whole kommune.
export function leftOutText(outline) {
  const lo = outline && outline.leftOut;
  if (!lo || !lo.parts) return "";
  const one = lo.parts === 1;
  if (!lo.largeParts) {
    return "Ikke med: " + (one ? "1 lille del" : lo.parts + " små dele") + " uden for omridset, typisk " +
      (one ? "en småø" : "småøer") + " (" + km2(lo.areaM2) + " i alt).";
  }
  const share = "(" + (lo.share < 0.01 ? "under 1 %" : Math.round(lo.share * 100) + " %") + " af kommunen)";
  if (one) return "Ikke med: 1 del uden for omridset på " + km2(lo.areaM2) + " " + share + ".";
  return "Ikke med: " + lo.parts + " dele uden for omridset, i alt " + km2(lo.areaM2) + " " + share +
    ". Den største er " + km2(lo.largestM2) + ".";
}

// Where an outline came from, with the credit the data's licence requires. It
// follows the outline out of the editor (the change block and the GeoJSON
// download), so whoever publishes the region knows what to credit.
export function sourceNote(outline, credit) {
  return "Omrids fra DAGI: " + outline.name + " (kommunekode " + outline.code + "). " + credit;
}
