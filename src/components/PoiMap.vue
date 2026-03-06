<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import maplibregl from 'maplibre-gl'

import {
  asFeatureCollection,
  datasetToFeatureCollection,
  filterFeaturesByBounds,
  getDatasetBounds,
  toLngLat,
} from '../lib/poiToGeoJson'
import type { PoiDataset, PoiEvent, PoiFeature, PoiFeatureCollection } from '../types/poi'

const SOURCE_ID = 'pois'
const CLUSTERS_LAYER_ID = 'poi-clusters'
const CLUSTER_COUNT_LAYER_ID = 'poi-cluster-count'
const POINTS_LAYER_ID = 'poi-points'
const BASEMAP_STYLE = 'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json'

const mapElement = ref<HTMLDivElement | null>(null)
const map = shallowRef<maplibregl.Map | null>(null)
const visibleCount = ref(0)
const selectedFeature = ref<PoiFeature | null>(null)
const popup = shallowRef<maplibregl.Popup | null>(null)
const loading = ref(true)
const loadError = ref('')
const allFeatures = ref<PoiFeature[]>([])
const activeEvent = ref<PoiEvent | null>(null)
const eventPanelWidth = ref(50)

let isResizingEventPanel = false

let updateFrame = 0

const totalCount = computed(() => allFeatures.value.length)
const hiddenCount = computed(() => Math.max(totalCount.value - visibleCount.value, 0))
const selectedDescription = computed(() => selectedFeature.value?.properties.description ?? 'No description available.')
const activeEventUrl = computed(() => {
  if (!activeEvent.value) {
    return ''
  }

  return `https://norskmotstandsbevegelse.no/events/${activeEvent.value.slug}`
})
const eventPanelStyle = computed(() => ({
  width: `min(${eventPanelWidth.value}vw, 960px)`,
}))

async function loadDataset(): Promise<void> {
  const response = await fetch(`${import.meta.env.BASE_URL}data.json`)
  if (!response.ok) {
    throw new Error(`Unable to load data.json (${response.status})`)
  }

  const dataset = (await response.json()) as PoiDataset
  allFeatures.value = datasetToFeatureCollection(dataset).features
}

function setVisibleFeatures(nextFeatures: PoiFeature[]): void {
  visibleCount.value = nextFeatures.length

  const source = map.value?.getSource(SOURCE_ID) as maplibregl.GeoJSONSource | undefined
  if (!source) {
    return
  }

  const collection: PoiFeatureCollection = asFeatureCollection(nextFeatures)
  source.setData(collection)
}

function updateVisibleFeatures(): void {
  if (!map.value) {
    return
  }

  const currentBounds = map.value.getBounds()
  const nextFeatures = filterFeaturesByBounds(allFeatures.value, currentBounds)
  setVisibleFeatures(nextFeatures)
}

function queueVisibleFeatureUpdate(): void {
  cancelAnimationFrame(updateFrame)
  updateFrame = requestAnimationFrame(() => {
    updateVisibleFeatures()
  })
}

function resetView(): void {
  if (!allFeatures.value.length) {
    return
  }

  map.value?.fitBounds(getDatasetBounds(allFeatures.value), {
    padding: 56,
    duration: 800,
  })
}

function closeDetails(): void {
  selectedFeature.value = null
  activeEvent.value = null
  popup.value?.remove()
  popup.value = null
}

function openEvent(event: PoiEvent): void {
  activeEvent.value = event
}

function closeEventPanel(): void {
  activeEvent.value = null
}

function clampEventPanelWidth(nextWidth: number): number {
  return Math.min(Math.max(nextWidth, 32), 90)
}

function startEventPanelResize(): void {
  isResizingEventPanel = true
  document.body.style.cursor = 'col-resize'
  document.body.style.userSelect = 'none'
}

function stopEventPanelResize(): void {
  isResizingEventPanel = false
  document.body.style.cursor = ''
  document.body.style.userSelect = ''
}

