# Project Notes

- Stack: Vue 3 + TypeScript + Vite, installed with `pnpm`.
- Main app entry: `src/main.ts` mounts `src/App.vue`, which renders `src/components/PoiMap.vue`.
- Map/UI: single-page MapLibre GL app with a fixed left info panel, central map, optional right-side iframe panel for selected events/stations.
- Core logic lives in `src/components/PoiMap.vue`; data transformation helpers live in `src/lib/poiToGeoJson.ts`; shared POI types live in `src/types/poi.ts`.
- Data comes from `public/config.json`, which currently defaults to static `public/locationsData.json` and `public/stationsData.json`, but also includes proxy/live URL slots.
- Features loaded today: clustered POI markers, organization/district/text filtering, URL state sync (`poi`, `event`, `org`, `district`, hash for map view), Nominatim place search, and basemap style switching stored in `localStorage`.
- Build/dev commands: `pnpm dev`, `pnpm build`, `pnpm preview`.
- Vite config uses `base: "./"`, so the built app is intended to work from a relative/static hosting path.
- There is an `src/nginx.conf` example for proxying Sanity-backed datasets, and `dist/` is present with a built output.
