// region-map.js - how a Leaflet map shows the regions by name.
//
// Two things, both drawn from the dataset the scope engine already uses:
//
//   - every region as a faint outline, with its name next to the pointer on
//     hover. Small regions are drawn on top of the large ones they lie in, so
//     the pointer finds the most local one.
//   - for a clicked point, a popup that lists the regions there by name, the
//     most local one first. That one is marked on the map; pressing another
//     name marks that one instead, so overlapping regions can be told apart.
//
// Leaflet (the global L) and the DOM live here; names, sizes and orders come
// from region-info.js, the hit test from scopes.js (the caller passes the
// result of scopesForPoint()).

import { hitDetails, regionsLargestFirst } from "./region-info.js";

const LINE_COLOR = "#ffffff";
// Every region, all the time: just enough to see that the map is divided up.
const OUTLINE_STYLE = { color: LINE_COLOR, weight: 1, opacity: 0.22, fillColor: LINE_COLOR, fillOpacity: 0 };
// The regions at the clicked point, and the one chosen among them.
const HIT_STYLE = { className: "mcdk-region", color: LINE_COLOR, weight: 1.25, opacity: 0.55, fillColor: LINE_COLOR, fillOpacity: 0 };
const CHOSEN_STYLE = { color: LINE_COLOR, weight: 2.5, opacity: 1, fillColor: LINE_COLOR, fillOpacity: 0.12 };

const EDITOR_URL = "edit.html";

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function addOutlines(map, ds) {
  const features = regionsLargestFirst(ds).map(r => ({ type: "Feature", properties: { region: r.key, name: r.name }, geometry: r.geometry }));
  const layer = L.geoJSON(features, { style: OUTLINE_STYLE });
  // Sticky and to the side of the pointer, so it does not sit under the popup
  // that opens above a clicked point.
  layer.bindTooltip(l => l.feature.properties.name, { sticky: true, direction: "right", offset: [12, 0] });
  return layer.addTo(map);
}

// The popup's content for the regions at a point: a button per region, or a
// note that there is none. choose(key) is called when a button is pressed.
function popupBody(details, choose) {
  const body = el("div", "mcdk-region-popup-body");
  const rows = new Map();
  if (details.length) {
    body.append(el("h4", "", "Regioner her"));
    const list = el("ul", "mcdk-region-list");
    for (const d of details) {
      const row = el("button", "mcdk-region-row");
      row.type = "button";
      row.append(el("span", "mcdk-region-name", d.name), el("code", "", d.key));
      row.addEventListener("click", () => choose(d.key));
      rows.set(d.key, row);
      const item = el("li");
      item.append(row);
      list.append(item);
    }
    body.append(list);
    if (details.length > 1) body.append(el("p", "", "Tryk på et navn for at se området på kortet."));
  } else {
    body.append(el("h4", "", "Ingen region her"), el("p", "", "Stedet ligger uden for alle regioner på kortet."));
  }
  const more = el("p", "mcdk-region-more");
  const link = el("a", "", "Mangler dit område? Foreslå en region");
  link.href = EDITOR_URL;
  more.append(link);
  body.append(more);
  return { body, rows };
}

// Draws the region outlines on `map` and returns the view for clicked points:
//
//   show(latlng, res)  res is scopesForPoint()'s result for latlng: marks its
//                      regions, opens the popup that names them
//   clear()            removes the marks and the popup again
export function createRegionView(map, ds) {
  const outlines = addOutlines(map, ds);
  let marks = null, popup = null;

  function clear() {
    if (marks) { map.removeLayer(marks); marks = null; }
    if (popup) { map.closePopup(popup); popup = null; }
  }

  function show(latlng, res) {
    clear();
    outlines.closeTooltip();
    const details = hitDetails(ds, res.hits);
    const layers = new Map();
    marks = L.layerGroup().addTo(map);
    for (const f of res.features.features) {
      layers.set(f.properties.region, L.geoJSON(f, { interactive: false, style: HIT_STYLE }).addTo(marks));
    }
    const choose = key => {
      for (const [k, layer] of layers) {
        layer.setStyle(k === key ? CHOSEN_STYLE : HIT_STYLE);
        if (k === key) layer.bringToFront();
      }
      for (const [k, row] of rows) row.setAttribute("aria-pressed", k === key ? "true" : "false");
    };
    const { body, rows } = popupBody(details, choose);
    if (details.length) choose(details[0].key);
    // The left padding keeps the popup clear of the zoom buttons, which are
    // drawn on top of popups.
    popup = L.popup({ className: "mcdk-region-popup", minWidth: 190, maxWidth: 280, autoPanPaddingTopLeft: [56, 16], autoPanPaddingBottomRight: [16, 16] })
      .setLatLng(latlng)
      .setContent(body)
      .openOn(map);
  }

  return { show, clear };
}