function handlePointerMove(event: PointerEvent): void {
  if (!isResizingEventPanel) {
    return
  }

  const nextWidth = ((window.innerWidth - event.clientX) / window.innerWidth) * 100
  eventPanelWidth.value = clampEventPanelWidth(nextWidth)
}

function formatEventDate(date: string): string {
  const parsed = new Date(date)
  if (Number.isNaN(parsed.getTime())) {
    return date
  }

  return new Intl.DateTimeFormat('nb-NO', {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
  }).format(parsed)
}

function formatList(values: string[]): string {
  return values.length ? values.join(', ') : 'None'
}

function openFeaturePopup(feature: PoiFeature): void {
  const currentMap = map.value
  if (!currentMap) {
    return
  }

  selectedFeature.value = feature
  activeEvent.value = null
  popup.value?.remove()
  popup.value = null

  const [lng, lat] = feature.geometry.coordinates
  const popupHtml = [
    `<section class="popup-card">`,
    `<p class="popup-kicker">${feature.properties.slug}</p>`,
    `<h3>${feature.properties.title}</h3>`,
    `<p>${feature.properties.description || 'No description available.'}</p>`,
    `<p><strong>Districts:</strong> ${formatList(feature.properties.districts)}</p>`,
    `<p><strong>Organizations:</strong> ${formatList(feature.properties.organizations)}</p>`,
    `</section>`,
  ].join('')

  popup.value = new maplibregl.Popup({
    closeButton: false,
    closeOnMove: false,
    maxWidth: '320px',
    offset: 16,
  })
    .setLngLat(toLngLat([lng, lat]))
    .setHTML(popupHtml)
    .addTo(currentMap)
}

function findFeatureById(id: string | number | undefined): PoiFeature | null {
  if (typeof id === 'number') {
    return allFeatures.value[id] ?? null
  }

  if (typeof id !== 'string') {
    return null
  }

  return allFeatures.value.find((feature) => feature.id === id || feature.properties.featureId === id) ?? null
}

