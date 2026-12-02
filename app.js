(() => {
  "use strict";

  const THEME_KEY = "open_shops_theme_v1";
  const PROVIDER_KEY = "open_shops_provider_v1";
  const TOMTOM_KEY_STORAGE = "open_shops_tomtom_key_v1";
  const OVERPASS_ENDPOINTS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
  ];
  const NOMINATIM_ENDPOINT = "https://nominatim.openstreetmap.org/search";
  const TOMTOM_NEARBY_ENDPOINT = "https://api.tomtom.com/search/2/nearbySearch/.json";
  const TOMTOM_GEOCODE_ENDPOINT = "https://api.tomtom.com/search/2/geocode";

  const TOMTOM_CATEGORY_SETS = {
    all: "9361,7315,9376,7326,7328,7332",
    food: "7332,9361",
    dining: "7315,9376",
    health: "7326",
    retail: "9361,7373",
    services: "7328",
  };

  const CATEGORY_CLAUSES = {
    all: (around) => [
      `nwr["shop"](${around});`,
      `nwr["amenity"~"^(pharmacy|cafe|restaurant|fast_food|bar|pub|bank|ice_cream)$"](${around});`,
    ],
    food: (around) => [
      `nwr["shop"~"^(supermarket|convenience|bakery|butcher|greengrocer|deli|grocery|beverages|alcohol|seafood|pastry|cheese)$"](${around});`,
    ],
    dining: (around) => [
      `nwr["amenity"~"^(cafe|restaurant|fast_food|bar|pub|ice_cream|food_court)$"](${around});`,
    ],
    health: (around) => [
      `nwr["amenity"~"^(pharmacy|clinic|dentist|doctors)$"](${around});`,
      `nwr["shop"~"^(chemist|optician|medical_supply|herbalist)$"](${around});`,
    ],
    retail: (around) => [
      `nwr["shop"~"^(clothes|shoes|electronics|books|department_store|mall|gift|jewelry|sports|toys|hardware|furniture|cosmetics|mobile_phone)$"](${around});`,
    ],
    services: (around) => [
      `nwr["amenity"~"^(bank|atm|post_office|bureau_de_change)$"](${around});`,
      `nwr["shop"~"^(hairdresser|beauty|laundry|dry_cleaning|repair|travel_agency|copyshop)$"](${around});`,
    ],
  };

  const state = {
    center: null, // { lat, lon, label }
    places: [],
    selectedId: null,
    activeAbort: null,
    isLoading: false,
    map: null,
    tileLayer: null,
    centerMarker: null,
    radiusCircle: null,
    markerLayer: null,
    markersById: new Map(),
  };

  const el = {
    form: document.getElementById("location-form"),
    locationInput: document.getElementById("location-input"),
    searchBtn: document.getElementById("search-area-btn"),
    geolocateBtn: document.getElementById("geolocate-btn"),
    radiusSelect: document.getElementById("radius-select"),
    categorySelect: document.getElementById("category-select"),
    statusFilter: document.getElementById("status-filter"),
    providerSelect: document.getElementById("provider-select"),
    tomtomConfig: document.getElementById("tomtom-config"),
    tomtomKeyInput: document.getElementById("tomtom-key-input"),
    saveTomtomKeyBtn: document.getElementById("save-tomtom-key"),
    clearTomtomKeyBtn: document.getElementById("clear-tomtom-key"),
    nameFilter: document.getElementById("name-filter"),
    statusBanner: document.getElementById("status-banner"),
    resultsSummary: document.getElementById("results-summary"),
    currentTimeLabel: document.getElementById("current-time-label"),
    shopList: document.getElementById("shop-list"),
    emptyState: document.getElementById("empty-state"),
    mapContainer: document.getElementById("map"),
    mapFallback: document.getElementById("map-fallback"),
    themeToggle: document.getElementById("theme-toggle"),
    themeIcon: document.getElementById("theme-icon"),
  };

  function applyTheme(theme) {
    const isDark = theme === "dark";
    document.documentElement.setAttribute("data-theme", isDark ? "dark" : "light");
    el.themeIcon.textContent = isDark ? "☀️" : "🌙";
    el.themeToggle.setAttribute(
      "aria-label",
      isDark ? "Switch to light mode" : "Switch to dark mode"
    );
  }

  function loadTheme() {
    try {
      const saved = localStorage.getItem(THEME_KEY);
      if (saved === "dark" || saved === "light") return saved;
    } catch {
      // Ignore storage errors.
    }
    return window.matchMedia &&
      window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light";
  }

  function toggleTheme() {
    const isDark = document.documentElement.getAttribute("data-theme") === "dark";
    const next = isDark ? "light" : "dark";
    applyTheme(next);
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      // Ignore storage errors.
    }
  }

  function setBanner(message, isError = false) {
    el.statusBanner.textContent = message;
    el.statusBanner.classList.toggle("error", isError);
  }

  function setLoading(loading) {
    state.isLoading = loading;
    el.searchBtn.disabled = loading;
    el.geolocateBtn.disabled = loading;
    el.searchBtn.textContent = loading ? "Searching..." : "Find Shops";
  }

  function parseCoordinates(text) {
    const match = /^\s*(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)\s*$/.exec(text);
    if (!match) return null;
    const lat = Number(match[1]);
    const lon = Number(match[2]);
    if (
      Number.isNaN(lat) ||
      Number.isNaN(lon) ||
      lat < -90 ||
      lat > 90 ||
      lon < -180 ||
      lon > 180
    ) {
      return null;
    }
    return { lat, lon };
  }

  function haversineMeters(lat1, lon1, lat2, lon2) {
    const R = 6371000;
    const toRad = (deg) => (deg * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function formatDistance(meters) {
    if (meters < 1000) return `${Math.round(meters)} m`;
    return `${(meters / 1000).toFixed(2)} km`;
  }

  function sanitizeHttpUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== "string") return null;
    const candidate = rawUrl.trim();
    if (!candidate) return null;
    const withScheme = /^https?:\/\//i.test(candidate)
      ? candidate
      : `https://${candidate}`;
    try {
      const parsed = new URL(withScheme);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return parsed.href;
      }
    } catch {
      return null;
    }
    return null;
  }

  function formatCategoryTag(tags) {
    const raw = tags.shop || tags.amenity || "shop";
    return raw.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  }

  function formatAddress(tags) {
    const parts = [];
    const streetLine = [tags["addr:street"], tags["addr:housenumber"]]
      .filter(Boolean)
      .join(" ");
    if (streetLine) parts.push(streetLine);
    if (tags["addr:suburb"] || tags["addr:neighbourhood"]) {
      parts.push(tags["addr:suburb"] || tags["addr:neighbourhood"]);
    }
    if (tags["addr:city"]) parts.push(tags["addr:city"]);
    return parts.join(", ");
  }

  function initMap() {
    if (typeof window.L === "undefined") {
      el.mapContainer.hidden = true;
      el.mapFallback.hidden = false;
      return;
    }

    state.map = window.L.map(el.mapContainer).setView([20, 0], 2);

    const esriStreets = window.L.tileLayer(
      "https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}",
      {
        maxZoom: 19,
        attribution:
          "Tiles &copy; Esri &mdash; Source: Esri, DeLorme, NAVTEQ, USGS, Intermap, iPC, NRCAN, Esri Japan, METI, Esri China (Hong Kong), Esri (Thailand), TomTom",
      }
    );

    const esriSatellite = window.L.tileLayer(
      "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
      {
        maxZoom: 19,
        attribution: "Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics",
      }
    );

    const baseLayers = {
      "Street Map": esriStreets,
      Satellite: esriSatellite,
    };

    // Standard OSM tiles require an HTTP Referer and return 403 over file://.
    if (window.location.protocol !== "file:") {
      baseLayers["OpenStreetMap"] = window.L.tileLayer(
        "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
        {
          maxZoom: 19,
          attribution:
            '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
        }
      );
    }

    state.tileLayer = esriStreets.addTo(state.map);
    window.L.control.layers(baseLayers, null, { position: "topright" }).addTo(state.map);

    state.markerLayer = window.L.layerGroup().addTo(state.map);

    state.map.on("click", (event) => {
      const { lat, lng } = event.latlng;
      const roundedLat = Number(lat.toFixed(5));
      const roundedLon = Number(lng.toFixed(5));
      el.locationInput.value = `${roundedLat}, ${roundedLon}`;
      searchAround(roundedLat, roundedLon, `${roundedLat}, ${roundedLon}`);
    });
  }

  function updateMapCenter(lat, lon, radiusMeters) {
    if (!state.map) return;

    if (state.centerMarker) state.centerMarker.remove();
    if (state.radiusCircle) state.radiusCircle.remove();

    state.centerMarker = window.L.circleMarker([lat, lon], {
      radius: 7,
      color: "#1d4ed8",
      weight: 2,
      fillColor: "#3b82f6",
      fillOpacity: 0.9,
    })
      .addTo(state.map)
      .bindPopup("Search center");

    state.radiusCircle = window.L.circle([lat, lon], {
      radius: radiusMeters,
      color: "#2563eb",
      weight: 1.5,
      fillColor: "#3b82f6",
      fillOpacity: 0.08,
    }).addTo(state.map);

    state.map.fitBounds(state.radiusCircle.getBounds(), { padding: [24, 24] });
  }

  function buildOverpassQuery(lat, lon, radiusMeters, categoryKey) {
    const around = `around:${radiusMeters},${lat},${lon}`;
    const builder = CATEGORY_CLAUSES[categoryKey] || CATEGORY_CLAUSES.all;
    const clauses = builder(around).join("\n  ");
    return `
[out:json][timeout:25];
(
  ${clauses}
);
out center tags;
`.trim();
  }

  async function fetchOverpass(query, signal) {
    let lastError = null;
    for (const endpoint of OVERPASS_ENDPOINTS) {
      try {
        const response = await fetch(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
          },
          body: `data=${encodeURIComponent(query)}`,
          signal,
        });
        if (!response.ok) {
          throw new Error(`Overpass returned HTTP ${response.status}`);
        }
        return await response.json();
      } catch (err) {
        if (err.name === "AbortError") throw err;
        lastError = err;
      }
    }
    throw lastError || new Error("Overpass API failed");
  }

  function getTomTomKey() {
    const fromInput = el.tomtomKeyInput.value.trim();
    if (fromInput) return fromInput;
    try {
      return localStorage.getItem(TOMTOM_KEY_STORAGE) || "";
    } catch {
      return "";
    }
  }

  function syncProviderUi() {
    const isTomTom = el.providerSelect.value === "tomtom";
    el.tomtomConfig.hidden = !isTomTom;
  }

  async function fetchTomTomNearby(lat, lon, radiusMeters, categoryKey, apiKey, signal) {
    const params = new URLSearchParams({
      key: apiKey,
      lat: String(lat),
      lon: String(lon),
      radius: String(radiusMeters),
      limit: "100",
      openingHours: "nextSevenDays",
      timeZone: "iana",
    });

    const categorySet = TOMTOM_CATEGORY_SETS[categoryKey] || TOMTOM_CATEGORY_SETS.all;
    if (categorySet) {
      params.set("categorySet", categorySet);
    }

    const response = await fetch(`${TOMTOM_NEARBY_ENDPOINT}?${params.toString()}`, {
      signal,
    });
    if (response.status === 401 || response.status === 403) {
      throw new Error("Invalid or unauthorized TomTom API key");
    }
    if (!response.ok) {
      throw new Error(`TomTom returned HTTP ${response.status}`);
    }
    return response.json();
  }

  async function geocodeAddress(query, signal) {
    if (el.providerSelect.value === "tomtom") {
      const apiKey = getTomTomKey();
      if (apiKey) {
        const params = new URLSearchParams({ key: apiKey, limit: "1" });
        const url = `${TOMTOM_GEOCODE_ENDPOINT}/${encodeURIComponent(query)}.json?${params.toString()}`;
        const response = await fetch(url, { signal });
        if (response.ok) {
          const data = await response.json();
          const top = Array.isArray(data.results) ? data.results[0] : null;
          if (top && top.position) {
            return {
              lat: Number(top.position.lat),
              lon: Number(top.position.lon),
              label: top.address?.freeformAddress || query,
            };
          }
          return null;
        }
      }
    }

    const url = `${NOMINATIM_ENDPOINT}?format=jsonv2&limit=1&q=${encodeURIComponent(
      query
    )}`;
    const response = await fetch(url, {
      headers: { Accept: "application/json" },
      signal,
    });
    if (!response.ok) {
      throw new Error(`Location lookup returned HTTP ${response.status}`);
    }
    const results = await response.json();
    if (!Array.isArray(results) || results.length === 0) {
      return null;
    }
    const top = results[0];
    return {
      lat: Number(top.lat),
      lon: Number(top.lon),
      label: top.display_name || query,
    };
  }

  function normalizeTomTomPlaces(results, originLat, originLon) {
    const now = new Date();
    const places = [];

    for (const item of results) {
      const lat = item.position?.lat;
      const lon = item.position?.lon;
      if (typeof lat !== "number" || typeof lon !== "number") continue;

      const poi = item.poi || {};
      const rawCat =
        Array.isArray(poi.categories) && poi.categories.length > 0
          ? poi.categories[0]
          : "shop";
      const category = rawCat.replace(/\b\w/g, (c) => c.toUpperCase());
      const hoursEval = window.OpeningHoursParser.evaluateTomTomOpeningHours(
        poi.openingHours,
        poi.timeZone?.ianaId,
        now
      );

      places.push({
        id: `tt:${item.id || `${lat},${lon}`}`,
        name: poi.name || `${category} (unnamed)`,
        category,
        lat,
        lon,
        distance:
          typeof item.dist === "number"
            ? item.dist
            : haversineMeters(originLat, originLon, lat, lon),
        address: item.address?.freeformAddress || "",
        phone: poi.phone || "",
        website: sanitizeHttpUrl(poi.url || ""),
        openingRaw: hoursEval.summary,
        status: hoursEval.status,
        statusLabel: hoursEval.label,
      });
    }

    return places;
  }

  function normalizePlaces(elements, originLat, originLon) {
    const seen = new Set();
    const now = new Date();
    const places = [];

    for (const item of elements) {
      const uid = `${item.type}:${item.id}`;
      if (seen.has(uid)) continue;
      seen.add(uid);

      const lat = typeof item.lat === "number" ? item.lat : item.center?.lat;
      const lon = typeof item.lon === "number" ? item.lon : item.center?.lon;
      if (typeof lat !== "number" || typeof lon !== "number") continue;

      const tags = item.tags || {};
      const category = formatCategoryTag(tags);
      const name = tags.name || tags.brand || `${category} (unnamed)`;
      const openingRaw = tags.opening_hours || "";
      const hoursEval = window.OpeningHoursParser.evaluateOpeningHours(
        openingRaw,
        now
      );

      places.push({
        id: uid,
        name,
        category,
        lat,
        lon,
        distance: haversineMeters(originLat, originLon, lat, lon),
        address: formatAddress(tags),
        phone: tags.phone || tags["contact:phone"] || "",
        website: sanitizeHttpUrl(tags.website || tags["contact:website"] || ""),
        openingRaw,
        status: hoursEval.status,
        statusLabel: hoursEval.label,
      });
    }

    return places;
  }

  function getFilteredPlaces() {
    const statusMode = el.statusFilter.value;
    const textQuery = el.nameFilter.value.trim().toLowerCase();

    const statusOrder = { open: 0, unknown: 1, closed: 2 };

    return state.places
      .filter((place) => {
        if (statusMode === "open" && place.status !== "open") return false;
        if (statusMode === "known" && place.status === "unknown") return false;
        if (textQuery) {
          const hay = `${place.name} ${place.category} ${place.address}`.toLowerCase();
          if (!hay.includes(textQuery)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        const rankDiff = statusOrder[a.status] - statusOrder[b.status];
        if (rankDiff !== 0) return rankDiff;
        return a.distance - b.distance;
      });
  }

  function markerColorForStatus(status) {
    if (status === "open") return "#16a34a";
    if (status === "closed") return "#dc2626";
    return "#64748b";
  }

  function selectPlace(placeId, panMap = true) {
    state.selectedId = placeId;

    Array.from(el.shopList.children).forEach((card) => {
      card.classList.toggle("selected", card.dataset.id === placeId);
    });

    const marker = state.markersById.get(placeId);
    if (marker && state.map) {
      if (panMap) {
        state.map.panTo(marker.getLatLng());
      }
      marker.openPopup();
    }
  }

  function renderMarkers(places) {
    if (!state.map || !state.markerLayer) return;

    state.markerLayer.clearLayers();
    state.markersById.clear();

    places.forEach((place) => {
      const color = markerColorForStatus(place.status);
      const marker = window.L.circleMarker([place.lat, place.lon], {
        radius: 7,
        color: "#ffffff",
        weight: 1.5,
        fillColor: color,
        fillOpacity: 0.92,
      });

      const popupRoot = document.createElement("div");
      const titleEl = document.createElement("strong");
      titleEl.textContent = place.name;
      const infoEl = document.createElement("div");
      infoEl.textContent = `${place.category} · ${place.statusLabel}`;
      popupRoot.append(titleEl, infoEl);
      if (place.openingRaw) {
        const hoursEl = document.createElement("div");
        hoursEl.textContent = place.openingRaw;
        popupRoot.appendChild(hoursEl);
      }

      marker.bindPopup(popupRoot);
      marker.on("click", () => {
        selectPlace(place.id, false);
        const card = el.shopList.querySelector(`[data-id="${CSS.escape(place.id)}"]`);
        if (card) {
          card.scrollIntoView({ behavior: "smooth", block: "nearest" });
        }
      });

      marker.addTo(state.markerLayer);
      state.markersById.set(place.id, marker);
    });
  }

  function renderList(places) {
    el.shopList.innerHTML = "";
    const fragment = document.createDocumentFragment();

    places.forEach((place) => {
      const li = document.createElement("li");
      li.className = `shop-card${state.selectedId === place.id ? " selected" : ""}`;
      li.dataset.id = place.id;
      li.tabIndex = 0;

      li.addEventListener("click", (event) => {
        if (event.target.closest("a")) return;
        selectPlace(place.id, true);
      });
      li.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          selectPlace(place.id, true);
        }
      });

      const head = document.createElement("div");
      head.className = "shop-head";
      const nameEl = document.createElement("h3");
      nameEl.className = "shop-name";
      nameEl.textContent = place.name;
      const distEl = document.createElement("span");
      distEl.className = "shop-distance";
      distEl.textContent = formatDistance(place.distance);
      head.append(nameEl, distEl);

      const badges = document.createElement("div");
      badges.className = "badges";
      const statusBadge = document.createElement("span");
      statusBadge.className = `badge badge-${place.status}`;
      statusBadge.textContent = place.statusLabel;
      const typeBadge = document.createElement("span");
      typeBadge.className = "badge badge-type";
      typeBadge.textContent = place.category;
      badges.append(statusBadge, typeBadge);

      li.append(head, badges);

      if (place.openingRaw) {
        const hoursEl = document.createElement("p");
        hoursEl.className = "shop-meta";
        hoursEl.textContent = `Hours: ${place.openingRaw}`;
        li.appendChild(hoursEl);
      }

      if (place.address) {
        const addrEl = document.createElement("p");
        addrEl.className = "shop-meta";
        addrEl.textContent = place.address;
        li.appendChild(addrEl);
      }

      if (place.phone) {
        const phoneEl = document.createElement("p");
        phoneEl.className = "shop-meta";
        phoneEl.textContent = `Phone: ${place.phone}`;
        li.appendChild(phoneEl);
      }

      const links = document.createElement("div");
      links.className = "shop-links";

      const osmLink = document.createElement("a");
      osmLink.href = `https://www.openstreetmap.org/?mlat=${place.lat}&mlon=${place.lon}#map=18/${place.lat}/${place.lon}`;
      osmLink.target = "_blank";
      osmLink.rel = "noopener noreferrer";
      osmLink.textContent = "OpenStreetMap";
      links.appendChild(osmLink);

      const dirLink = document.createElement("a");
      dirLink.href = `https://www.google.com/maps/search/?api=1&query=${place.lat},${place.lon}`;
      dirLink.target = "_blank";
      dirLink.rel = "noopener noreferrer";
      dirLink.textContent = "Directions";
      links.appendChild(dirLink);

      if (place.website) {
        const webLink = document.createElement("a");
        webLink.href = place.website;
        webLink.target = "_blank";
        webLink.rel = "noopener noreferrer";
        webLink.textContent = "Website";
        links.appendChild(webLink);
      }

      li.appendChild(links);
      fragment.appendChild(li);
    });

    el.shopList.appendChild(fragment);
  }

  function render() {
    const filtered = getFilteredPlaces();
    const openCount = state.places.filter((p) => p.status === "open").length;

    el.resultsSummary.textContent = `${filtered.length} shown (${openCount} open / ${state.places.length} total nearby)`;
    el.currentTimeLabel.textContent = new Date().toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
    el.emptyState.hidden = filtered.length > 0 || !state.center;

    renderList(filtered);
    renderMarkers(filtered);
  }

  async function searchAround(lat, lon, label) {
    const provider = el.providerSelect.value || "osm";
    const apiKey = provider === "tomtom" ? getTomTomKey() : "";

    if (provider === "tomtom" && !apiKey) {
      state.center = { lat, lon, label };
      updateMapCenter(lat, lon, Number(el.radiusSelect.value) || 1000);
      syncProviderUi();
      setBanner("Paste your TomTom API key and click Save Key to search with TomTom.", true);
      el.tomtomKeyInput.focus();
      return;
    }

    if (state.activeAbort) {
      state.activeAbort.abort();
    }
    const controller = new AbortController();
    state.activeAbort = controller;

    const radiusMeters = Number(el.radiusSelect.value) || 1000;
    const categoryKey = el.categorySelect.value || "all";

    state.center = { lat, lon, label };
    state.selectedId = null;
    updateMapCenter(lat, lon, radiusMeters);

    const providerLabel = provider === "tomtom" ? "TomTom" : "OpenStreetMap";
    setLoading(true);
    setBanner(`Searching ${providerLabel} within ${formatDistance(radiusMeters)} of ${label}...`);

    try {
      if (provider === "tomtom") {
        const data = await fetchTomTomNearby(
          lat,
          lon,
          radiusMeters,
          categoryKey,
          apiKey,
          controller.signal
        );
        state.places = normalizeTomTomPlaces(data.results || [], lat, lon);
      } else {
        const query = buildOverpassQuery(lat, lon, radiusMeters, categoryKey);
        const data = await fetchOverpass(query, controller.signal);
        state.places = normalizePlaces(data.elements || [], lat, lon);
      }
      render();

      const openCount = state.places.filter((p) => p.status === "open").length;
      setBanner(
        `[${providerLabel}] Found ${state.places.length} nearby places (${openCount} confirmed open now) around ${label}.`
      );
    } catch (err) {
      if (err.name === "AbortError") return;
      state.places = [];
      render();
      setBanner(
        `Could not load ${providerLabel} shops (${err.message}). Please try again.`,
        true
      );
    } finally {
      if (state.activeAbort === controller) {
        state.activeAbort = null;
        setLoading(false);
      }
    }
  }

  async function handleFormSubmit(event) {
    event.preventDefault();
    const raw = el.locationInput.value.trim();

    if (!raw) {
      if (state.center) {
        searchAround(state.center.lat, state.center.lon, state.center.label);
      } else {
        setBanner("Enter an address/city, click the map, or click Use My Location.", true);
      }
      return;
    }

    const coords = parseCoordinates(raw);
    if (coords) {
      searchAround(coords.lat, coords.lon, `${coords.lat}, ${coords.lon}`);
      return;
    }

    if (state.activeAbort) {
      state.activeAbort.abort();
    }
    const controller = new AbortController();
    state.activeAbort = controller;

    setLoading(true);
    setBanner(`Looking up "${raw}"...`);

    try {
      const match = await geocodeAddress(raw, controller.signal);
      if (state.activeAbort === controller) {
        state.activeAbort = null;
      }
      if (!match) {
        setLoading(false);
        setBanner(`Could not find location "${raw}". Try a city name or coordinates.`, true);
        return;
      }
      await searchAround(match.lat, match.lon, match.label);
    } catch (err) {
      if (err.name === "AbortError") return;
      setLoading(false);
      setBanner(`Location lookup failed (${err.message}). Try entering lat, lon directly.`, true);
    }
  }

  function handleGeolocate() {
    if (!navigator.geolocation) {
      setBanner("Geolocation is not supported by this browser. Enter an address or click the map.", true);
      return;
    }

    setLoading(true);
    setBanner("Getting your current location...");

    navigator.geolocation.getCurrentPosition(
      (position) => {
        const lat = Number(position.coords.latitude.toFixed(5));
        const lon = Number(position.coords.longitude.toFixed(5));
        el.locationInput.value = `${lat}, ${lon}`;
        searchAround(lat, lon, "your current location");
      },
      (err) => {
        setLoading(false);
        const hint =
          window.location.protocol === "file:"
            ? " Some browsers block GPS on file:// URLs — enter an address or click on the map instead."
            : " Enter an address or click on the map instead.";
        setBanner(`Could not access location (${err.message}).${hint}`, true);
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
    );
  }

  function init() {
    applyTheme(loadTheme());

    try {
      const savedProvider = localStorage.getItem(PROVIDER_KEY);
      if (savedProvider === "tomtom" || savedProvider === "osm") {
        el.providerSelect.value = savedProvider;
      }
      const savedKey = localStorage.getItem(TOMTOM_KEY_STORAGE);
      if (savedKey) {
        el.tomtomKeyInput.value = savedKey;
      }
    } catch {
      // Ignore storage errors.
    }
    syncProviderUi();

    initMap();

    el.themeToggle.addEventListener("click", toggleTheme);
    el.form.addEventListener("submit", handleFormSubmit);
    el.geolocateBtn.addEventListener("click", handleGeolocate);

    el.providerSelect.addEventListener("change", () => {
      const provider = el.providerSelect.value;
      try {
        localStorage.setItem(PROVIDER_KEY, provider);
      } catch {
        // Ignore storage errors.
      }
      syncProviderUi();
      if (provider === "tomtom" && !getTomTomKey()) {
        setBanner("Paste your TomTom API key and click Save Key to search with TomTom.");
        el.tomtomKeyInput.focus();
        return;
      }
      if (state.center) {
        searchAround(state.center.lat, state.center.lon, state.center.label);
      }
    });

    el.saveTomtomKeyBtn.addEventListener("click", () => {
      const key = el.tomtomKeyInput.value.trim();
      if (!key) {
        setBanner("Enter a TomTom API key before saving.", true);
        el.tomtomKeyInput.focus();
        return;
      }
      try {
        localStorage.setItem(TOMTOM_KEY_STORAGE, key);
      } catch {
        // Ignore storage errors.
      }
      setBanner("TomTom API key saved locally.");
      if (state.center && el.providerSelect.value === "tomtom") {
        searchAround(state.center.lat, state.center.lon, state.center.label);
      }
    });

    el.clearTomtomKeyBtn.addEventListener("click", () => {
      el.tomtomKeyInput.value = "";
      try {
        localStorage.removeItem(TOMTOM_KEY_STORAGE);
      } catch {
        // Ignore storage errors.
      }
      setBanner("TomTom API key cleared.");
    });

    el.radiusSelect.addEventListener("change", () => {
      if (state.center) {
        searchAround(state.center.lat, state.center.lon, state.center.label);
      }
    });

    el.categorySelect.addEventListener("change", () => {
      if (state.center) {
        searchAround(state.center.lat, state.center.lon, state.center.label);
      }
    });

    el.statusFilter.addEventListener("change", render);
    el.nameFilter.addEventListener("input", render);
  }

  init();
})();
