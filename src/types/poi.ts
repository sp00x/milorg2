export interface PoiEvent {
  date: string
  slug: string
  title: string
}

export interface PoiLink {
  link: string
  title: string
}

export interface PoiBlockChild {
  _key: string
  _type: string
  text?: string
}

export interface PoiDescriptionBlock {
  _key: string
  _type: string
  children?: PoiBlockChild[]
  style?: string
}

export interface PoiCoordinates {
  lat: number
  lng: number
}

export interface PoiRelatedEntity {
  slug: string
  title: string
}

export type PoiSourceKind = 'location' | 'station'

export interface PoiRecord {
  color?: string | null
  coordinates: PoiCoordinates | null
  description: PoiDescriptionBlock[] | null
  districts?: string[]
  events: PoiEvent[]
  gallery: unknown[]
  links: PoiLink[]
  movie: string | null
  organizations?: string[]
  people?: string[]
  slug: string
  title: string
  type?: string | null
}

export interface PoiDataset {
  result: PoiRecord[]
}

export interface PersonRecord {
  birthYear: number | null
  description: PoiDescriptionBlock[] | null
  events: PoiEvent[]
  gallery: unknown[]
  home: string | null
  links: PoiLink[]
  locations: PoiRelatedEntity[]
  movie: string | null
  name: string
  outlines: PoiRelatedEntity[]
  secretName: string | null
  slug: string
  stations: PoiRelatedEntity[]
}

export interface PersonDataset {
  result: PersonRecord[]
}

export interface PoiFeatureProperties {
  color: string
  description: string
  districts: string[]
  eventCount: number
  events: PoiEvent[]
  eventTitles: string[]
  featureId: string
  legacyFeatureId: string
  organizations: string[]
  placeType: string
  people: string[]
  slug: string
  sourceKind: PoiSourceKind
  sourceLabel: string
  strokeColor: string
  title: string
}

export interface PoiFeature {
  id: string
  type: 'Feature'
  geometry: {
    type: 'Point'
    coordinates: [number, number]
  }
  properties: PoiFeatureProperties
}

export interface PoiFeatureCollection {
  type: 'FeatureCollection'
  features: PoiFeature[]
}