function initializeMap(): void {
  if (!mapElement.value || !allFeatures.value.length) {
    return
  }

  const datasetBounds = getDatasetBounds(allFeatures.value)

  const instance = new maplibregl.Map({
    container: mapElement.value,
    style: BASEMAP_STYLE,
    bounds: datasetBounds,
    fitBoundsOptions: {
      padding: 56,
      maxZoom: 8,
    },
  })

  instance.addControl(new maplibregl.NavigationControl(), 'top-right')
  instance.addControl(new maplibregl.ScaleControl({ maxWidth: 120, unit: 'metric' }), 'bottom-right')

  instance.on('load', () => {
    instance.addSource(SOURCE_ID, {
      type: 'geojson',
      data: asFeatureCollection([]),
      cluster: true,
      clusterRadius: 42,
      clusterMaxZoom: 11,
    })

    instance.addLayer({
      id: CLUSTERS_LAYER_ID,
      type: 'circle',
      source: SOURCE_ID,
      filter: ['has', 'point_count'],
      paint: {
        'circle-color': '#24445c',
        'circle-radius': ['step', ['get', 'point_count'], 17, 10, 21, 25, 27],
        'circle-stroke-color': '#f7f2e8',
        'circle-stroke-width': 2,
        'circle-opacity': 0.9,
      },
    })

    instance.addLayer({
      id: CLUSTER_COUNT_LAYER_ID,
      type: 'symbol',
      source: SOURCE_ID,
      filter: ['has', 'point_count'],
      layout: {
        'text-field': ['get', 'point_count_abbreviated'],
        'text-size': 12,
        'text-font': ['Arial Unicode MS Bold'],
      },
      paint: {
        'text-color': '#fffdf7',
      },
    })

    instance.addLayer({
      id: POINTS_LAYER_ID,
      type: 'circle',
      source: SOURCE_ID,
      filter: ['!', ['has', 'point_count']],
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 3, 4.5, 8, 8.5, 12, 11],
        'circle-color': ['coalesce', ['get', 'color'], '#355c7d'],
        'circle-stroke-color': '#fffaf0',
        'circle-stroke-width': 1.5,
        'circle-opacity': 0.9,
      },
    })

    queueVisibleFeatureUpdate()
  })

  instance.on('moveend', queueVisibleFeatureUpdate)
  instance.on('zoomend', queueVisibleFeatureUpdate)

  instance.on('click', CLUSTERS_LAYER_ID, async (event) => {
    const clusterFeature = event.features?.[0]
    if (!clusterFeature || clusterFeature.geometry.type !== 'Point') {
      return
    }

    const clusterId = clusterFeature?.properties?.cluster_id
    if (typeof clusterId !== 'number') {
      return
    }

    const source = instance.getSource(SOURCE_ID) as maplibregl.GeoJSONSource | undefined
    if (!source) {
      return
    }

    const expansionZoom = await source.getClusterExpansionZoom(clusterId)
    const [lng, lat] = clusterFeature.geometry.coordinates
    if (typeof lng !== 'number' || typeof lat !== 'number') {
      return
    }

    instance.easeTo({
      center: toLngLat([lng, lat]),
      zoom: expansionZoom,
      duration: 500,
    })
  })

  instance.on('click', POINTS_LAYER_ID, (event) => {
    const clickedFeature = event.features?.[0]
    const featureId = clickedFeature?.properties?.featureId ?? clickedFeature?.id
    const feature = findFeatureById(featureId)
    if (!feature) {
      return
    }

    openFeaturePopup(feature)
  })

  instance.on('mouseenter', CLUSTERS_LAYER_ID, () => {
    instance.getCanvas().style.cursor = 'pointer'
  })
  instance.on('mouseleave', CLUSTERS_LAYER_ID, () => {
    instance.getCanvas().style.cursor = ''
  })
  instance.on('mouseenter', POINTS_LAYER_ID, () => {
    instance.getCanvas().style.cursor = 'pointer'
  })
  instance.on('mouseleave', POINTS_LAYER_ID, () => {
    instance.getCanvas().style.cursor = ''
  })

  instance.on('click', (event) => {
    const features = instance.queryRenderedFeatures(event.point, {
      layers: [CLUSTERS_LAYER_ID, POINTS_LAYER_ID],
    })

    if (!features.length) {
      closeDetails()
    }
  })

  map.value = instance
}

onMounted(() => {
  window.addEventListener('pointermove', handlePointerMove)
  window.addEventListener('pointerup', stopEventPanelResize)

  void (async () => {
    try {
      await loadDataset()
      initializeMap()
    } catch (error) {
      loadError.value = error instanceof Error ? error.message : 'Unable to load the point dataset.'
    } finally {
      loading.value = false
    }
  })()
})

onBeforeUnmount(() => {
  window.removeEventListener('pointermove', handlePointerMove)
  window.removeEventListener('pointerup', stopEventPanelResize)
  stopEventPanelResize()
  cancelAnimationFrame(updateFrame)
  closeDetails()
  map.value?.remove()
  map.value = null
})
</script>

