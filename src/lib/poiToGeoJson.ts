import type { LngLatBoundsLike, LngLatLike } from 'maplibre-gl'

import type {
  PoiDataset,
  PoiDescriptionBlock,
  PoiFeature,
  PoiFeatureCollection,
  PoiRecord,
  PoiSourceKind,
} from '../types/poi'

const FALLBACK_COLOR = '#355c7d'
const STATION_COLOR = '#7d4a24'
const LIGHT_STROKE_COLOR = '#fffaf0'
const DARK_STROKE_COLOR = '#24445c'

type FeatureOptions = {
  sourceKind?: PoiSourceKind
}

export function portableTextToPlainText(blocks: PoiDescriptionBlock[] | null): string {
  if (!blocks?.length) {
    return ''
  }

  return blocks
    .flatMap((block) => block.children ?? [])
    .map((child) => child.text?.trim() ?? '')
    .filter(Boolean)
    .join(' ')
}

export function isValidCoordinate(record: PoiRecord): record is PoiRecord & { coordinates: { lat: number; lng: number } } {
  if (!record.coordinates) {
    return false
  }

  const { lat, lng } = record.coordinates
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
}

function normalizeColor(color: string | null): string {
  if (!color) {
    return FALLBACK_COLOR
  }

  return /^#[0-9a-f]{6}$/i.test(color) ? color : FALLBACK_COLOR
}

function getStrokeColor(fillColor: string): string {
  const red = Number.parseInt(fillColor.slice(1, 3), 16)
  const green = Number.parseInt(fillColor.slice(3, 5), 16)
  const blue = Number.parseInt(fillColor.slice(5, 7), 16)

  const luminance = (0.2126 * red + 0.7152 * green + 0.0722 * blue) / 255
  return luminance > 0.78 ? DARK_STROKE_COLOR : LIGHT_STROKE_COLOR
}

export function toPoiFeature(record: PoiRecord, index: number, options: FeatureOptions = {}): PoiFeature | null {
  if (!isValidCoordinate(record)) {
    return null
  }

  const sourceKind = options.sourceKind ?? 'location'
  const sourceLabel = sourceKind === 'station' ? 'Station' : 'Location'
  const legacyFeatureId = `${record.slug}-${index}`
  const featureId = `${sourceKind}:${legacyFeatureId}`
  const fallbackColor = sourceKind === 'station' ? STATION_COLOR : FALLBACK_COLOR
  const color = normalizeColor(record.color ?? fallbackColor)

  return {
    id: featureId,
    type: 'Feature',
    geometry: {
      type: 'Point',
      coordinates: [record.coordinates.lng, record.coordinates.lat],
    },
    properties: {
      color,
      description: portableTextToPlainText(record.description),
      districts: record.districts ?? [],
      eventCount: record.events.length,
      events: record.events,
      eventTitles: record.events.map((event) => event.title),
      featureId,
      legacyFeatureId,
      organizations: record.organizations ?? [],
      people: record.people ?? [],
      placeType: record.type ?? sourceLabel,
      slug: record.slug,
      sourceKind,
      sourceLabel,
      strokeColor: getStrokeColor(color),
      title: record.title,
    },
  }
}

export function datasetToFeatureCollection(dataset: PoiDataset, options: FeatureOptions = {}): PoiFeatureCollection {
  return {
    type: 'FeatureCollection',
    features: dataset.result
      .map((record, index) => toPoiFeature(record, index, options))
      .filter((feature): feature is PoiFeature => feature !== null),
  }
}

export function getDatasetBounds(features: PoiFeature[]): LngLatBoundsLike {
  const first = features[0]
  if (!first) {
    return [8.2, 58.5, 11.1, 61.2]
  }

  let minLng = first.geometry.coordinates[0]
  let maxLng = first.geometry.coordinates[0]
  let minLat = first.geometry.coordinates[1]
  let maxLat = first.geometry.coordinates[1]

  for (const feature of features) {
    const [lng, lat] = feature.geometry.coordinates
    minLng = Math.min(minLng, lng)
    maxLng = Math.max(maxLng, lng)
    minLat = Math.min(minLat, lat)
    maxLat = Math.max(maxLat, lat)
  }

  return [minLng, minLat, maxLng, maxLat]
}

export function filterFeaturesByBounds(
  features: PoiFeature[],
  bounds: { getWest: () => number; getEast: () => number; getSouth: () => number; getNorth: () => number },
  padFactor = 0.2,
): PoiFeature[] {
  const west = bounds.getWest()
  const east = bounds.getEast()
  const south = bounds.getSouth()
  const north = bounds.getNorth()

  const lngPadding = Math.max((east - west) * padFactor, 0.2)
  const latPadding = Math.max((north - south) * padFactor, 0.2)

  const paddedWest = west - lngPadding
  const paddedEast = east + lngPadding
  const paddedSouth = south - latPadding
  const paddedNorth = north + latPadding

  return features.filter((feature) => {
    const [lng, lat] = feature.geometry.coordinates
    return lng >= paddedWest && lng <= paddedEast && lat >= paddedSouth && lat <= paddedNorth
  })
}

export function asFeatureCollection(features: PoiFeature[]): PoiFeatureCollection {
  return {
    type: 'FeatureCollection',
    features,
  }
}

export function toLngLat(coordinates: [number, number]): LngLatLike {
  return coordinates
}
