// region-key.js - the key (scope) of a new region: the one the editor suggests
// from the region's name, and the ones it refuses.
//
// Pure functions only, like scopes.js: no DOM, no fetch, no Node APIs. The
// messages are the Danish texts the editor shows.

import { FIXED_SCOPE_PARENTS } from "./scopes.js";

// What a key may look like: lower-case letters, digits and hyphens, at most
// 32 characters, not starting with a hyphen.
export const KEY_MAX = 32;
const KEY_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;

// dk5, dk52, dk523, dk5230: the postal code and its prefix layers (see
// postalLayers() in scopes.js). A region with such a key would be mixed up
// with them on every repeater.
const POSTAL_LAYER = /^dk\d{1,4}$/;

// The Nordic letters are spelled out the way the existing keys do it
// (dk-aarhus, dk-nordsjaelland, dk-sjl-soroe); other accents are dropped.
const SPELLED_OUT = { "æ": "ae", "ø": "oe", "å": "aa", "ä": "ae", "ö": "oe", "ü": "ue", "ß": "ss" };

// The key to suggest for a region called `name`: "Nørre Åby" -> dk-noerre-aaby.
// Empty when the name has nothing a key can be made of.
export function suggestRegionKey(name) {
  const slug = String(name ?? "").toLowerCase()
    .replace(/[æøåäöüß]/g, c => SPELLED_OUT[c])
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!slug) return "";
  const key = slug === "dk" || slug.startsWith("dk-") ? slug : "dk-" + slug;
  return key.slice(0, KEY_MAX).replace(/-+$/, "");
}

// Why `key` cannot be the key of a new region, or null when it can.
// takenKeys: the keys that are in use (any iterable).
export function regionKeyProblem(key, takenKeys) {
  if (!KEY_PATTERN.test(key)) return "Scopet må kun indeholde små bogstaver, tal og bindestreger (højst " + KEY_MAX + " tegn).";
  if (Object.hasOwn(FIXED_SCOPE_PARENTS, key)) return "\"" + key + "\" er et fast scope og kan ikke bruges til en region.";
  if (POSTAL_LAYER.test(key)) return "\"" + key + "\" er reserveret til postnumre (dk efterfulgt af cifre).";
  if (new Set(takenKeys).has(key)) return "Scopet findes allerede. Skal polygonen være den regions nye omrids, så tryk Annuller og vælg regionen på listen.";
  return null;
}