<template>
  <div class="layout-shell">
    <aside class="info-panel">
      <div class="panel-copy">
        <p class="eyebrow">Milorg Atlas</p>
        <h1>Map the dataset without drawing the whole world at once.</h1>
        <p class="lede">
          The map renders POIs from <code>data.json</code> through a single GeoJSON source and only feeds MapLibre the features inside the current viewport.
        </p>
        <p v-if="loading" class="status-text">Loading dataset...</p>
        <p v-else-if="loadError" class="status-text error-text">{{ loadError }}</p>
      </div>

      <dl class="stats-grid">
        <div>
          <dt>Total valid points</dt>
          <dd>{{ totalCount }}</dd>
        </div>
        <div>
          <dt>Currently rendered</dt>
          <dd>{{ visibleCount }}</dd>
        </div>
        <div>
          <dt>Kept off-map</dt>
          <dd>{{ hiddenCount }}</dd>
        </div>
      </dl>

      <div class="panel-actions">
        <button type="button" :disabled="loading || !!loadError" @click="resetView">Reset extent</button>
        <button v-if="selectedFeature" type="button" class="ghost-button" @click="closeDetails">Clear selection</button>
      </div>

      <section v-if="selectedFeature" class="detail-card">
        <p class="eyebrow">{{ selectedFeature.properties.slug }}</p>
        <h2>{{ selectedFeature.properties.title }}</h2>
        <p>{{ selectedDescription }}</p>
        <dl class="detail-list">
          <div>
            <dt>Districts</dt>
            <dd>{{ selectedFeature.properties.districts.join(', ') || 'None' }}</dd>
          </div>
          <div>
            <dt>Organizations</dt>
            <dd>{{ selectedFeature.properties.organizations.join(', ') || 'None' }}</dd>
          </div>
        </dl>

        <div class="event-section">
          <div class="event-section-header">
            <h3>Events</h3>
            <span>{{ selectedFeature.properties.eventCount }}</span>
          </div>

          <div v-if="selectedFeature.properties.events.length" class="event-table-wrap">
            <table class="event-table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Title</th>
                  <th>Open</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="event in selectedFeature.properties.events" :key="event.slug">
                  <td>{{ formatEventDate(event.date) }}</td>
                  <td>{{ event.title }}</td>
                  <td>
                    <button type="button" class="event-link" @click="openEvent(event)">View</button>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <p v-else>No linked events for this point.</p>
        </div>
      </section>

      <section v-else class="detail-card muted">
        <h2>Inspect a point</h2>
        <p>Click a single POI or zoom into a cluster to see its title, districts, organizations, and event list.</p>
      </section>
    </aside>

    <main class="map-panel">
      <div ref="mapElement" class="map-canvas" />
      <div v-if="loading || loadError" class="map-overlay">
        <p>{{ loadError || 'Preparing map…' }}</p>
      </div>
    </main>

    <aside v-if="activeEvent" class="event-panel" :style="eventPanelStyle">
      <button
        type="button"
        class="event-panel-resizer"
        aria-label="Resize event panel"
        @pointerdown.prevent="startEventPanelResize"
      />

      <div class="event-panel-header">
        <div>
          <p class="eyebrow">Event</p>
          <h2>{{ activeEvent.title }}</h2>
          <p class="status-text">{{ formatEventDate(activeEvent.date) }}</p>
        </div>
        <div class="event-panel-actions">
          <a
            :href="activeEventUrl"
            class="open-external-link"
            target="_blank"
            rel="noreferrer"
          >
            Open in new tab
          </a>
          <button type="button" class="close-panel-button" aria-label="Close event panel" @click="closeEventPanel">
            <span aria-hidden="true">X</span>
          </button>
        </div>
      </div>

      <div class="event-frame-wrap">
        <iframe
          :src="activeEventUrl"
          :title="activeEvent.title"
          class="event-frame"
          loading="lazy"
          referrerpolicy="strict-origin-when-cross-origin"
        />
      </div>
    </aside>
  </div>
</template>

<style scoped>
.layout-shell {
  display: grid;
  min-height: 100vh;
  grid-template-columns: minmax(280px, 380px) minmax(0, 1fr);
  position: relative;
}

.info-panel {
  display: flex;
  flex-direction: column;
  gap: 1.25rem;
  padding: 1.5rem;
  background: linear-gradient(180deg, rgba(250, 245, 236, 0.94), rgba(239, 231, 214, 0.94));
  border-right: 1px solid rgba(36, 68, 92, 0.14);
  box-shadow: inset -1px 0 0 rgba(255, 255, 255, 0.45);
  z-index: 1;
}

.panel-copy h1,
.detail-card h2 {
  margin: 0;
  font-size: clamp(1.6rem, 2vw, 2.35rem);
  line-height: 1.05;
}

