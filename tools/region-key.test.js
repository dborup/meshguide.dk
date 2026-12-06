// Tests for lib/region-key.js: the key (scope) the editor suggests for a new
// region and the keys it refuses.
//
//   npm test

import { test } from "node:test";
import assert from "node:assert/strict";
import { FIXED_SCOPE_PARENTS } from "../lib/scopes.js";
import { regionKeyProblem, suggestRegionKey } from "../lib/region-key.js";
import { loadData } from "./data.js";

const { regions } = loadData();

test("suggestRegionKey: dk- plus the name in lower case", () => {
  assert.equal(suggestRegionKey("Horsens"), "dk-horsens");
  assert.equal(suggestRegionKey("  Randers  "), "dk-randers");
});

test("suggestRegionKey: æ, ø and å are spelled out the way the existing keys do it", () => {
  assert.equal(suggestRegionKey("Århus"), "dk-aarhus");           // regions.json: dk-aarhus
  assert.equal(suggestRegionKey("Nordsjælland"), "dk-nordsjaelland"); // regions.json: dk-nordsjaelland
  assert.equal(suggestRegionKey("Sorø"), "dk-soroe");              // regions.json: dk-sjl-soroe
  assert.equal(suggestRegionKey("Fåborg"), "dk-faaborg");          // regions.json: dk-fyn-faaborg
  assert.equal(suggestRegionKey("ÆRØ"), "dk-aeroe");
});

test("suggestRegionKey: spaces and punctuation become single hyphens, other accents are dropped", () => {
  assert.equal(suggestRegionKey("Virum-Sorgenfri"), "dk-virum-sorgenfri");
  assert.equal(suggestRegionKey("Nørre Åby"), "dk-noerre-aaby");
  assert.equal(suggestRegionKey("Lolland / Falster"), "dk-lolland-falster");
  assert.equal(suggestRegionKey("Malmö"), "dk-malmoe");
  assert.equal(suggestRegionKey("Café (nord)"), "dk-cafe-nord");
});

test("suggestRegionKey: a name that already starts with dk is not prefixed twice", () => {
  assert.equal(suggestRegionKey("dk-vest"), "dk-vest");
  assert.equal(suggestRegionKey("DK Vest"), "dk-vest");
});

test("suggestRegionKey: no usable letters gives no suggestion", () => {
  assert.equal(suggestRegionKey(""), "");
  assert.equal(suggestRegionKey("   "), "");
  assert.equal(suggestRegionKey("!!!"), "");
  assert.equal(suggestRegionKey(undefined), "");
});

test("suggestRegionKey: the suggestion is always a key the editor accepts", () => {
  const long = suggestRegionKey("Et meget langt navn på en region der aldrig burde få så langt et navn");
  assert.ok(long.length <= 32, long);
  assert.ok(!long.endsWith("-"), long);
  for (const name of ["Horsens", "Nørre Åby", "Et meget langt navn på en region der aldrig burde få så langt et navn", "7-kanten"]) {
    assert.equal(regionKeyProblem(suggestRegionKey(name), []), null, name);
  }
});

test("regionKeyProblem: a free, well-formed key is fine", () => {
  assert.equal(regionKeyProblem("dk-lemvig", Object.keys(regions)), null);
  assert.equal(regionKeyProblem("se13", ["se12"]), null);
  assert.equal(regionKeyProblem("dk-5", []), null); // not a postal layer: there is a hyphen
});

test("regionKeyProblem: empty, upper case, spaces, a leading hyphen and more than 32 characters are refused", () => {
  for (const key of ["", "Dk-lemvig", "dk lemvig", "-lemvig", "dk_lemvig", "dk-æbelø", "a".repeat(33)]) {
    assert.match(regionKeyProblem(key, []) || "", /små bogstaver/, JSON.stringify(key));
  }
  assert.equal(regionKeyProblem("a".repeat(32), []), null);
});

test("regionKeyProblem: the fixed scopes cannot be taken by a region", () => {
  for (const key of Object.keys(FIXED_SCOPE_PARENTS)) {
    assert.match(regionKeyProblem(key, []) || "", /fast scope/, key);
  }
});

test("regionKeyProblem: dk plus digits belongs to the postal codes", () => {
  for (const key of ["dk5", "dk52", "dk523", "dk5230"]) {
    assert.match(regionKeyProblem(key, []) || "", /postnumre/, key);
  }
  assert.equal(regionKeyProblem("dk52300", []), null); // five digits is no postal layer
});

test("regionKeyProblem: a key that is already in use is refused", () => {
  assert.match(regionKeyProblem("dk-aarhus", Object.keys(regions)), /findes allerede/);
  assert.match(regionKeyProblem("dk-ny", new Set(["dk-ny"])), /findes allerede/);
  // ... and the message says how to make the polygon that region's outline instead.
  assert.match(regionKeyProblem("dk-aarhus", Object.keys(regions)), /vælg regionen på listen/);
});
