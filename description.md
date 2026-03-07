# Milorg Map Specification

## Overview

This project is a Vue 3 + TypeScript application built with Vite and `pnpm`. It visualizes POIs from `data.json` on a MapLibre map and provides a detail workflow for inspecting POIs and their linked events.

## Stack

- Vue 3
- TypeScript
- Vite
- `pnpm`
- MapLibre GL JS

## Data Loading

- The runtime dataset URL is read from `public/config.json`.
- `public/config.json` defaults to a Sanity API dataset URL and can be pointed back to `public/data.json` if needed.
- The original source file remains at the repository root as `data.json`.
- The application reads the dataset from the top-level `result` array.
- Invalid coordinates are filtered out before features are added to the map.

## Map Behavior

- The app renders POIs as GeoJSON features in a single MapLibre source.
- POIs are filtered by the current map bounds before being sent to the map source.
- Off-screen POIs are not rendered, which prevents drawing the full dataset at once.
- Visible POIs are clustered.
- Clicking a cluster zooms into that cluster.
- Clicking a single POI opens its popup and fills the left-side detail panel.
- Clicking empty map space clears the current selection.
- The map includes navigation and scale controls.

## URL State

- The current map zoom, latitude, and longitude are written into the URL hash.
- The hash format is `#<zoom>/<lat>/<lng>`.
- The hash updates as the map view changes.
- Reloading the page restores the map to the location encoded in the hash.
- If the hash is missing or invalid, the map falls back to fitting the dataset bounds.

## Layout

- The desktop layout uses a left detail panel and a main map panel.
- The left panel is vertically scrollable and does not force the entire page or map to scroll.
- On smaller screens, the layout stacks vertically for mobile use.

## Left Detail Panel

- The left panel contains the application heading and loading/error state.
- The previous summary stat boxes were removed.
- The previous `Reset extent` control was removed.
- When a POI is selected, the panel shows:
  - slug
  - title
  - description
  - districts
  - organizations
  - linked events
- If no POI is selected, the panel shows an empty-state instruction message.

## Event List

- Each selected POI shows its linked events in a table.
- The event table includes:
  - date
  - title
  - action button
- Event dates are formatted for `nb-NO` locale display.
- If a POI has no linked events, the panel shows a fallback message.

## Event Viewer Panel

- Clicking an event opens a right-side event panel.
- The panel loads `https://norskmotstandsbevegelse.no/events/<slug>` in an iframe.
- The panel header shows:
  - event label
  - event title
  - formatted date
  - `Open in new tab` link
  - close `X` button
- The panel width is resizable on desktop by dragging its left edge.
- The resize interaction uses pointer capture so dragging remains reliable even if the pointer moves outside the handle.
- On mobile, the event panel becomes full width and the resize handle is hidden.

## Implementation Notes

- POI click resolution uses a stable `featureId` stored in feature properties.
- This avoids relying on rendered feature ids alone.
- The app currently builds successfully with `pnpm build`.
- The production build still emits a large chunk warning from Vite, but the build completes successfully.