.panel-copy {
  display: grid;
  gap: 0.8rem;
}

.eyebrow {
  margin: 0;
  color: #7b5b3d;
  font-size: 0.75rem;
  font-weight: 700;
  letter-spacing: 0.2em;
  text-transform: uppercase;
}

.lede,
.detail-card p,
.status-text {
  margin: 0;
  color: #41505f;
  font-size: 0.99rem;
}

.error-text {
  color: #8a2f2f;
}

.stats-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 0.75rem;
  margin: 0;
}

.stats-grid div,
.detail-card,
.panel-actions button {
  border-radius: 18px;
}

.stats-grid div,
.detail-card {
  padding: 0.95rem 1rem;
  background: rgba(255, 252, 246, 0.72);
  border: 1px solid rgba(36, 68, 92, 0.1);
  box-shadow: 0 12px 30px rgba(92, 77, 59, 0.08);
}

.stats-grid dt,
.detail-list dt {
  margin: 0;
  color: #7b5b3d;
  font-size: 0.74rem;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.stats-grid dd,
.detail-list dd {
  margin: 0.35rem 0 0;
  color: #12202d;
}

.stats-grid dd {
  font-size: 1.5rem;
  font-weight: 700;
}

.panel-actions {
  display: flex;
  gap: 0.75rem;
  flex-wrap: wrap;
}

.panel-actions button {
  border: 1px solid rgba(36, 68, 92, 0.16);
  padding: 0.72rem 1rem;
  background: #24445c;
  color: #fffaf0;
  cursor: pointer;
  transition:
    transform 180ms ease,
    box-shadow 180ms ease,
    background 180ms ease;
  box-shadow: 0 10px 22px rgba(36, 68, 92, 0.16);
}

.panel-actions button:hover {
  transform: translateY(-1px);
  box-shadow: 0 14px 26px rgba(36, 68, 92, 0.2);
}

.panel-actions button:disabled {
  cursor: wait;
  transform: none;
  opacity: 0.6;
  box-shadow: 0 10px 22px rgba(36, 68, 92, 0.08);
}

.panel-actions .ghost-button {
  background: rgba(255, 250, 240, 0.88);
  color: #24445c;
}

.detail-card {
  display: grid;
  gap: 0.8rem;
}

.event-section {
  display: grid;
  gap: 0.75rem;
}

.event-section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
}

.event-section-header h3 {
  margin: 0;
  font-size: 1rem;
}

.event-section-header span {
  display: inline-grid;
  place-items: center;
  min-width: 2rem;
  min-height: 2rem;
  padding: 0.2rem 0.45rem;
  border-radius: 999px;
  background: #24445c;
  color: #fffaf0;
  font-weight: 700;
}

.event-table-wrap {
  overflow: auto;
  border-radius: 14px;
  border: 1px solid rgba(36, 68, 92, 0.12);
}

.event-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.93rem;
}

.event-table th,
.event-table td {
  padding: 0.7rem 0.75rem;
  text-align: left;
  vertical-align: top;
}

.event-table thead {
  background: rgba(36, 68, 92, 0.08);
}

.event-table tbody tr + tr {
  border-top: 1px solid rgba(36, 68, 92, 0.08);
}

.event-link,
.close-panel-button {
  border: 1px solid rgba(36, 68, 92, 0.18);
  border-radius: 999px;
  background: rgba(255, 250, 240, 0.96);
  color: #24445c;
  cursor: pointer;
}

.event-link {
  padding: 0.45rem 0.8rem;
  font-size: 0.88rem;
  font-weight: 700;
}

.event-panel {
  position: fixed;
  top: 0;
  right: 0;
  height: 100vh;
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  background: rgba(249, 244, 234, 0.98);
  border-left: 1px solid rgba(36, 68, 92, 0.14);
  box-shadow: -18px 0 45px rgba(27, 36, 48, 0.14);
  z-index: 5;
}

