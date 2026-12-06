(async function () {
  async function fetchJSON(url) {
    const r = await fetch(url);
    if (!r.ok) throw new Error("Kunne ikke hente " + url + ": " + r.status);
    return r.json();
  }

  // edit.js is a classic script, so the modules it shares with the guide are
  // loaded with import().
  let regions, cities, geomAreaM2, regionKeyProblem, suggestRegionKey, assignRegion, dropRegion, regionChanges;
  try {
    let info, keys, changes;
    [regions, cities, info, keys, changes] = await Promise.all([
      fetchJSON("regions.json"),
      fetchJSON("cities.json"),
      import("./lib/region-info.js"),
      import("./lib/region-key.js"),
      import("./lib/region-changes.js")
    ]);
    ({ geomAreaM2 } = info);
    ({ regionKeyProblem, suggestRegionKey } = keys);
    ({ assignRegion, dropRegion, regionChanges } = changes);
  } catch (e) {
    console.error(e);
    return;
  }
  const initialGeo = toFeatureCollection(regions, "region");
  const citiesGeo = toFeatureCollection(cities, "city");

  function toFeatureCollection(dict, propKey) {
    return {
      type: "FeatureCollection",
      features: Object.entries(dict)
        .filter(([, v]) => v && v.geometry)
        .map(([k, v]) => ({
          type: "Feature",
          properties: { [propKey]: k },
          geometry: v.geometry
        }))
    };
  }

  const DEFAULT_COLOR = "#4a8db8";
  // Stable "random" color per region key: the same key always gives the same
  // color, so polygons and button swatches match across re-renders.
  function colorFor(key) {
    if (!key) return DEFAULT_COLOR;
    let h = 0;
    for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
    return "hsl(" + (h % 360) + ", 65%, 55%)";
  }

  const mapEl = document.getElementById("editor-map");
  const statusEl = document.getElementById("editorStatus");
  const btnCopy = document.getElementById("btnCopy");
  const btnDownload = document.getElementById("btnDownload");
  const btnEmail = document.getElementById("btnEmail");
  const keyModal = document.getElementById("keyModal");
  const keySelect = document.getElementById("keySelect");
  const keyNote = document.getElementById("keyNote");
  const keyConfirm = document.getElementById("keyConfirm");
  const keyCancel = document.getElementById("keyCancel");
  const newRegionModal = document.getElementById("newRegionModal");
  const nrKey = document.getElementById("newRegionKey");
  const nrName = document.getElementById("newRegionName");
  const nrError = document.getElementById("newRegionError");
  const nrConfirm = document.getElementById("newRegionConfirm");
  const nrCancel = document.getElementById("newRegionCancel");
  const cityModal = document.getElementById("cityModal");
  const cityScopeInput = document.getElementById("cityScope");
  const cityChatInput = document.getElementById("cityChat");
  const cityError = document.getElementById("cityError");
  const cityConfirm = document.getElementById("cityConfirm");
  const cityCancel = document.getElementById("cityCancel");
  const dagiPicker = document.getElementById("dagiPicker");
  const dagiSelect = document.getElementById("dagiKommune");
  const dagiInsert = document.getElementById("dagiInsert");
  const dagiNote = document.getElementById("dagiNote");
  const dagiParts = document.getElementById("dagiParts");
  const dagiPartsList = document.getElementById("dagiPartsList");

  if (!mapEl || typeof L === "undefined") return;

  // Regions proposed by the user in this session (key -> metadata).
  const proposedRegions = {};
  const NEW_REGION_SENTINEL = "__new__";

  function rebuildKeySelect(selected) {
    keySelect.innerHTML = "";
    // First, and what a freshly drawn polygon starts on: a new polygon is far
    // more often a new region than a part of an existing one, and with an
    // existing region on top a quick Enter put it under that region.
    const newOpt = document.createElement("option");
    newOpt.value = NEW_REGION_SENTINEL;
    newOpt.textContent = "+ Ny region…";
    keySelect.appendChild(newOpt);
    Object.keys(regions).forEach(k => {
      const opt = document.createElement("option");
      opt.value = k;
      opt.textContent = k + " — " + regions[k].name;
      keySelect.appendChild(opt);
    });
    Object.keys(proposedRegions).forEach(k => {
      const opt = document.createElement("option");
      opt.value = k;
      opt.textContent = k + " — " + proposedRegions[k].name + " (ny)";
      keySelect.appendChild(opt);
    });
    if (selected) keySelect.value = selected;
  }
  rebuildKeySelect();

  const map = L.map(mapEl, {
    center: [56.0, 11.0],
    zoom: 7,
    minZoom: 6,
    maxZoom: 19 // see the zoom comment in lib/flow.js initMap
  });

  // OpenFreeMap dark - free vector tiles, no API key.
  L.maplibreGL({
    style: "https://tiles.openfreemap.org/styles/dark",
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>-bidragydere &copy; <a href="https://openfreemap.org/">OpenFreeMap</a>'
  }).addTo(map);

  // Layer holding the editable region polygons. Each layer's feature.properties.region is the key.
  const regionsLayer = L.geoJSON(initialGeo, {
    style: feature => styleForKey(feature.properties && feature.properties.region),
    onEachFeature: (feature, layer) => {
      bindLayerTooltip(layer, feature.properties && feature.properties.region);
    }
  }).addTo(map);

  // Tag each loaded layer with its original key + geometry so we can diff at submit time.
  regionsLayer.eachLayer(l => {
    const gj = l.toGeoJSON();
    l._origKey = gj.properties && gj.properties.region;
    l._origGeom = JSON.stringify(gj.geometry);
  });
  let deletedOriginals = []; // entries of regions.json that have no polygon any more

  // --- Region visibility -------------------------------------------------
  // All drawn region layers are held here regardless of whether they show, so
  // export/diff still sees them all. The map (regionsLayer) only contains the
  // layers whose key is in visibleKeys. Regions are hidden by default, so you
  // can see the basemap and the lower layers; use the buttons under the map to
  // show them.
  const allRegionLayers = new Set();
  regionsLayer.eachLayer(l => allRegionLayers.add(l));
  const visibleKeys = new Set();

  const togglesListEl = document.getElementById("regionTogglesList");
  const btnShowAll = document.getElementById("btnShowAll");
  const btnHideAll = document.getElementById("btnHideAll");

  function keyOfLayer(l) {
    return l.feature && l.feature.properties && l.feature.properties.region;
  }
  // A polygon as lib/region-changes.js sees it.
  function recordOf(l) {
    return { layer: l, key: keyOfLayer(l), origKey: l._origKey, origGeom: l._origGeom };
  }
  // What giving the polygon `layer` the region `key` means (see assignRegion):
  // which polygon it replaces, and which entries of regions.json end up
  // without a polygon. Changes nothing.
  function regionGift(layer, key) {
    const records = [...allRegionLayers].map(recordOf);
    return assignRegion(records.find(r => r.layer === layer) || recordOf(layer), key, records, deletedOriginals);
  }
  // Gives the polygon `layer` the region `key`. A region has one outline, so
  // a polygon that is that region already leaves the editor: the new one
  // takes its place in regions.json. Returns true when it replaced one.
  function giveRegion(layer, key) {
    const gift = regionGift(layer, key);
    if (gift.replaced) {
      regionsLayer.removeLayer(gift.replaced.layer);
      allRegionLayers.delete(gift.replaced.layer);
    }
    if (gift.released) {
      gift.released.layer._origKey = undefined;
      gift.released.layer._origGeom = undefined;
    }
    layer._origKey = gift.origKey;
    layer._origGeom = gift.origGeom;
    deletedOriginals = gift.deleted;
    layer.feature.properties = layer.feature.properties || {};
    layer.feature.properties.region = key;
    return !!gift.replaced;
  }
  function currentRegionKeys() {
    const keys = new Set();
    allRegionLayers.forEach(l => { const k = keyOfLayer(l); if (k) keys.add(k); });
    return [...keys].sort();
  }
  function applyVisibility() {
    allRegionLayers.forEach(l => {
      const key = keyOfLayer(l);
      const show = key && visibleKeys.has(key);
      const inGroup = regionsLayer.hasLayer(l);
      if (show && !inGroup) regionsLayer.addLayer(l);
      else if (!show && inGroup) regionsLayer.removeLayer(l);
    });
    restack();
  }
  // Draws the shown regions largest first, so a small region lies on top of
  // the large ones it is in and is the one the pointer finds (tooltip, click,
  // edit). Without this Jylland covers Århus.
  function restack() {
    const shown = [];
    regionsLayer.eachLayer(l => shown.push([geomAreaM2(l.toGeoJSON().geometry), l]));
    shown.sort((a, b) => b[0] - a[0]);
    for (const [, l] of shown) l.bringToFront();
  }
  function setKeyVisible(key, visible) {
    if (visible) visibleKeys.add(key); else visibleKeys.delete(key);
    applyVisibility();
    rebuildRegionToggles();
  }
  function rebuildRegionToggles() {
    if (!togglesListEl) return;
    const keys = currentRegionKeys();
    // Clear visibility flags for keys that no longer have a layer.
    [...visibleKeys].forEach(k => { if (!keys.includes(k)) visibleKeys.delete(k); });
    togglesListEl.innerHTML = "";
    if (!keys.length) {
      const empty = document.createElement("span");
      empty.className = "region-toggles-empty";
      empty.textContent = "Ingen regioner.";
      togglesListEl.appendChild(empty);
      return;
    }
    keys.forEach(key => {
      const on = visibleKeys.has(key);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "region-toggle" + (on ? " active" : "");
      btn.setAttribute("aria-pressed", on ? "true" : "false");
      btn.title = key;
      const swatch = document.createElement("span");
      swatch.className = "region-toggle-swatch";
      swatch.style.background = colorFor(key);
      btn.appendChild(swatch);
      btn.appendChild(document.createTextNode(nameForRegion(key)));
      btn.addEventListener("click", () => setKeyVisible(key, !visibleKeys.has(key)));
      togglesListEl.appendChild(btn);
    });
  }
  if (btnShowAll) btnShowAll.addEventListener("click", () => {
    currentRegionKeys().forEach(k => visibleKeys.add(k));
    applyVisibility();
    rebuildRegionToggles();
  });
  if (btnHideAll) btnHideAll.addEventListener("click", () => {
    visibleKeys.clear();
    applyVisibility();
    rebuildRegionToggles();
  });

  // Hide all regions by default.
  applyVisibility();
  rebuildRegionToggles();

  // Cities are editable markers in their own layer.
  const citiesLayer = L.featureGroup().addTo(map);
  const deletedCities = [];

  function cityIcon() {
    return L.divIcon({
      className: "",
      html: '<div class="mcdk-city-marker"></div>',
      iconSize: [14, 14],
      iconAnchor: [7, 7]
    });
  }
  function bindCityTooltip(marker, key) {
    const meta = marker._cityMeta || cities[key] || {};
    const suffix = meta.name ? " — " + meta.name : "";
    marker.unbindTooltip();
    marker.bindTooltip((key || "?") + suffix, { sticky: true, direction: "top" });
  }
  function addCityMarker(key, meta, latlng, isOriginal) {
    const marker = L.marker(latlng, { icon: cityIcon(), title: meta.name || "" });
    marker._cityKey = key;
    marker._cityMeta = { name: meta.name || "", scope: meta.scope || "", localChat: meta.localChat || "" };
    if (isOriginal) {
      marker._origCityKey = key;
      marker._origCityLatLng = L.latLng(latlng).clone();
      marker._origCityMeta = JSON.stringify(marker._cityMeta);
    }
    bindCityTooltip(marker, key);
    citiesLayer.addLayer(marker);
    return marker;
  }

  citiesGeo.features.forEach(f => {
    if (!f.geometry || f.geometry.type !== "Point") return;
    const [lng, lat] = f.geometry.coordinates;
    const key = f.properties && f.properties.city;
    const meta = cities[key] || {};
    addCityMarker(key, meta, [lat, lng], true);
  });

  function styleForKey(key) {
    return {
      color: "#0a1830",
      weight: 1.5,
      fillColor: colorFor(key),
      fillOpacity: 0.45
    };
  }
  function bindLayerTooltip(layer, key) {
    if (!key) return;
    const meta = regions[key] || proposedRegions[key];
    const suffix = meta ? " — " + meta.name + (proposedRegions[key] ? " (ny)" : "") : "";
    layer.unbindTooltip();
    layer.bindTooltip(key + suffix, { sticky: true, direction: "top" });
  }

  // Geoman controls.
  map.pm.addControls({
    position: "topleft",
    drawMarker: false,
    drawCircleMarker: false,
    drawPolyline: false,
    drawRectangle: false,
    drawCircle: false,
    drawText: false,
    drawPolygon: true,
    drawMarker: true,
    editMode: true,
    dragMode: false,
    cutPolygon: false,
    removalMode: true,
    rotateMode: false
  });
  map.pm.setGlobalOptions({
    snappable: true,
    snapDistance: 12,
    finishOn: "dblclick",
    allowSelfIntersection: false
  });

  // When a new polygon or marker is drawn.
  map.on("pm:create", e => {
    const layer = e.layer;
    if (layer instanceof L.Marker) {
      // New city marker — remove the drawn one and let the city modal drive creation.
      map.removeLayer(layer);
      promptForCity(null, layer.getLatLng(), (key, meta) => {
        if (!key) return;
        addCityMarker(key, meta, layer.getLatLng(), false);
        setStatus("By tilfoejet: " + key + ".");
      });
      return;
    }
    adoptNewPolygon(layer);
  });

  // A new region polygon that is on the map but not yet in the editor, drawn
  // by hand or inserted from DAGI: ask which region it is and take it in, or
  // drop it if the user cancels. `opts.name` is offered as the name of a new
  // region; `opts.done(key)` runs afterwards (key is null on cancel).
  function adoptNewPolygon(layer, opts) {
    opts = opts || {};
    // Freshly drawn layers come in without a feature; add one.
    layer.feature = layer.feature || { type: "Feature", properties: {}, geometry: null };
    promptForKey(layer, key => {
      if (!key) {
        regionsLayer.removeLayer(layer);
        map.removeLayer(layer);
        if (opts.done) opts.done(null);
        return;
      }
      const replaced = giveRegion(layer, key);
      layer.setStyle(styleForKey(key));
      bindLayerTooltip(layer, key);
      allRegionLayers.add(layer);
      visibleKeys.add(key);
      regionsLayer.addLayer(layer);
      rebuildRegionToggles();
      restack();
      setStatus(replaced ? "Omridset for " + key + " er erstattet." : "Tilfoejet " + key + ".");
      if (opts.done) opts.done(key);
    }, opts.name);
  }

  // --- Start from a kommune outline (DAGI) ---------------------------------
  // The outlines (dagi/dagi-kommune.json, 130 KB compressed) and lib/dagi.js
  // are only fetched when the picker is opened. A chosen kommune is shown on
  // the map first; a kommune in several pieces also lists its parts of 1 km2
  // and more, to tick on or off. An inserted outline then goes through the
  // same dialogs as a polygon drawn by hand, with the kommune's name offered
  // as the region's name.
  let dagiReady = null;
  function loadDagi() {
    if (!dagiReady) {
      dagiReady = Promise.all([fetchJSON("dagi/dagi-kommune.json"), import("./lib/dagi.js")])
        .then(([asset, lib]) => { lib.checkAsset(asset); return { asset, lib }; });
      dagiReady.catch(() => { dagiReady = null; }); // a later try fetches again
    }
    return dagiReady;
  }
  // What "Indsæt omrids" would insert, drawn as soon as a kommune is chosen:
  // its pieces - the ones that will be in the outline solid, the others
  // dashed - the parts numbered as in the list, and the strips that tie the
  // chosen parts on. Geoman leaves these layers alone (pmIgnore), and they
  // are not region layers, so the export never sees them.
  const dagiPreview = L.featureGroup().addTo(map);
  const PREVIEW_IN = { pmIgnore: true, interactive: false, color: "#ffffff", weight: 2, opacity: 0.9, fillColor: "#ffffff", fillOpacity: 0.12 };
  const PREVIEW_OUT = { pmIgnore: true, interactive: false, color: "#ffffff", weight: 1.5, opacity: 0.55, dashArray: "3 6", fillOpacity: 0 };
  const PREVIEW_STRIP = { pmIgnore: true, interactive: false, color: "#ffffff", weight: 2, opacity: 0.9 };

  function chosenDagiParts() {
    return [...dagiPartsList.querySelectorAll("input:checked")].map(box => Number(box.value));
  }
  function dagiNoteFor(lib, outline) {
    return [outline.name + ": " + outline.vertexCount + " punkter.", lib.joinedText(outline), lib.leftOutText(outline)]
      .filter(Boolean).join(" ");
  }
  async function drawDagiPreview(fit) {
    const { asset, lib } = await loadDagi();
    dagiPreview.clearLayers();
    if (!dagiPicker.open || !dagiSelect.value) return;
    const info = lib.kommuneParts(asset, dagiSelect.value);
    const outline = lib.kommuneOutline(asset, dagiSelect.value, chosenDagiParts());
    if (!info || !outline) return;
    const latLngs = rings => L.GeoJSON.coordsToLatLngs(rings, 1);
    L.polygon(latLngs(info.main.rings), PREVIEW_IN).addTo(dagiPreview);
    for (const part of info.parts) {
      L.polygon(latLngs(part.rings), outline.joined.includes(part.id) ? PREVIEW_IN : PREVIEW_OUT)
        .bindTooltip(String(part.id), { permanent: true, direction: "center", className: "editor-dagi-partno" })
        .addTo(dagiPreview);
    }
    for (const c of outline.connectors) {
      L.polyline([[c.from[1], c.from[0]], [c.to[1], c.to[0]]], PREVIEW_STRIP).addTo(dagiPreview);
    }
    dagiNote.textContent = dagiNoteFor(lib, outline);
    if (fit) map.fitBounds(dagiPreview.getBounds(), { padding: [20, 20] });
  }
  // Another kommune (or none) was chosen in the list: list its parts, all
  // ticked, and show it.
  async function dagiKommuneChanged() {
    dagiPartsList.textContent = "";
    dagiParts.hidden = true;
    dagiInsert.disabled = !dagiSelect.value;
    dagiNote.textContent = "";
    if (dagiSelect.value) {
      const { asset, lib } = await loadDagi();
      const info = lib.kommuneParts(asset, dagiSelect.value);
      for (const part of info ? info.parts : []) {
        const label = document.createElement("label");
        const box = document.createElement("input");
        box.type = "checkbox";
        box.value = String(part.id);
        box.checked = true;
        box.addEventListener("change", () => drawDagiPreview(false));
        label.append(box, lib.partLabel(part));
        dagiPartsList.appendChild(label);
      }
      dagiParts.hidden = !dagiPartsList.childElementCount;
    }
    drawDagiPreview(true);
  }

  if (dagiPicker) {
    dagiPicker.addEventListener("toggle", async () => {
      if (!dagiPicker.open) { dagiPreview.clearLayers(); return; }
      if (!dagiSelect.disabled) { drawDagiPreview(false); return; }
      try {
        const { asset, lib } = await loadDagi();
        if (!dagiSelect.disabled) return; // opened twice while it was loading
        dagiSelect.options[0].textContent = "Vælg kommune…";
        for (const k of lib.kommuneList(asset)) {
          const opt = document.createElement("option");
          opt.value = k.code;
          opt.textContent = k.name;
          dagiSelect.appendChild(opt);
        }
        dagiSelect.disabled = false;
        dagiNote.textContent = "";
      } catch (err) {
        console.error(err);
        dagiNote.textContent = "Kommunegrænserne kunne ikke hentes. Luk feltet og åbn det igen for at prøve en gang til.";
      }
    });
    dagiSelect.addEventListener("change", dagiKommuneChanged);
    dagiInsert.addEventListener("click", async () => {
      const { asset, lib } = await loadDagi();
      const outline = lib.kommuneOutline(asset, dagiSelect.value, chosenDagiParts());
      if (!outline) return;
      dagiPreview.clearLayers();
      const layer = L.geoJSON({ type: "Feature", properties: {}, geometry: outline.geometry }).getLayers()[0];
      layer.setStyle(styleForKey(null));
      layer.addTo(map);
      map.fitBounds(layer.getBounds(), { padding: [20, 20] });
      // The note stays up through the dialogs, so the user knows what the
      // outline covers while naming it.
      dagiNote.textContent = dagiNoteFor(lib, outline);
      adoptNewPolygon(layer, {
        name: outline.name,
        done: key => {
          if (!key) { drawDagiPreview(false); return; } // cancelled: back to the preview
          // The credit the licence requires follows the outline out of the
          // editor: in the GeoJSON download and in the change block.
          layer.feature.properties.source = lib.sourceNote(outline, asset.credit);
          // Inserted. The picker is ready for the next kommune; the note stays.
          dagiSelect.value = "";
          dagiPartsList.textContent = "";
          dagiParts.hidden = true;
          dagiInsert.disabled = true;
        }
      });
    });
  }

  // A reshaped polygon may have changed place in the size order.
  map.on("pm:globaleditmodetoggled", e => { if (!e.enabled) restack(); });

  // Click an existing city marker to edit its metadata.
  citiesLayer.on("click", e => {
    const marker = e.propagatedFrom || e.layer;
    if (!marker || !(marker instanceof L.Marker)) return;
    if (map.pm.globalEditModeEnabled() || map.pm.globalDrawModeEnabled() || map.pm.globalRemovalModeEnabled() || map.pm.globalDragModeEnabled()) return;
    promptForCity(marker, marker.getLatLng(), (key, meta) => {
      if (!key) return;
      marker._cityKey = key;
      marker._cityMeta = meta;
      bindCityTooltip(marker, key);
      setStatus("By opdateret: " + key + ".");
    });
    L.DomEvent.stopPropagation(e);
  });

  // Let the user click an existing polygon to change its key.
  regionsLayer.on("click", e => {
    if (!e.propagatedFrom) return;
    if (map.pm.globalEditModeEnabled() || map.pm.globalDrawModeEnabled() || map.pm.globalRemovalModeEnabled()) return;
    const layer = e.propagatedFrom;
    promptForKey(layer, key => {
      if (!key) return;
      const replaced = giveRegion(layer, key);
      layer.setStyle(styleForKey(key));
      bindLayerTooltip(layer, key);
      visibleKeys.add(key);
      applyVisibility();
      rebuildRegionToggles();
      setStatus(replaced ? "Omridset for " + key + " er erstattet." : "Aendret til " + key + ".");
    });
    L.DomEvent.stopPropagation(e);
  });

  // When a polygon or city marker is deleted via Geoman.
  map.on("pm:remove", e => {
    const l = e.layer;
    if (l instanceof L.Marker) {
      if (l._origCityKey) {
        deletedCities.push({ key: l._origCityKey, meta: JSON.parse(l._origCityMeta), latlng: l._origCityLatLng });
      }
      if (citiesLayer.hasLayer(l)) citiesLayer.removeLayer(l);
      setStatus("By slettet.");
      return;
    }
    deletedOriginals = dropRegion(recordOf(l), deletedOriginals);
    if (regionsLayer.hasLayer(l)) regionsLayer.removeLayer(l);
    allRegionLayers.delete(l);
    rebuildRegionToggles();
    setStatus("Slettet.");
  });

  // Key-modal handling: which region the polygon `layer` is to be. A polygon
  // that is a region already starts on that region; a new one starts on
  // "+ Ny region…", with `nameOffer` as the name to suggest.
  let keyResolver = null;
  let keyLayer = null;         // the polygon the dialog is about
  let newRegionNameOffer = ""; // what "+ Ny region…" starts the name on
  function promptForKey(layer, cb, nameOffer) {
    const preselect = keyOfLayer(layer);
    keyResolver = cb;
    keyLayer = layer;
    newRegionNameOffer = nameOffer || "";
    rebuildKeySelect(preselect && (regions[preselect] || proposedRegions[preselect]) ? preselect : null);
    if (!preselect) keySelect.selectedIndex = 0;
    showKeyNote();
    keyModal.hidden = false;
    keySelect.focus();
  }
  // Says, before the user confirms, what the chosen region costs: a region
  // has one outline, so choosing one that has an outline replaces it.
  function showKeyNote() {
    const choice = keySelect.value;
    let note = "", replaces = false;
    if (choice === NEW_REGION_SENTINEL) {
      // A name is offered (a kommune) and a region has the scope it would get.
      const offered = suggestRegionKey(newRegionNameOffer);
      const there = regions[offered] || proposedRegions[offered];
      if (there) note = "Der findes allerede en region " + offered + " (" + there.name + "). Skal polygonen være dens nye omrids, så vælg den på listen.";
    } else {
      const gift = regionGift(keyLayer, choice);
      replaces = !!gift.replaced;
      const lost = gift.deleted.filter(d => !deletedOriginals.includes(d)).map(d => d.region);
      if (replaces) note = choice + " har allerede et omrids. Det bliver erstattet af denne polygon og forsvinder fra kortet.";
      if (lost.length) note += (note ? " " : "") + lost.join(", ") + " bliver meldt som slettet.";
    }
    keyNote.textContent = note;
    keyConfirm.textContent = replaces ? "Erstat omrids" : "Gem";
  }
  keySelect.addEventListener("change", showKeyNote);
  function resolveKey(key) {
    keyModal.hidden = true;
    const cb = keyResolver;
    keyResolver = null;
    keyLayer = null;
    if (cb) cb(key);
  }
  function handleKeyConfirm() {
    const choice = keySelect.value;
    if (choice === NEW_REGION_SENTINEL) {
      keyModal.hidden = true;
      openNewRegionModal();
      return;
    }
    resolveKey(choice);
  }
  keyConfirm.addEventListener("click", handleKeyConfirm);
  keyCancel.addEventListener("click", () => resolveKey(null));
  keyModal.addEventListener("click", e => { if (e.target === keyModal) resolveKey(null); });
  document.addEventListener("keydown", e => {
    if (keyModal.hidden) return;
    if (e.key === "Enter") handleKeyConfirm();
    if (e.key === "Escape") resolveKey(null);
  });

  // New-region modal handling.
  // The scope follows the name (Nørre Åby -> dk-noerre-aaby) until the user
  // writes one of their own; emptying the field hands it back to the name.
  let nrKeyEdited = false;
  function takenRegionKeys() {
    return [...Object.keys(regions), ...Object.keys(proposedRegions)];
  }
  function openNewRegionModal() {
    nrName.value = newRegionNameOffer;
    nrKey.value = suggestRegionKey(nrName.value);
    // With an offered name the scope is already filled in, so say at once if
    // it cannot be used (a kommune whose town already is a region).
    nrError.textContent = (nrKey.value && regionKeyProblem(nrKey.value, takenRegionKeys())) || "";
    nrKeyEdited = false;
    newRegionModal.hidden = false;
    nrName.focus();
    nrName.select();
  }
  nrName.addEventListener("input", () => {
    if (!nrKeyEdited) nrKey.value = suggestRegionKey(nrName.value);
    nrError.textContent = "";
  });
  nrKey.addEventListener("input", () => {
    nrKeyEdited = nrKey.value.trim() !== "";
    nrError.textContent = "";
  });
  function closeNewRegionModal(savedKey) {
    newRegionModal.hidden = true;
    if (savedKey) {
      resolveKey(savedKey);
    } else {
      // User cancelled the new-region step — re-open the key picker so they can choose again.
      keyModal.hidden = false;
      keySelect.focus();
    }
  }
  function submitNewRegion() {
    const key = nrKey.value.trim().toLowerCase();
    const name = nrName.value.trim();
    if (!name) { nrError.textContent = "Navn er påkrævet."; return; }
    const problem = regionKeyProblem(key, takenRegionKeys());
    if (problem) { nrError.textContent = problem; return; }
    proposedRegions[key] = { name };
    closeNewRegionModal(key);
  }
  nrConfirm.addEventListener("click", submitNewRegion);
  nrCancel.addEventListener("click", () => closeNewRegionModal(null));
  newRegionModal.addEventListener("click", e => { if (e.target === newRegionModal) closeNewRegionModal(null); });
  document.addEventListener("keydown", e => {
    if (newRegionModal.hidden) return;
    if (e.key === "Escape") closeNewRegionModal(null);
    // Enter on textarea inserts newlines, don't hijack it; submit only from inputs.
    if (e.key === "Enter" && e.target && e.target.tagName === "INPUT") {
      e.preventDefault();
      submitNewRegion();
    }
  });

  // City modal handling.
  let cityResolver = null;
  let cityEditing = null; // marker being edited, or null for new
  function deriveKeyFromChat(chat) {
    return chat.replace(/^#/, "").trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
  }
  function deriveNameFromChat(chat) {
    const slug = chat.replace(/^#/, "").trim();
    if (!slug) return "";
    return slug.charAt(0).toUpperCase() + slug.slice(1);
  }
  function promptForCity(marker, latlng, cb) {
    cityResolver = cb;
    cityEditing = marker;
    const meta = marker ? marker._cityMeta : { scope: "", localChat: "" };
    cityChatInput.value = meta.localChat || "";
    cityScopeInput.value = meta.scope || "";
    cityError.textContent = "";
    cityModal.hidden = false;
    cityChatInput.focus();
  }
  function resolveCity(key, meta) {
    cityModal.hidden = true;
    const cb = cityResolver;
    cityResolver = null;
    cityEditing = null;
    if (cb) cb(key, meta);
  }
  function submitCity() {
    const localChat = cityChatInput.value.trim();
    const scope = cityScopeInput.value.trim();
    if (!localChat) { cityError.textContent = "Chat-kanal er påkrævet."; return; }
    const key = cityEditing ? cityEditing._cityKey : deriveKeyFromChat(localChat);
    if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(key)) {
      cityError.textContent = "Kunne ikke udlede en gyldig nøgle fra chat-kanalen.";
      return;
    }
    if (!cityEditing && cities[key]) {
      cityError.textContent = "En by med nøglen " + key + " findes allerede.";
      return;
    }
    const name = (cityEditing && cityEditing._cityMeta && cityEditing._cityMeta.name) || deriveNameFromChat(localChat);
    resolveCity(key, { name, scope, localChat });
  }
  cityConfirm.addEventListener("click", submitCity);
  cityCancel.addEventListener("click", () => resolveCity(null));
  cityModal.addEventListener("click", e => { if (e.target === cityModal) resolveCity(null); });
  document.addEventListener("keydown", e => {
    if (cityModal.hidden) return;
    if (e.key === "Escape") resolveCity(null);
    if (e.key === "Enter" && e.target && e.target.tagName === "INPUT") {
      e.preventDefault();
      submitCity();
    }
  });

  // Export buttons.
  function nameForRegion(key) {
    return (regions[key] || proposedRegions[key] || { name: key }).name;
  }
  function fileSection(title, news, mods, dels, formatFn, keyFn) {
    if (!news.length && !mods.length && !dels.length) return "";
    let out = "=== " + title + " ===\n";
    if (news.length) {
      out += "\n# NYE entries (tilfoej til " + title + "):\n";
      out += news.map(formatFn).join(",\n") + "\n";
    }
    if (mods.length) {
      out += "\n# AENDREDE entries (udskift eksisterende med samme noegle):\n";
      out += mods.map(c => {
        const body = formatFn(c);
        if (c.oldRegion && c.oldRegion !== c.region) {
          return "// (omdoebt fra \"" + c.oldRegion + "\" — husk at fjerne den gamle noegle)\n" + body;
        }
        return body;
      }).join(",\n") + "\n";
    }
    if (dels.length) {
      out += "\n# SLETTEDE noegler (fjern fra " + title + "):\n";
      out += dels.map(c => "  " + JSON.stringify(keyFn(c))).join("\n") + "\n";
    }
    return out;
  }
  function buildChangeBlock() {
    const rc = collectChanges();
    const cc = collectCityChanges();
    const rSec = fileSection(
      "regions.json",
      rc.filter(c => c.change === "NEW"),
      rc.filter(c => c.change === "MODIFIED"),
      rc.filter(c => c.change === "DELETED"),
      c => (c.source ? "// (" + c.source + ")\n" : "") + formatRegionEntry(c.region, nameForRegion(c.region), c.geometry),
      c => c.region
    );
    const cSec = fileSection(
      "cities.json",
      cc.filter(c => c.change === "NEW"),
      cc.filter(c => c.change === "MODIFIED"),
      cc.filter(c => c.change === "DELETED"),
      c => formatCityEntry(c.key, c.meta, c.latlng),
      c => c.key
    );
    return [rSec, cSec].filter(Boolean).join("\n");
  }

  // The drawing only lives in this page: a reload, the link back to the front
  // page or a closed tab throws it away. So the browser is asked to confirm
  // leaving while there are changes that have not been copied, downloaded or
  // mailed (`exported` is the change block as it was last handed over).
  let exported = "";
  window.addEventListener("beforeunload", e => {
    const block = buildChangeBlock();
    if (!block || block === exported) return;
    e.preventDefault();
    e.returnValue = "";
  });

  btnCopy.addEventListener("click", async () => {
    const text = buildChangeBlock();
    if (!text) { setStatus("Ingen ændringer at kopiere."); return; }
    try {
      await navigator.clipboard.writeText(text);
      setStatus("Ændringer kopieret til udklipsholder.");
    } catch (err) {
      window.prompt("Kopier manuelt:", text);
    }
    exported = text;
  });
  btnEmail.addEventListener("click", async () => {
    const body = buildChangeBlock();
    if (!body) { setStatus("Ingen ændringer at sende."); return; }

    const totalNew = collectChanges().filter(c => c.change === "NEW").length + collectCityChanges().filter(c => c.change === "NEW").length;
    const totalMod = collectChanges().filter(c => c.change === "MODIFIED").length + collectCityChanges().filter(c => c.change === "MODIFIED").length;
    const totalDel = collectChanges().filter(c => c.change === "DELETED").length + collectCityChanges().filter(c => c.change === "DELETED").length;
    const subjectParts = [];
    if (totalNew) subjectParts.push(totalNew + " ny");
    if (totalMod) subjectParts.push(totalMod + " ændret");
    if (totalDel) subjectParts.push(totalDel + " slettet");
    const subject = "Bidrag: " + subjectParts.join(", ");

    try {
      await navigator.clipboard.writeText(body);
      setStatus("Indhold kopieret — indsæt i e-mailen med Ctrl+V.");
    } catch (err) {
      window.prompt("Kopier dette og indsæt i din e-mail til thomas@twinoak.dk:", body);
      exported = body;
      return;
    }
    exported = body; // before the mailto: navigation below, which must not ask
    const placeholder = "(indsæt indholdet fra udklipsholderen her med Ctrl+V)";
    window.location.href = "mailto:thomas@twinoak.dk?subject=" + encodeURIComponent(subject) + "&body=" + encodeURIComponent(placeholder);
  });

  function collectCityChanges() {
    const out = [];
    citiesLayer.eachLayer(m => {
      if (!(m instanceof L.Marker) || !m._cityKey) return;
      const ll = m.getLatLng();
      if (!m._origCityKey) {
        out.push({ change: "NEW", key: m._cityKey, meta: m._cityMeta, latlng: ll });
        return;
      }
      const moved = Math.abs(ll.lat - m._origCityLatLng.lat) > 1e-7 || Math.abs(ll.lng - m._origCityLatLng.lng) > 1e-7;
      const metaChanged = JSON.stringify(m._cityMeta) !== m._origCityMeta;
      if (moved || metaChanged) {
        out.push({ change: "MODIFIED", key: m._cityKey, meta: m._cityMeta, latlng: ll });
      }
    });
    deletedCities.forEach(d => {
      out.push({ change: "DELETED", key: d.key, meta: d.meta, latlng: d.latlng });
    });
    return out;
  }

  function collectChanges() {
    const records = [...allRegionLayers].map(l => {
      const gj = l.toGeoJSON();
      // `source` is set on an outline inserted from DAGI (see loadDagi).
      return { ...recordOf(l), geometry: gj.geometry, source: gj.properties && gj.properties.source };
    });
    return regionChanges(records, deletedOriginals)
      .map(c => buildChange(c.change, c.region, c.geometry, c.oldRegion, c.source));
  }

  function buildChange(change, region, geometry, oldRegion, source) {
    const stats = geomStats(geometry);
    return { change, region, oldRegion, geometry, source, vertexCount: stats.vertexCount, center: stats.center };
  }

  function geomStats(geom) {
    let minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity, n = 0;
    (function walk(c) {
      if (typeof c[0] === "number" && typeof c[1] === "number") {
        if (c[0] < minLon) minLon = c[0];
        if (c[0] > maxLon) maxLon = c[0];
        if (c[1] < minLat) minLat = c[1];
        if (c[1] > maxLat) maxLat = c[1];
        n++;
      } else {
        c.forEach(walk);
      }
    })(geom.coordinates);
    return { vertexCount: n, center: [(minLat + maxLat) / 2, (minLon + maxLon) / 2] };
  }

  btnDownload.addEventListener("click", () => {
    const fc = { type: "FeatureCollection", features: [] };
    allRegionLayers.forEach(l => {
      const gj = l.toGeoJSON();
      if (gj.type === "Feature" && gj.properties && gj.properties.region) fc.features.push(gj);
      else if (gj.type === "FeatureCollection") fc.features.push(...gj.features.filter(f => f.properties && f.properties.region));
    });
    citiesLayer.eachLayer(m => {
      if (!(m instanceof L.Marker) || !m._cityKey) return;
      const ll = m.getLatLng();
      fc.features.push({
        type: "Feature",
        properties: { city: m._cityKey, name: m._cityMeta.name, scope: m._cityMeta.scope, localChat: m._cityMeta.localChat },
        geometry: { type: "Point", coordinates: [ll.lng, ll.lat] }
      });
    });
    const text = JSON.stringify(fc, null, 2);
    const blob = new Blob([text], { type: "application/geo+json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "mcdk-export.geojson";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    exported = buildChangeBlock();
    setStatus("Downloaded " + fc.features.length + " features.");
  });

  // Format a region entry to match the existing regions.json style, so the
  // output can be pasted directly into the JSON file.
  function fmtNum(n) {
    // 6 decimals matches the precision used in regions.json.
    return +n.toFixed(6);
  }
  function formatGeometry(geom) {
    // Compact single-line form matching regions.json: no spaces after
    // colons/commas, coordinates rounded to 6 decimals.
    return JSON.stringify(geom, (k, v) => typeof v === "number" ? fmtNum(v) : v);
  }
  function fmtCityNum(n) {
    // 4 decimals matches the precision used in cities.json.
    return +n.toFixed(4);
  }
  function formatCityEntry(key, meta, latlng) {
    const lng = fmtCityNum(latlng.lng);
    const lat = fmtCityNum(latlng.lat);
    return "  " + JSON.stringify(key) + ": {\"name\":" + JSON.stringify(meta.name || "") +
           ",\"scope\":" + JSON.stringify(meta.scope || "") +
           ",\"localChat\":" + JSON.stringify(meta.localChat || "") +
           ",\"geometry\":{\"type\":\"Point\",\"coordinates\":[" + lng + "," + lat + "]}}";
  }
  function formatRegionEntry(key, name, geometry) {
    return "  " + JSON.stringify(key) + ": {\"name\":" + JSON.stringify(name) +
           ",\"geometry\":" + formatGeometry(geometry) + "}";
  }

  function setStatus(msg) {
    statusEl.textContent = msg;
    clearTimeout(setStatus._t);
    setStatus._t = setTimeout(() => { statusEl.textContent = ""; }, 4000);
  }
})();
