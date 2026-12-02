# Open Shops Nearby

A zero-dependency web app that finds shops and services near any location and shows whether they are currently open using OpenStreetMap (Overpass) or the TomTom Search API.

## Features

- Switchable data source: **OpenStreetMap** (free, no key required) or **TomTom Search API** (commercial POI & opening-hours data using your own key stored locally in `localStorage`)
- Search by address, city, `lat, lon`, browser GPS (`Use My Location`), or by clicking anywhere on the map
- Radius (`500 m` to `5 km`), category, status (`Open now`, `Open or closed`, `All nearby`), and text filters
- Client-side schedule evaluation for OpenStreetMap `opening_hours` and TomTom `nextSevenDays` opening hours
- Interactive Leaflet map with Street Map, Satellite, and OpenStreetMap layers
- Light and dark theme toggle

## Local Usage

- Open `index.html` directly in a browser, or
- Run `start-app.cmd` on Windows to serve locally at `http://127.0.0.1:8765/` (enables browser GPS and standard HTTP referrer headers).