.event-panel-resizer {
  position: absolute;
  top: 0;
  left: -8px;
  width: 16px;
  height: 100%;
  padding: 0;
  border: 0;
  background: transparent;
  cursor: col-resize;
}

.event-panel-resizer::before {
  content: '';
  position: absolute;
  top: 50%;
  left: 6px;
  width: 4px;
  height: 56px;
  border-radius: 999px;
  background: rgba(36, 68, 92, 0.24);
  transform: translateY(-50%);
}

.event-panel-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 1rem;
  padding: 1.1rem 1.2rem;
  border-bottom: 1px solid rgba(36, 68, 92, 0.1);
}

.event-panel-header h2 {
  margin: 0;
  font-size: clamp(1.2rem, 2vw, 1.6rem);
}

.event-panel-actions {
  display: flex;
  align-items: center;
  gap: 0.75rem;
}

.open-external-link {
  display: inline-flex;
  align-items: center;
  min-height: 2.4rem;
  padding: 0.55rem 0.9rem;
  border: 1px solid rgba(36, 68, 92, 0.18);
  border-radius: 999px;
  background: rgba(255, 250, 240, 0.96);
  color: #24445c;
  font-size: 0.9rem;
  font-weight: 700;
  text-decoration: none;
}

.close-panel-button {
  display: inline-grid;
  place-items: center;
  width: 2.4rem;
  height: 2.4rem;
  padding: 0;
  font-size: 0.95rem;
  font-weight: 700;
}

.event-frame-wrap {
  min-height: 0;
  padding: 0.9rem;
}

.event-frame {
  width: 100%;
  height: 100%;
  border: 0;
  border-radius: 18px;
  background: #fff;
}

.detail-list {
  display: grid;
  gap: 0.8rem;
  margin: 0;
}

.detail-list div {
  display: grid;
  gap: 0.2rem;
}

.detail-card.muted {
  color: #566372;
}

.map-panel {
  position: relative;
  min-height: 60vh;
}

.map-canvas {
  position: absolute;
  inset: 0;
}

.map-overlay {
  position: absolute;
  inset: 1rem;
  display: grid;
  place-items: center;
  border-radius: 24px;
  background: rgba(245, 238, 225, 0.88);
  color: #24445c;
  text-align: center;
  backdrop-filter: blur(6px);
}

.map-overlay p {
  margin: 0;
  padding: 1rem 1.2rem;
  font-size: 1rem;
}

:global(.maplibregl-popup-content) {
  padding: 0;
  border-radius: 16px;
  background: rgba(255, 252, 246, 0.98);
  color: #1b2430;
  box-shadow: 0 18px 40px rgba(27, 36, 48, 0.18);
}

:global(.maplibregl-popup-tip) {
  border-top-color: rgba(255, 252, 246, 0.98);
}

:global(.popup-card) {
  padding: 1rem;
}

:global(.popup-card h3) {
  margin: 0 0 0.4rem;
  font-size: 1.1rem;
}

:global(.popup-card p) {
  margin: 0.35rem 0 0;
  line-height: 1.45;
}

:global(.popup-kicker) {
  color: #7b5b3d;
  font-size: 0.72rem;
  font-weight: 700;
  letter-spacing: 0.12em;
  text-transform: uppercase;
}

@media (max-width: 900px) {
  .layout-shell {
    grid-template-columns: 1fr;
    grid-template-rows: auto minmax(55vh, 1fr);
  }

  .info-panel {
    border-right: 0;
    border-bottom: 1px solid rgba(36, 68, 92, 0.14);
  }

  .stats-grid {
    grid-template-columns: 1fr;
  }

  .map-panel {
    min-height: 65vh;
  }

  .event-panel {
    width: 100vw;
  }

  .event-panel-resizer {
    display: none;
  }

  .event-panel-actions {
    flex-direction: column;
    align-items: stretch;
  }
}
</style>
