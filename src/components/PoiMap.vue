<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
} from "vue";
import maplibregl from "maplibre-gl";

import {
  asFeatureCollection,
  datasetToFeatureCollection,
  filterFeaturesByBounds,
  getDatasetBounds,
  portableTextToPlainText,
  toLngLat,
} from "../lib/poiToGeoJson";
import type {
  PersonDataset,
  PersonRecord,
  PoiDataset,
  PoiEvent,
  PoiFeature,
  PoiFeatureCollection,
} from "../types/poi";

const SOURCE_ID = "pois";
const CLUSTERS_LAYER_ID = "poi-clusters";
const CLUSTER_COUNT_LAYER_ID = "poi-cluster-count";
const POINTS_LAYER_ID = "poi-points";
const DEFAULT_BASEMAP_STYLE = "monochrome";
const BASEMAP_STYLE_STORAGE_KEY = "milorg2-map-style";
const MONOCHROME_BASEMAP_STYLE =
  "https://basemaps.cartocdn.com/gl/positron-gl-style/style.json";
const COLOR_BASEMAP_STYLE =
  "https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json";
const SATELLITE_BASEMAP_STYLE: maplibregl.StyleSpecification = {
  version: 8,
  sources: {
    "esri-world-imagery": {
      type: "raster",
      tiles: [
        "https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
      ],
      tileSize: 256,
      attribution:
        "Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community",
      maxzoom: 19,
    },
  },
  layers: [
    {
      id: "satellite-imagery",
      type: "raster",
      source: "esri-world-imagery",
      minzoom: 0,
      maxzoom: 22,
    },
  ],
};
const TERRARIUM_BASEMAP_STYLE: maplibregl.StyleSpecification = {
  version: 8,
  sources: {
    "openstreetmap-raster": {
      type: "raster",
      tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
      tileSize: 256,
      attribution: "&copy; OpenStreetMap contributors",
      maxzoom: 19,
    },
    "terrarium-dem": {
      type: "raster-dem",
      tiles: [
        "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png",
      ],
      tileSize: 256,
      encoding: "terrarium",
      attribution: "Elevation tiles by Mapzen / AWS Terrain Tiles",
      maxzoom: 15,
    },
  },
  terrain: {
    source: "terrarium-dem",
    exaggeration: 1.35,
  },
  layers: [
    {
      id: "terrain-background",
      type: "background",
      paint: {
        "background-color": "#d7e3d7",
      },
    },
    {
      id: "terrain-raster",
      type: "raster",
      source: "openstreetmap-raster",
      minzoom: 0,
      maxzoom: 22,
    },
    {
      id: "terrain-hillshade",
      type: "hillshade",
      source: "terrarium-dem",
      paint: {
        "hillshade-exaggeration": 0.45,
        "hillshade-highlight-color": "#fff8d6",
        "hillshade-shadow-color": "#5c6870",
      },
    },
  ],
};

type BasemapStyleId = "monochrome" | "color" | "satellite" | "terrain3d";

type BasemapStyleDefinition = {
  id: BasemapStyleId;
  label: string;
  style: string | maplibregl.StyleSpecification;
};

const BASEMAP_STYLES: BasemapStyleDefinition[] = [
  {
    id: "monochrome",
    label: "Monochrome",
    style: MONOCHROME_BASEMAP_STYLE,
  },
  {
    id: "color",
    label: "Color",
    style: COLOR_BASEMAP_STYLE,
  },
  {
    id: "satellite",
    label: "Satellite",
    style: SATELLITE_BASEMAP_STYLE,
  },
  {
    id: "terrain3d",
    label: "3D Terrain",
    style: TERRARIUM_BASEMAP_STYLE,
  },
];

const mapElement = ref<HTMLDivElement | null>(null);
const map = shallowRef<maplibregl.Map | null>(null);
const selectedFeature = ref<PoiFeature | null>(null);
const popup = shallowRef<maplibregl.Popup | null>(null);
const hoverPopup = shallowRef<maplibregl.Popup | null>(null);
const loading = ref(true);
const loadError = ref("");
const allFeatures = ref<PoiFeature[]>([]);
const allPeople = ref<PersonRecord[]>([]);
const isSelectedDescriptionExpanded = ref(false);
const isActivePersonDescriptionExpanded = ref(false);
const isPopupDescriptionExpanded = ref(false);
const selectedOrganization = ref("");
const selectedDistrict = ref("");
const featureFilterQuery = ref("");
const mapScopes = ref({
  locations: true,
  stations: true,
});
const searchScopes = ref({
  locations: true,
  stations: true,
  events: true,
  people: true,
});
const activeEvent = ref<PoiEvent | null>(null);
const activePerson = ref<PersonRecord | null>(null);
const eventPanelWidth = ref(Math.round(window.innerWidth * 0.35));
const infoPanelWidth = ref(Math.round(window.innerWidth * 0.2));
const isResizing = ref(false);
const isResizingInfo = ref(false);
const placeSearchQuery = ref("");
const placeSearchResults = ref<NominatimSearchResult[]>([]);
const placeSearchError = ref("");
const isSearchingPlaces = ref(false);
const activeBasemapStyleId = ref<BasemapStyleId>(getStoredBasemapStyleId());
const isPlaceSearchOpen = ref(true);
const isStyleMenuOpen = ref(false);
const placeSearchInput = ref<HTMLInputElement | null>(null);

let placeSearchController: AbortController | null = null;
let styleMenuButton: HTMLButtonElement | null = null;
let styleMenuPanel: HTMLDivElement | null = null;
let searchToggleButton: HTMLButtonElement | null = null;

let updateFrame = 0;

const DESCRIPTION_PREVIEW_LIMIT = 500;

type DescriptionPreview = {
  text: string;
  truncated: boolean;
};

function getDescriptionPreview(
  text: string,
  expanded: boolean,
): DescriptionPreview {
  if (expanded || text.length <= DESCRIPTION_PREVIEW_LIMIT) {
    return {
      text,
      truncated: false,
    };
  }

  return {
    text: text.slice(0, DESCRIPTION_PREVIEW_LIMIT).trimEnd(),
    truncated: true,
  };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const selectedDescription = computed(
  () =>
    selectedFeature.value?.properties.description ??
    "No description available.",
);
const selectedDescriptionPreview = computed(() =>
  getDescriptionPreview(
    selectedDescription.value,
    isSelectedDescriptionExpanded.value,
  ),
);
const activePersonDescription = computed(() =>
  portableTextToPlainText(activePerson.value?.description ?? null) ||
  "Ingen beskrivelse tilgjengelig.",
);
const activePersonDescriptionPreview = computed(() =>
  getDescriptionPreview(
    activePersonDescription.value,
    isActivePersonDescriptionExpanded.value,
  ),
);
const selectedFeatureUrl = computed(() => {
  const feature = selectedFeature.value;
  if (!feature || feature.properties.sourceKind !== "station") {
    return "";
  }

  return `https://norskmotstandsbevegelse.no/stations/${feature.properties.slug}`;
});
const activePersonUrl = computed(() => {
  if (!activePerson.value) {
    return "";
  }

  return `https://norskmotstandsbevegelse.no/people/${activePerson.value.slug}`;
});
const activeEventUrl = computed(() => {
  if (!activeEvent.value) {
    return "";
  }

  return `https://norskmotstandsbevegelse.no/events/${activeEvent.value.slug}`;
});
const activeSidePanelUrl = computed(
  () => activeEventUrl.value || activePersonUrl.value || selectedFeatureUrl.value,
);
const activeSidePanelTitle = computed(
  () =>
    activeEvent.value?.title ||
    activePerson.value?.name ||
    selectedFeature.value?.properties.title ||
    "",
);
const activeSidePanelKicker = computed(() => {
  if (activeEvent.value) {
    return "Hendelse";
  }

  if (activePerson.value) {
    return "Person";
  }

  return selectedFeature.value?.properties.sourceLabel ?? "";
});
const organizationOptions = computed(() =>
  Array.from(
    new Set(
      allFeatures.value.flatMap((feature) => feature.properties.organizations),
    ),
  ).sort((left, right) => left.localeCompare(right, "nb-NO")),
);
const districtOptions = computed(() =>
  Array.from(
    new Set(
      allFeatures.value.flatMap((feature) => feature.properties.districts),
    ),
  ).sort((left, right) => left.localeCompare(right, "nb-NO")),
);
const selectedFeaturePeople = computed(() => {
  const feature = selectedFeature.value;
  if (!feature) {
    return [];
  }

  const relatedPeople = allPeople.value.filter((person) =>
    feature.properties.sourceKind === "station"
      ? person.stations.some((station) => station.slug === feature.properties.slug)
      : person.locations.some(
          (location) => location.slug === feature.properties.slug,
        ),
  );

  return relatedPeople.sort((left, right) =>
    left.name.localeCompare(right.name, "nb-NO"),
  );
});
const filteredFeatures = computed(() =>
  allFeatures.value.filter((feature) => {
    const matchesOrganization =
      !selectedOrganization.value ||
      feature.properties.organizations.includes(selectedOrganization.value);
    const matchesDistrict =
      !selectedDistrict.value ||
      feature.properties.districts.includes(selectedDistrict.value);
    const matchesSourceKind = isFeatureMapEnabled(feature);

    return matchesOrganization && matchesDistrict && matchesSourceKind;
  }),
);
const searchableFeatures = computed(() =>
  allFeatures.value.filter((feature) => {
    const matchesOrganization =
      !selectedOrganization.value ||
      feature.properties.organizations.includes(selectedOrganization.value);
    const matchesDistrict =
      !selectedDistrict.value ||
      feature.properties.districts.includes(selectedDistrict.value);

    return matchesOrganization && matchesDistrict;
  }),
);
const filterMatches = computed<FilterMatch[]>(() => {
  const query = normalizeSearchText(featureFilterQuery.value);
  if (!query) {
    return [];
  }

  if (!Object.values(searchScopes.value).some(Boolean)) {
    return [];
  }

  const matches: FilterMatch[] = [];

  for (const feature of searchableFeatures.value) {
    if (
      isFeatureSearchEnabled(feature) &&
      normalizeSearchText(feature.properties.title).includes(query)
    ) {
      matches.push({
        id: `poi:${feature.properties.featureId}`,
        feature,
        kind: "poi",
        label: feature.properties.title,
        meta: `${feature.properties.sourceLabel} - ${feature.properties.placeType}`,
        event: null,
        person: null,
      });
    }

    if (!searchScopes.value.events) {
      continue;
    }

    for (const event of feature.properties.events) {
      if (!normalizeSearchText(event.title).includes(query)) {
        continue;
      }

      matches.push({
        id: `event:${event.slug}`,
        feature,
        kind: "event",
        label: event.title,
        meta: `${feature.properties.title} (${feature.properties.sourceLabel})`,
        event,
        person: null,
      });
    }

    if (matches.length >= FILTER_RESULT_LIMIT) {
      return matches.slice(0, FILTER_RESULT_LIMIT);
    }
  }

  if (!searchScopes.value.people) {
    return matches.slice(0, FILTER_RESULT_LIMIT);
  }

  for (const person of allPeople.value) {
    const name = normalizeSearchText(person.name);
    const secretName = normalizeSearchText(person.secretName ?? "");
    const home = normalizeSearchText(person.home ?? "");

    if (
      !name.includes(query) &&
      !secretName.includes(query) &&
      !home.includes(query)
    ) {
      continue;
    }

    const relatedFeature = findFeatureForPerson(person);
    if (!relatedFeature) {
      continue;
    }

    const relatedCount =
      person.stations.length + person.locations.length + person.events.length;
    const metaParts = [
      person.secretName?.trim(),
      person.home?.trim(),
      relatedCount ? `${relatedCount} koblinger` : "",
    ].filter(Boolean);

    matches.push({
      id: `person:${person.slug}`,
      feature: relatedFeature,
      kind: "person",
      label: person.name,
      meta: metaParts.join(" - ") || "Person",
      event: null,
      person,
    });

    if (matches.length >= FILTER_RESULT_LIMIT) {
      return matches.slice(0, FILTER_RESULT_LIMIT);
    }
  }

  return matches.slice(0, FILTER_RESULT_LIMIT);
});
const activeBasemapStyle = computed(() =>
  getBasemapStyleDefinition(activeBasemapStyleId.value),
);

type MapHashState = {
  center: [number, number];
  zoom: number;
};

type ViewState = {
  eventSlug: string | null;
  personSlug: string | null;
  poiId: string | null;
  organization: string | null;
  district: string | null;
  locationsEnabled: boolean;
  stationsEnabled: boolean;
  searchLocationsEnabled: boolean;
  searchStationsEnabled: boolean;
  eventsEnabled: boolean;
  peopleEnabled: boolean;
};

type FilterMatch = {
  id: string;
  feature: PoiFeature;
  kind: "poi" | "event" | "person";
  label: string;
  meta: string;
  event: PoiEvent | null;
  person: PersonRecord | null;
};

type NominatimSearchResult = {
  place_id: number;
  display_name: string;
  lat: string;
  lon: string;
  boundingbox?: [string, string, string, string];
  type?: string;
};

type RuntimeConfigMode = "static" | "live" | "proxy";

type RuntimeConfigSources = Partial<Record<RuntimeConfigMode, string>>;

type RuntimeConfig = {
  config?: RuntimeConfigMode;
  stationsData?: RuntimeConfigSources;
  locationsData?: RuntimeConfigSources;
  peopleData?: RuntimeConfigSources;
};

const NOMINATIM_SEARCH_URL = "https://nominatim.openstreetmap.org/search";
const MIN_PLACE_RESULT_ZOOM = 11;
const MIN_FILTER_RESULT_ZOOM = 13;
const FILTER_RESULT_LIMIT = 20;

function isFeatureMapEnabled(feature: PoiFeature): boolean {
  return feature.properties.sourceKind === "location"
    ? mapScopes.value.locations
    : mapScopes.value.stations;
}

function isFeatureSearchEnabled(feature: PoiFeature): boolean {
  return feature.properties.sourceKind === "location"
    ? searchScopes.value.locations
    : searchScopes.value.stations;
}

function getFilterMatchKindLabel(match: FilterMatch): string {
  if (match.kind === "event") {
    return "Hendelse";
  }

  if (match.kind === "person") {
    return "Person";
  }

  return match.feature.properties.sourceKind === "location"
    ? "Lokasjon"
    : "Stasjon";
}

function normalizeSearchText(value: string): string {
  return value.trim().toLocaleLowerCase();
}

function parseBooleanSearchParam(
  value: string | null | undefined,
  defaultValue: boolean,
): boolean {
  if (value === null || value === undefined || value === "") {
    return defaultValue;
  }

  return value !== "0" && value.toLowerCase() !== "false";
}

function getDefaultDataUrl(fileName: string): string {
  return new URL(
    `${import.meta.env.BASE_URL}${fileName}`,
    window.location.href,
  ).toString();
}

function resolveConfigUrl(url: string): string {
  return new URL(url, window.location.href).toString();
}

function getDatasetUrl(
  config: RuntimeConfig,
  key: "locationsData" | "stationsData" | "peopleData",
  fallbackFileName: string,
): string {
  const selectedConfig = config.config ?? "static";
  const configuredUrl = config[key]?.[selectedConfig]?.trim();

  if (configuredUrl) {
    return resolveConfigUrl(configuredUrl);
  }

  return getDefaultDataUrl(fallbackFileName);
}

async function loadRuntimeConfig(): Promise<RuntimeConfig> {
  const configUrl = `${import.meta.env.BASE_URL}config.json`;
  const response = await fetch(configUrl);

  if (!response.ok) {
    if (response.status === 404) {
      return {};
    }

    throw new Error(`Unable to load config.json (${response.status})`);
  }

  return (await response.json()) as RuntimeConfig;
}

function getBasemapStyleDefinition(
  styleId: BasemapStyleId,
): BasemapStyleDefinition {
  return (BASEMAP_STYLES.find((style) => style.id === styleId) ??
    BASEMAP_STYLES[0]) as BasemapStyleDefinition;
}

function isBasemapStyleId(value: string | null): value is BasemapStyleId {
  return BASEMAP_STYLES.some((style) => style.id === value);
}

function getStoredBasemapStyleId(): BasemapStyleId {
  const storedValue = window.localStorage.getItem(BASEMAP_STYLE_STORAGE_KEY);

  return isBasemapStyleId(storedValue) ? storedValue : DEFAULT_BASEMAP_STYLE;
}

function setStoredBasemapStyleId(styleId: BasemapStyleId): void {
  window.localStorage.setItem(BASEMAP_STYLE_STORAGE_KEY, styleId);
}

function closeStyleMenu(): void {
  isStyleMenuOpen.value = false;
}

function syncStyleMenuControl(): void {
  if (!styleMenuButton || !styleMenuPanel) {
    return;
  }

  const currentStyle = activeBasemapStyle.value;
  styleMenuButton.dataset.style = currentStyle.id;
  styleMenuButton.dataset.open = isStyleMenuOpen.value ? "true" : "false";
  styleMenuButton.setAttribute(
    "aria-label",
    `Choose basemap. Current: ${currentStyle.label}.`,
  );
  styleMenuButton.setAttribute(
    "aria-expanded",
    isStyleMenuOpen.value ? "true" : "false",
  );
  styleMenuButton.title = `Basemap: ${currentStyle.label}`;
  styleMenuPanel.hidden = !isStyleMenuOpen.value;

  const optionButtons =
    styleMenuPanel.querySelectorAll<HTMLButtonElement>(".map-style-option");

  optionButtons.forEach((button) => {
    const isActive = button.dataset.style === currentStyle.id;

    button.dataset.active = isActive ? "true" : "false";
    button.setAttribute("aria-pressed", isActive ? "true" : "false");
  });
}

function syncSearchToggleButton(): void {
  if (!searchToggleButton) {
    return;
  }

  searchToggleButton.dataset.open = isPlaceSearchOpen.value ? "true" : "false";
  searchToggleButton.setAttribute(
    "aria-label",
    isPlaceSearchOpen.value ? "Hide place search" : "Show place search",
  );
  searchToggleButton.setAttribute(
    "aria-pressed",
    isPlaceSearchOpen.value ? "true" : "false",
  );
  searchToggleButton.title = isPlaceSearchOpen.value
    ? "Hide place search"
    : "Show place search";
}

function setBasemapStyle(styleId: BasemapStyleId): void {
  activeBasemapStyleId.value = styleId;
  setStoredBasemapStyleId(styleId);
  closeStyleMenu();
  syncStyleMenuControl();

  if (!map.value) {
    return;
  }

  map.value.setStyle(activeBasemapStyle.value.style);

  if (styleId === "terrain3d") {
    map.value.easeTo({
      pitch: Math.max(map.value.getPitch(), 60),
      bearing: map.value.getBearing() === 0 ? 20 : map.value.getBearing(),
      duration: 900,
    });
  }
}

function toggleStyleMenu(): void {
  isStyleMenuOpen.value = !isStyleMenuOpen.value;
  syncStyleMenuControl();
}

function togglePlaceSearchPanel(): void {
  isPlaceSearchOpen.value = !isPlaceSearchOpen.value;
}

async function loadDataset(): Promise<void> {
  const config = await loadRuntimeConfig();
  const [loadedFeatures, peopleDataset] = await Promise.all([
    Promise.all(
      [
        {
          key: "locationsData" as const,
          fallbackFileName: "locationsData.json",
          label: "locations dataset",
          sourceKind: "location" as const,
        },
        {
          key: "stationsData" as const,
          fallbackFileName: "stationsData.json",
          label: "stations dataset",
          sourceKind: "station" as const,
        },
      ].map(async ({ key, fallbackFileName, label, sourceKind }) => {
        const response = await fetch(
          getDatasetUrl(config, key, fallbackFileName),
        );

        if (!response.ok) {
          throw new Error(`Unable to load ${label} (${response.status})`);
        }

        const dataset = (await response.json()) as PoiDataset;
        return datasetToFeatureCollection(dataset, { sourceKind }).features;
      }),
    ),
    (async () => {
      const response = await fetch(
        getDatasetUrl(config, "peopleData", "peopleData.json"),
      );

      if (!response.ok) {
        throw new Error(`Unable to load people dataset (${response.status})`);
      }

      return (await response.json()) as PersonDataset;
    })(),
  ]);

  allFeatures.value = loadedFeatures.flat();
  allPeople.value = peopleDataset.result;
}

function setVisibleFeatures(nextFeatures: PoiFeature[]): void {
  const source = map.value?.getSource(SOURCE_ID) as
    | maplibregl.GeoJSONSource
    | undefined;
  if (!source) {
    return;
  }

  const collection: PoiFeatureCollection = asFeatureCollection(nextFeatures);
  source.setData(collection);
}

function updateVisibleFeatures(): void {
  if (!map.value) {
    return;
  }

  const currentBounds = map.value.getBounds();
  const nextFeatures = filterFeaturesByBounds(
    filteredFeatures.value,
    currentBounds,
  );
  setVisibleFeatures(nextFeatures);
}

function queueVisibleFeatureUpdate(): void {
  cancelAnimationFrame(updateFrame);
  updateFrame = requestAnimationFrame(() => {
    updateVisibleFeatures();
  });
}

function parseMapHash(hash: string): MapHashState | null {
  const normalizedHash = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!normalizedHash) {
    return null;
  }

  const [zoomText = "", latText = "", lngText = ""] = normalizedHash.split("/");
  const zoom = Number.parseFloat(zoomText);
  const lat = Number.parseFloat(latText);
  const lng = Number.parseFloat(lngText);

  if (
    !Number.isFinite(zoom) ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lng)
  ) {
    return null;
  }

  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return null;
  }

  return {
    center: [lng, lat],
    zoom,
  };
}

function parseViewState(search: string): ViewState {
  const params = new URLSearchParams(search);
  const poiId = params.get("poi")?.trim() || null;
  const eventSlug = params.get("event")?.trim() || null;
  const personSlug = params.get("person")?.trim() || null;
  const organization = params.get("org")?.trim() || null;
  const district = params.get("district")?.trim() || null;
  const locationsEnabled = parseBooleanSearchParam(
    params.get("locations"),
    true,
  );
  const stationsEnabled = parseBooleanSearchParam(params.get("stations"), true);
  const searchLocationsEnabled = parseBooleanSearchParam(
    params.get("searchLocations"),
    true,
  );
  const searchStationsEnabled = parseBooleanSearchParam(
    params.get("searchStations"),
    true,
  );
  const eventsEnabled = parseBooleanSearchParam(params.get("events"), true);
  const peopleEnabled = parseBooleanSearchParam(params.get("people"), true);

  return {
    eventSlug,
    personSlug,
    poiId,
    organization,
    district,
    locationsEnabled,
    stationsEnabled,
    searchLocationsEnabled,
    searchStationsEnabled,
    eventsEnabled,
    peopleEnabled,
  };
}

function getSelectedFeatureId(): string | null {
  return selectedFeature.value?.properties.featureId ?? null;
}

function writeUrlState(): void {
  const url = new URL(window.location.href);
  const selectedFeatureId = getSelectedFeatureId();

  if (selectedFeatureId) {
    url.searchParams.set("poi", selectedFeatureId);
  } else {
    url.searchParams.delete("poi");
  }

  if (activeEvent.value?.slug) {
    url.searchParams.set("event", activeEvent.value.slug);
  } else {
    url.searchParams.delete("event");
  }

  if (activePerson.value?.slug) {
    url.searchParams.set("person", activePerson.value.slug);
  } else {
    url.searchParams.delete("person");
  }

  if (selectedOrganization.value) {
    url.searchParams.set("org", selectedOrganization.value);
  } else {
    url.searchParams.delete("org");
  }

  if (selectedDistrict.value) {
    url.searchParams.set("district", selectedDistrict.value);
  } else {
    url.searchParams.delete("district");
  }

  if (mapScopes.value.locations) {
    url.searchParams.delete("locations");
  } else {
    url.searchParams.set("locations", "0");
  }

  if (mapScopes.value.stations) {
    url.searchParams.delete("stations");
  } else {
    url.searchParams.set("stations", "0");
  }

  if (searchScopes.value.locations) {
    url.searchParams.delete("searchLocations");
  } else {
    url.searchParams.set("searchLocations", "0");
  }

  if (searchScopes.value.stations) {
    url.searchParams.delete("searchStations");
  } else {
    url.searchParams.set("searchStations", "0");
  }

  if (searchScopes.value.events) {
    url.searchParams.delete("events");
  } else {
    url.searchParams.set("events", "0");
  }

  if (searchScopes.value.people) {
    url.searchParams.delete("people");
  } else {
    url.searchParams.set("people", "0");
  }

  if (map.value) {
    const center = map.value.getCenter();
    const zoom = map.value.getZoom();
    url.hash = `#${zoom.toFixed(2)}/${center.lat.toFixed(5)}/${center.lng.toFixed(5)}`;
  }

  const nextUrl = `${url.pathname}${url.search}${url.hash}`;
  const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;

  if (nextUrl !== currentUrl) {
    window.history.replaceState(null, "", nextUrl);
  }
}

function closeDetails(updateUrl = true): void {
  selectedFeature.value = null;
  activeEvent.value = null;
  activePerson.value = null;
  isSelectedDescriptionExpanded.value = false;
  isActivePersonDescriptionExpanded.value = false;
  isPopupDescriptionExpanded.value = false;
  popup.value?.remove();
  popup.value = null;

  if (updateUrl) {
    writeUrlState();
  }
}

function closeHoverPopup(): void {
  hoverPopup.value?.remove();
  hoverPopup.value = null;
}

function openEvent(event: PoiEvent): void {
  activeEvent.value = event;
  activePerson.value = null;
  isActivePersonDescriptionExpanded.value = false;
  writeUrlState();
}

function openPersonEvent(event: PoiEvent): void {
  activeEvent.value = event;
  writeUrlState();
}

function openRelatedPerson(person: PersonRecord): void {
  activePerson.value = person;
  activeEvent.value = null;
  isActivePersonDescriptionExpanded.value = false;
  writeUrlState();
}

function closeSidePanel(): void {
  if (activeEvent.value) {
    activeEvent.value = null;
    writeUrlState();
    return;
  }

  if (activePerson.value) {
    activePerson.value = null;
    isActivePersonDescriptionExpanded.value = false;
    writeUrlState();
    return;
  }

  closeDetails();
}

const resizeHandleRef = ref<HTMLDivElement | null>(null);
const pointerId = ref<number>(0);

function startResize(e: PointerEvent): void {
  e.preventDefault();
  isResizing.value = true;
  pointerId.value = e.pointerId;
  resizeHandleRef.value?.setPointerCapture(e.pointerId);
  document.body.style.cursor = "col-resize";
  document.body.style.userSelect = "none";
}

function handleResize(e: PointerEvent): void {
  if (!isResizing.value || e.buttons !== 1) {
    stopResize();
    return;
  }
  const newWidth = window.innerWidth - e.clientX;
  eventPanelWidth.value = Math.max(320, newWidth);
}

function stopResize(): void {
  if (!isResizing.value) return;
  isResizing.value = false;
  resizeHandleRef.value?.releasePointerCapture(pointerId.value);
  document.body.style.cursor = "";
  document.body.style.userSelect = "";
}

const infoResizeHandleRef = ref<HTMLDivElement | null>(null);
const infoPointerId = ref<number>(0);

function startInfoResize(e: PointerEvent): void {
  e.preventDefault();
  isResizingInfo.value = true;
  infoPointerId.value = e.pointerId;
  infoResizeHandleRef.value?.setPointerCapture(e.pointerId);
  document.body.style.cursor = "col-resize";
  document.body.style.userSelect = "none";
}

function handleInfoResize(e: PointerEvent): void {
  if (!isResizingInfo.value || e.buttons !== 1) {
    stopInfoResize();
    return;
  }
  const newWidth = e.clientX;
  infoPanelWidth.value = Math.max(280, newWidth);
}

function stopInfoResize(): void {
  if (!isResizingInfo.value) return;
  isResizingInfo.value = false;
  infoResizeHandleRef.value?.releasePointerCapture(infoPointerId.value);
  document.body.style.cursor = "";
  document.body.style.userSelect = "";
}

function formatEventDate(date: string): string {
  const isoDateMatch = date.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoDateMatch) {
    const year = isoDateMatch[1]!;
    const month = isoDateMatch[2]!;
    const day = isoDateMatch[3]!;
    return `${Number(day)}/${Number(month)}-${year.slice(-2)}`;
  }

  const parsed = new Date(date);
  if (Number.isNaN(parsed.getTime())) {
    return date;
  }

  return `${parsed.getDate()}/${parsed.getMonth() + 1}-${String(parsed.getFullYear()).slice(-2)}`;
}

function formatList(values: string[]): string {
  return values.length ? values.join(", ") : "None";
}

async function searchPlaces(): Promise<void> {
  const query = placeSearchQuery.value.trim();
  placeSearchError.value = "";

  if (!query) {
    placeSearchResults.value = [];
    return;
  }

  placeSearchController?.abort();
  const controller = new AbortController();
  placeSearchController = controller;
  isSearchingPlaces.value = true;

  try {
    const searchUrl = new URL(NOMINATIM_SEARCH_URL);
    searchUrl.searchParams.set("format", "jsonv2");
    searchUrl.searchParams.set("limit", "6");
    searchUrl.searchParams.set("q", query);

    const response = await fetch(searchUrl, {
      headers: {
        Accept: "application/json",
      },
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`Place search failed (${response.status})`);
    }

    placeSearchResults.value =
      ((await response.json()) as NominatimSearchResult[]) ?? [];
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      return;
    }

    placeSearchResults.value = [];
    placeSearchError.value =
      error instanceof Error ? error.message : "Unable to search for places.";
  } finally {
    if (placeSearchController === controller) {
      placeSearchController = null;
      isSearchingPlaces.value = false;
    }
  }
}

function parseSearchBounds(
  result: NominatimSearchResult,
): maplibregl.LngLatBoundsLike | null {
  const [southText = "", northText = "", westText = "", eastText = ""] =
    result.boundingbox ?? [];
  const south = Number.parseFloat(southText);
  const north = Number.parseFloat(northText);
  const west = Number.parseFloat(westText);
  const east = Number.parseFloat(eastText);

  if (
    !Number.isFinite(south) ||
    !Number.isFinite(north) ||
    !Number.isFinite(west) ||
    !Number.isFinite(east)
  ) {
    return null;
  }

  return [west, south, east, north];
}

function goToSearchResult(result: NominatimSearchResult): void {
  const currentMap = map.value;
  if (!currentMap) {
    return;
  }

  const lng = Number.parseFloat(result.lon);
  const lat = Number.parseFloat(result.lat);
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) {
    return;
  }

  const currentZoom = currentMap.getZoom();
  const targetZoom = Math.max(currentZoom, MIN_PLACE_RESULT_ZOOM);
  const searchBounds = parseSearchBounds(result);

  if (currentZoom >= MIN_PLACE_RESULT_ZOOM && searchBounds) {
    currentMap.fitBounds(searchBounds, {
      duration: 800,
      maxZoom: currentZoom,
      padding: 72,
    });
    return;
  }

  currentMap.easeTo({
    center: toLngLat([lng, lat]),
    zoom: targetZoom,
    duration: 800,
  });
}

function focusFeature(feature: PoiFeature): void {
  const currentMap = map.value;

  openFeaturePopup(feature);

  if (!currentMap) {
    return;
  }

  currentMap.easeTo({
    center: toLngLat(feature.geometry.coordinates),
    zoom: Math.max(currentMap.getZoom(), MIN_FILTER_RESULT_ZOOM),
    duration: 800,
  });
}

function openFilterMatch(match: FilterMatch): void {
  featureFilterQuery.value = "";

  if (match.kind === "person") {
    activePerson.value = match.person;
    activeEvent.value = null;
    isActivePersonDescriptionExpanded.value = false;
    writeUrlState();
    return;
  }

  focusFeature(match.feature);

  if (match.kind !== "event") {
    return;
  }

  activeEvent.value = match.event;
  writeUrlState();
}

function openFeaturePopup(feature: PoiFeature): void {
  const currentMap = map.value;
  if (!currentMap) {
    return;
  }

  const isSameFeature = selectedFeature.value?.id === feature.id;

  closeHoverPopup();
  selectedFeature.value = feature;
  activeEvent.value = null;
  activePerson.value = null;
  isSelectedDescriptionExpanded.value = false;
  isActivePersonDescriptionExpanded.value = false;
  if (!isSameFeature) {
    isPopupDescriptionExpanded.value = false;
  }
  popup.value?.remove();
  popup.value = null;

  const [lng, lat] = feature.geometry.coordinates;
  const descriptionPreview = getDescriptionPreview(
    feature.properties.description || "Ingen beskrivelse tilgjengelig.",
    isPopupDescriptionExpanded.value,
  );
  const popupHtml = [
    `<section class="popup-card">`,
    `<p class="popup-kicker">${feature.properties.sourceLabel} - ${feature.properties.placeType}</p>`,
    `<h3>${escapeHtml(feature.properties.title)}</h3>`,
    `<p>${escapeHtml(descriptionPreview.text)}${descriptionPreview.truncated ? '<button type="button" class="description-inline-toggle" data-popup-description-expand="true">...</button>' : ""}</p>`,
    `<p><strong>Distrikter:</strong> ${escapeHtml(formatList(feature.properties.districts))}</p>`,
    `<p><strong>Organisasjoner:</strong> ${escapeHtml(formatList(feature.properties.organizations))}</p>`,
    `</section>`,
  ].join("");

  popup.value = new maplibregl.Popup({
    closeButton: false,
    closeOnMove: false,
    maxWidth: "320px",
    offset: 16,
  })
    .setLngLat(toLngLat([lng, lat]))
    .setHTML(popupHtml)
    .addTo(currentMap);

  popup.value
    .getElement()
    .querySelector<HTMLElement>("[data-popup-description-expand='true']")
    ?.addEventListener("click", () => {
      isPopupDescriptionExpanded.value = true;
      openFeaturePopup(feature);
    });

  writeUrlState();
}

function showFeatureHoverPopup(
  feature: PoiFeature,
  lngLat: maplibregl.LngLatLike,
): void {
  const currentMap = map.value;
  if (!currentMap) {
    return;
  }

  if (!hoverPopup.value) {
    hoverPopup.value = new maplibregl.Popup({
      anchor: "bottom",
      className: "poi-hover-popup",
      closeButton: false,
      closeOnClick: false,
      closeOnMove: false,
      maxWidth: "240px",
      offset: 14,
    });
  }

  hoverPopup.value
    .setLngLat(lngLat)
    .setText(feature.properties.title)
    .addTo(currentMap);
}

function findFeatureById(id: string | number | undefined): PoiFeature | null {
  if (typeof id === "number") {
    return allFeatures.value[id] ?? null;
  }

  if (typeof id !== "string") {
    return null;
  }

  return (
    allFeatures.value.find(
      (feature) =>
        feature.id === id ||
        feature.properties.featureId === id ||
        feature.properties.legacyFeatureId === id,
    ) ?? null
  );
}

function findFeatureByEventSlug(eventSlug: string): PoiFeature | null {
  return (
    allFeatures.value.find((feature) =>
      feature.properties.events.some((event) => event.slug === eventSlug),
    ) ?? null
  );
}

function findFeatureBySlugAndKind(
  slug: string,
  sourceKind: "location" | "station",
): PoiFeature | null {
  return (
    allFeatures.value.find(
      (feature) =>
        feature.properties.slug === slug &&
        feature.properties.sourceKind === sourceKind,
    ) ?? null
  );
}

function findFeatureForPerson(person: PersonRecord): PoiFeature | null {
  for (const station of person.stations) {
    const feature = findFeatureBySlugAndKind(station.slug, "station");
    if (feature) {
      return feature;
    }
  }

  for (const location of person.locations) {
    const feature = findFeatureBySlugAndKind(location.slug, "location");
    if (feature) {
      return feature;
    }
  }

  for (const event of person.events) {
    const feature = findFeatureByEventSlug(event.slug);
    if (feature) {
      return feature;
    }
  }

  return null;
}

function findPersonBySlug(slug: string): PersonRecord | null {
  return allPeople.value.find((person) => person.slug === slug) ?? null;
}

function applyViewState(): void {
  const {
    poiId,
    eventSlug,
    personSlug,
    organization,
    district,
    locationsEnabled,
    stationsEnabled,
    searchLocationsEnabled,
    searchStationsEnabled,
    eventsEnabled,
    peopleEnabled,
  } = parseViewState(window.location.search);

  mapScopes.value.locations = locationsEnabled;
  mapScopes.value.stations = stationsEnabled;
  searchScopes.value.locations = searchLocationsEnabled;
  searchScopes.value.stations = searchStationsEnabled;
  searchScopes.value.events = eventsEnabled;
  searchScopes.value.people = peopleEnabled;

  if (organization && organizationOptions.value.includes(organization)) {
    selectedOrganization.value = organization;
  }
  if (district && districtOptions.value.includes(district)) {
    selectedDistrict.value = district;
  }

  const person = personSlug ? findPersonBySlug(personSlug) : null;
  const feature = poiId
    ? findFeatureById(poiId)
    : eventSlug
      ? findFeatureByEventSlug(eventSlug)
      : person
        ? findFeatureForPerson(person)
        : null;

  if (person) {
    activePerson.value = person;
    isActivePersonDescriptionExpanded.value = false;
  }

  if (!feature) {
    if (person) {
      writeUrlState();
    }

    return;
  }

  openFeaturePopup(feature);

  const event = eventSlug
    ? (feature.properties.events.find((entry) => entry.slug === eventSlug) ??
      null)
    : null;
  if (event) {
    activeEvent.value = event;
  } else if (person) {
    activePerson.value = person;
  }

  map.value?.easeTo({
    center: toLngLat(feature.geometry.coordinates),
    duration: 0,
  });

  writeUrlState();
}

function initializeMap(): void {
  if (!mapElement.value || !allFeatures.value.length) {
    return;
  }

  const datasetBounds = getDatasetBounds(allFeatures.value);
  const hashState = parseMapHash(window.location.hash);

  const instance = new maplibregl.Map({
    container: mapElement.value,
    style: getBasemapStyleDefinition(activeBasemapStyleId.value).style,
    maxPitch: 85,
    ...(hashState
      ? {
          center: toLngLat(hashState.center),
          zoom: hashState.zoom,
        }
      : {
          bounds: datasetBounds,
          fitBoundsOptions: {
            padding: 56,
            maxZoom: 8,
          },
        }),
  });

  let didApplyInitialViewState = false;

  const ensurePoiLayers = (): void => {
    if (!instance.getSource(SOURCE_ID)) {
      instance.addSource(SOURCE_ID, {
        type: "geojson",
        data: asFeatureCollection([]),
        cluster: true,
        clusterRadius: 42,
        clusterMaxZoom: 11,
      });
    }

    if (!instance.getLayer(CLUSTERS_LAYER_ID)) {
      instance.addLayer({
        id: CLUSTERS_LAYER_ID,
        type: "circle",
        source: SOURCE_ID,
        filter: ["has", "point_count"],
        paint: {
          "circle-color": "#24445c",
          "circle-radius": ["step", ["get", "point_count"], 17, 10, 21, 25, 27],
          "circle-stroke-color": "#f7f2e8",
          "circle-stroke-width": 2,
          "circle-opacity": 0.9,
        },
      });
    }

    if (!instance.getLayer(CLUSTER_COUNT_LAYER_ID)) {
      instance.addLayer({
        id: CLUSTER_COUNT_LAYER_ID,
        type: "symbol",
        source: SOURCE_ID,
        filter: ["has", "point_count"],
        layout: {
          "text-field": ["get", "point_count_abbreviated"],
          "text-size": 12,
          "text-font": ["Arial Unicode MS Bold"],
        },
        paint: {
          "text-color": "#fffdf7",
        },
      });
    }

    if (!instance.getLayer(POINTS_LAYER_ID)) {
      instance.addLayer({
        id: POINTS_LAYER_ID,
        type: "circle",
        source: SOURCE_ID,
        filter: ["!", ["has", "point_count"]],
        paint: {
          "circle-radius": [
            "interpolate",
            ["linear"],
            ["zoom"],
            3,
            4.5,
            8,
            8.5,
            12,
            11,
          ],
          "circle-color": ["coalesce", ["get", "color"], "#355c7d"],
          "circle-stroke-color": [
            "coalesce",
            ["get", "strokeColor"],
            "#fffaf0",
          ],
          "circle-stroke-width": 1.5,
          "circle-opacity": 0.9,
        },
      });
    }

    queueVisibleFeatureUpdate();

    if (!didApplyInitialViewState) {
      didApplyInitialViewState = true;
      applyViewState();
      writeUrlState();
    }
  };

  class MapStyleControl implements maplibregl.IControl {
    private container: HTMLDivElement | null = null;
    private removeDocumentListener: (() => void) | null = null;

    onAdd(): HTMLElement {
      const root = document.createElement("div");
      const trigger = document.createElement("button");
      const icon = document.createElement("span");
      const panel = document.createElement("div");

      root.className =
        "maplibregl-ctrl maplibregl-ctrl-group map-style-menu-control";
      root.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
          closeStyleMenu();
          syncStyleMenuControl();
          trigger.focus();
        }
      });

      trigger.type = "button";
      trigger.className = "map-tool-button map-style-trigger";
      trigger.setAttribute("aria-haspopup", "true");
      trigger.addEventListener("click", () => {
        toggleStyleMenu();
      });

      icon.className = "map-tool-icon";
      icon.innerHTML =
        '<svg viewBox="0 0 20 20" aria-hidden="true" focusable="false"><path d="M2.5 5.25 7 3l6 2.25L17.5 3v11.75L13 17l-6-2.25L2.5 17V5.25Zm1.5.93v8.59L6.25 13.7V5.07L4 6.18Zm3.75-1.11v8.63l4.5 1.69V6.76l-4.5-1.69Zm6 .01v8.61L16 12.58V3.98l-2.25 1.1Z" fill="currentColor"/></svg>';

      panel.className = "map-style-menu-panel";
      panel.hidden = true;

      BASEMAP_STYLES.forEach((style) => {
        const option = document.createElement("button");

        option.type = "button";
        option.className = "map-style-option";
        option.dataset.style = style.id;
        option.textContent = style.label;
        option.addEventListener("click", () => {
          setBasemapStyle(style.id);
        });
        panel.append(option);
      });

      trigger.append(icon);
      root.append(trigger, panel);

      const handleDocumentPointerDown = (event: PointerEvent) => {
        if (!root.contains(event.target as Node)) {
          closeStyleMenu();
          syncStyleMenuControl();
        }
      };

      document.addEventListener("pointerdown", handleDocumentPointerDown);
      this.removeDocumentListener = () => {
        document.removeEventListener("pointerdown", handleDocumentPointerDown);
      };

      this.container = root;
      styleMenuButton = trigger;
      styleMenuPanel = panel;
      syncStyleMenuControl();

      return root;
    }

    onRemove(): void {
      this.removeDocumentListener?.();
      styleMenuButton = null;
      styleMenuPanel = null;
      this.container?.remove();
      this.container = null;
    }
  }

  class SearchToggleControl implements maplibregl.IControl {
    private container: HTMLDivElement | null = null;

    onAdd(): HTMLElement {
      const container = document.createElement("div");
      const button = document.createElement("button");
      const icon = document.createElement("span");

      container.className = "maplibregl-ctrl maplibregl-ctrl-group";
      button.type = "button";
      button.className = "map-tool-button map-search-toggle";
      button.addEventListener("click", togglePlaceSearchPanel);

      icon.className = "map-tool-icon";
      icon.innerHTML =
        '<svg viewBox="0 0 20 20" aria-hidden="true" focusable="false"><path d="M8.5 3.5a5 5 0 1 1 0 10 5 5 0 0 1 0-10Zm0 1.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Zm4.95 8.89 3.03 3.02-1.06 1.06-3.02-3.03 1.05-1.05Z" fill="currentColor"/></svg>';

      button.append(icon);
      container.append(button);

      this.container = container;
      searchToggleButton = button;
      syncSearchToggleButton();

      return container;
    }

    onRemove(): void {
      searchToggleButton?.removeEventListener("click", togglePlaceSearchPanel);
      searchToggleButton = null;
      this.container?.remove();
      this.container = null;
    }
  }

  instance.addControl(new maplibregl.NavigationControl(), "top-right");
  instance.addControl(new MapStyleControl(), "top-right");
  instance.addControl(new SearchToggleControl(), "top-right");
  instance.addControl(
    new maplibregl.ScaleControl({ maxWidth: 120, unit: "metric" }),
    "bottom-right",
  );

  instance.on("style.load", ensurePoiLayers);

  instance.on("moveend", () => {
    queueVisibleFeatureUpdate();
    writeUrlState();
  });
  instance.on("zoomend", () => {
    queueVisibleFeatureUpdate();
    writeUrlState();
  });

  instance.on("click", CLUSTERS_LAYER_ID, async (event) => {
    const clusterFeature = event.features?.[0];
    if (!clusterFeature || clusterFeature.geometry.type !== "Point") {
      return;
    }

    const clusterId = clusterFeature?.properties?.cluster_id;
    if (typeof clusterId !== "number") {
      return;
    }

    const source = instance.getSource(SOURCE_ID) as
      | maplibregl.GeoJSONSource
      | undefined;
    if (!source) {
      return;
    }

    const expansionZoom = await source.getClusterExpansionZoom(clusterId);
    const [lng, lat] = clusterFeature.geometry.coordinates;
    if (typeof lng !== "number" || typeof lat !== "number") {
      return;
    }

    instance.easeTo({
      center: toLngLat([lng, lat]),
      zoom: expansionZoom,
      duration: 500,
    });
  });

  instance.on("click", POINTS_LAYER_ID, (event) => {
    const clickedFeature = event.features?.[0];
    const featureId =
      clickedFeature?.properties?.featureId ?? clickedFeature?.id;
    const feature = findFeatureById(featureId);
    if (!feature) {
      return;
    }

    openFeaturePopup(feature);
  });

  instance.on("mouseenter", CLUSTERS_LAYER_ID, () => {
    instance.getCanvas().style.cursor = "pointer";
  });
  instance.on("mouseleave", CLUSTERS_LAYER_ID, () => {
    instance.getCanvas().style.cursor = "";
  });
  instance.on("mouseenter", POINTS_LAYER_ID, () => {
    instance.getCanvas().style.cursor = "pointer";
  });
  instance.on("mousemove", POINTS_LAYER_ID, (event) => {
    const hoveredFeature = event.features?.[0];
    const featureId =
      hoveredFeature?.properties?.featureId ?? hoveredFeature?.id;
    const feature = findFeatureById(featureId);
    if (!feature) {
      closeHoverPopup();
      return;
    }

    showFeatureHoverPopup(feature, event.lngLat);
  });
  instance.on("mouseleave", POINTS_LAYER_ID, () => {
    instance.getCanvas().style.cursor = "";
    closeHoverPopup();
  });

  instance.on("click", (event) => {
    const features = instance.queryRenderedFeatures(event.point, {
      layers: [CLUSTERS_LAYER_ID, POINTS_LAYER_ID],
    });

    if (!features.length) {
      closeDetails();
    }
  });

  map.value = instance;

  if (activeBasemapStyleId.value === "terrain3d") {
    instance.once("load", () => {
      instance.easeTo({
        pitch: 60,
        bearing: 20,
        duration: 0,
      });
    });
  }
}

onMounted(() => {
  void (async () => {
    try {
      await loadDataset();
      initializeMap();
    } catch (error) {
      loadError.value =
        error instanceof Error
          ? error.message
          : "Unable to load the point dataset.";
    } finally {
      loading.value = false;
    }
  })();
});

watch(
  [filteredFeatures, selectedFeature],
  ([nextFeatures, currentSelection]) => {
    if (
      currentSelection &&
      !nextFeatures.some((feature) => feature.id === currentSelection.id)
    ) {
      closeDetails();
    }

    queueVisibleFeatureUpdate();
  },
);

watch(placeSearchQuery, (nextQuery) => {
  if (nextQuery.trim()) {
    return;
  }

  placeSearchController?.abort();
  placeSearchController = null;
  isSearchingPlaces.value = false;
  placeSearchResults.value = [];
  placeSearchError.value = "";
});

watch([selectedOrganization, selectedDistrict, mapScopes, searchScopes], () => {
  writeUrlState();
}, { deep: true });

watch(isPlaceSearchOpen, (nextIsOpen) => {
  syncSearchToggleButton();

  if (nextIsOpen) {
    void nextTick(() => {
      placeSearchInput.value?.focus();
    });
  }
});

watch(activeBasemapStyleId, () => {
  syncStyleMenuControl();
});

watch(isStyleMenuOpen, () => {
  syncStyleMenuControl();
});

onBeforeUnmount(() => {
  cancelAnimationFrame(updateFrame);
  placeSearchController?.abort();
  closeHoverPopup();
  closeDetails(false);
  styleMenuButton = null;
  styleMenuPanel = null;
  searchToggleButton = null;
  map.value?.remove();
  map.value = null;
});
</script>

<template>
  <div class="layout-shell">
    <aside class="info-panel">
      <div class="panel-copy">
        <!-- <p class="eyebrow">Milorg Atlas</p> -->
        <h1>Milorg 2 Utforsker</h1>
        <p class="lede">
          Alternativt grensesnitt for
          <a href="https://norskmotstandsbevegelse.no/"
            >norskmotstandsbevegelse.no</a
          >
        </p>
        <div class="filter-controls">
          <label class="filter-field">
            <select v-model="selectedOrganization">
              <option value="">Alle organisasjoner</option>
              <option
                v-for="organization in organizationOptions"
                :key="organization"
                :value="organization"
              >
                {{ organization }}
              </option>
            </select>
          </label>

          <label class="filter-field">
            <select v-model="selectedDistrict">
              <option value="">Alle distrikter</option>
              <option
                v-for="district in districtOptions"
                :key="district"
                :value="district"
              >
                {{ district }}
              </option>
            </select>
          </label>

          <fieldset class="search-scope-controls">
            <legend>Kartfilter</legend>
            <label class="search-scope-option">
              <input v-model="mapScopes.locations" type="checkbox" />
              <span>Lokasjoner</span>
            </label>
            <label class="search-scope-option">
              <input v-model="mapScopes.stations" type="checkbox" />
              <span>Stasjoner</span>
            </label>
          </fieldset>

          <div class="search-filter-box">
            <label class="filter-field">
              <input
                v-model="featureFilterQuery"
                type="search"
                placeholder="Søk.."
                spellcheck="false"
              />
            </label>

            <fieldset class="search-scope-controls search-scope-controls--inside">
              <legend>Søk i</legend>
              <label class="search-scope-option">
                <input v-model="searchScopes.locations" type="checkbox" />
                <span>Lokasjoner</span>
              </label>
              <label class="search-scope-option">
                <input v-model="searchScopes.stations" type="checkbox" />
                <span>Stasjoner</span>
              </label>
              <label class="search-scope-option">
                <input v-model="searchScopes.events" type="checkbox" />
                <span>Hendelser</span>
              </label>
              <label class="search-scope-option">
                <input v-model="searchScopes.people" type="checkbox" />
                <span>Personer</span>
              </label>
            </fieldset>
          </div>
        </div>
        <div v-if="featureFilterQuery.trim()" class="filter-results-card">
          <p v-if="filterMatches.length" class="filter-results-label">
            Viser de første {{ filterMatches.length }} treffene
          </p>
          <p v-else class="status-text">
            Ingen treff matchet det navnet i de valgte kategoriene.
          </p>

          <ul v-if="filterMatches.length" class="filter-results-list">
            <li v-for="match in filterMatches" :key="match.id">
              <button
                type="button"
                class="filter-result-button"
                @click="openFilterMatch(match)"
              >
                <span class="filter-result-kind">{{ getFilterMatchKindLabel(match) }}</span>
                <strong>{{ match.label }}</strong>
                <span class="filter-result-meta">{{ match.meta }}</span>
              </button>
            </li>
          </ul>
        </div>
        <p v-if="loading" class="status-text">Loading dataset...</p>
        <p v-else-if="loadError" class="status-text error-text">
          {{ loadError }}
        </p>
      </div>

      <section v-if="selectedFeature" class="detail-card">
        <p class="eyebrow">
          {{ selectedFeature.properties.sourceLabel }}
          <span v-if="selectedFeature.properties.placeType">
            - {{ selectedFeature.properties.placeType }}
          </span>
        </p>
        <h2>{{ selectedFeature.properties.title }}</h2>
        <p>
          {{ selectedDescriptionPreview.text }}
          <button
            v-if="selectedDescriptionPreview.truncated"
            type="button"
            class="description-inline-toggle"
            @click="isSelectedDescriptionExpanded = true"
          >
            ...
          </button>
        </p>
        <dl class="detail-list">
          <div>
            <dt>Distrikter</dt>
            <dd>
              {{ selectedFeature.properties.districts.join(", ") || "Ingen" }}
            </dd>
          </div>
          <div>
            <dt>Organisasjoner</dt>
            <dd>
              {{
                selectedFeature.properties.organizations.join(", ") || "Ingen"
              }}
            </dd>
          </div>
        </dl>

        <div class="event-section">
          <div class="event-section-header">
            <h3>Hendelser</h3>
            <span>{{ selectedFeature.properties.eventCount }}</span>
          </div>

          <div
            v-if="selectedFeature.properties.events.length"
            class="event-table-wrap"
          >
            <table class="event-table">
              <thead>
                <tr>
                  <th>Dato</th>
                  <th>Tittel</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="event in selectedFeature.properties.events"
                  :key="event.slug"
                >
                  <td>
                    <span class="date-text">{{
                      formatEventDate(event.date)
                    }}</span>
                  </td>
                  <td>
                    <a
                      href="#"
                      class="event-title-link"
                      @click.prevent="openEvent(event)"
                    >
                      {{ event.title }}
                    </a>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <p v-else>Ingen tilknyttede hendelser for dette punktet.</p>
        </div>

        <div v-if="selectedFeaturePeople.length" class="event-section">
          <div class="event-section-header">
            <h3>Personer</h3>
            <span>{{ selectedFeaturePeople.length }}</span>
          </div>

          <ul class="related-people-list">
            <li v-for="person in selectedFeaturePeople" :key="person.slug">
              <button
                type="button"
                class="filter-result-button related-person-button"
                @click="openRelatedPerson(person)"
              >
                <strong>{{ person.name }}</strong>
                <span v-if="person.secretName || person.home" class="filter-result-meta">
                  {{ [person.secretName, person.home].filter(Boolean).join(" - ") }}
                </span>
              </button>
            </li>
          </ul>
        </div>
      </section>

      <section v-else-if="activePerson" class="detail-card">
        <p class="eyebrow">Person</p>
        <h2>{{ activePerson.name }}</h2>
        <p>
          {{ activePersonDescriptionPreview.text }}
          <button
            v-if="activePersonDescriptionPreview.truncated"
            type="button"
            class="description-inline-toggle"
            @click="isActivePersonDescriptionExpanded = true"
          >
            ...
          </button>
        </p>
        <dl class="detail-list">
          <div v-if="activePerson.secretName">
            <dt>Dekknavn</dt>
            <dd>{{ activePerson.secretName }}</dd>
          </div>
          <div v-if="activePerson.home">
            <dt>Hjemsted</dt>
            <dd>{{ activePerson.home }}</dd>
          </div>
          <div v-if="activePerson.birthYear">
            <dt>Fodselsar</dt>
            <dd>{{ activePerson.birthYear }}</dd>
          </div>
          <div>
            <dt>Stasjoner</dt>
            <dd>{{ activePerson.stations.map((station) => station.title).join(", ") || "Ingen" }}</dd>
          </div>
          <div>
            <dt>Steder</dt>
            <dd>{{ activePerson.locations.map((location) => location.title).join(", ") || "Ingen" }}</dd>
          </div>
        </dl>

        <div class="event-section">
          <div class="event-section-header">
            <h3>Hendelser</h3>
            <span>{{ activePerson.events.length }}</span>
          </div>

          <div v-if="activePerson.events.length" class="event-table-wrap">
            <table class="event-table">
              <thead>
                <tr>
                  <th>Dato</th>
                  <th>Tittel</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="event in activePerson.events" :key="event.slug">
                  <td>
                    <span class="date-text">{{ formatEventDate(event.date) }}</span>
                  </td>
                  <td>
                    <a
                      href="#"
                      class="event-title-link"
                      @click.prevent="openPersonEvent(event)"
                    >
                      {{ event.title }}
                    </a>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <p v-else>Ingen tilknyttede hendelser for denne personen.</p>
        </div>
      </section>

      <section v-else class="detail-card muted">
        <h2>Inspiser et punkt</h2>
        <p>
          Klikk på et enkelt punkt eller zoom inn på en klynge for å se
          tittelen, distriktene, organisasjonene og hendelseslisten.
        </p>
      </section>
    </aside>

    <main class="map-panel">
      <div ref="mapElement" class="map-canvas" />
      <section v-show="isPlaceSearchOpen" class="map-search-panel">
        <form class="map-search-form" @submit.prevent="searchPlaces">
          <label class="map-search-field">
            <div class="map-search-input-row">
              <input
                ref="placeSearchInput"
                v-model="placeSearchQuery"
                type="search"
                name="place-search"
                placeholder="Søk etter stedsnavn.."
                autocomplete="off"
              />
              <button type="submit" :disabled="isSearchingPlaces">
                <span class="sr-only">
                  {{
                    isSearchingPlaces ? "Søker etter steder" : "Søk etter sted"
                  }}
                </span>
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  class="map-search-button-icon"
                >
                  <path
                    d="M10.5 4a6.5 6.5 0 1 0 0 13a6.5 6.5 0 0 0 0-13Zm0 0l0 0m5.1 11.6L20 20"
                    fill="none"
                    stroke="currentColor"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    stroke-width="1.8"
                  />
                </svg>
              </button>
            </div>
          </label>
        </form>

        <p v-if="placeSearchError" class="map-search-status error-text">
          {{ placeSearchError }}
        </p>
        <p
          v-else-if="
            !placeSearchResults.length &&
            placeSearchQuery.trim() &&
            !isSearchingPlaces
          "
          class="map-search-status"
        >
          Ingen steder matchet søket.
        </p>

        <ul v-if="placeSearchResults.length" class="map-search-results">
          <li
            v-for="result in placeSearchResults"
            :key="result.place_id"
            class="map-search-result"
          >
            <div>
              <p class="map-search-result-name">{{ result.display_name }}</p>
              <p v-if="result.type" class="map-search-result-type">
                {{ result.type }}
              </p>
            </div>
            <button
              type="button"
              class="map-search-go"
              @click="goToSearchResult(result)"
            >
              Gå til kart
            </button>
          </li>
        </ul>
      </section>
      <div v-if="loading || loadError" class="map-overlay">
        <p>{{ loadError || "Forbereder kart…" }}</p>
      </div>
    </main>

    <div
      ref="infoResizeHandleRef"
      class="info-panel-resize-handle"
      :style="{ left: `${infoPanelWidth}px` }"
      @pointerdown="startInfoResize"
      @pointermove="handleInfoResize"
      @pointerup="stopInfoResize"
      @pointercancel="stopInfoResize"
    />

    <div
      v-if="activeSidePanelUrl"
      ref="resizeHandleRef"
      class="event-panel-resize-handle"
      :style="{ right: `${eventPanelWidth}px` }"
      @pointerdown="startResize"
      @pointermove="handleResize"
      @pointerup="stopResize"
      @pointercancel="stopResize"
    />

    <aside
      v-if="activeSidePanelUrl"
      class="event-panel"
      :style="{ width: `${eventPanelWidth}px` }"
    >
      <div class="event-panel-header">
        <div>
          <p class="eyebrow">{{ activeSidePanelKicker }}</p>
          <h2>{{ activeSidePanelTitle }}</h2>
          <p v-if="activeEvent" class="status-text">
            <span class="date-text">{{
              formatEventDate(activeEvent.date)
            }}</span>
          </p>
        </div>
        <div class="event-panel-actions">
          <a
            :href="activeSidePanelUrl"
            class="open-external-link"
            target="_blank"
            rel="noreferrer"
            :aria-label="`Åpne ${activeSidePanelTitle} i ny fane`"
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              class="open-external-icon"
            >
              <path
                d="M14 5h5v5m0-5-8 8M10 7H7a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2v-3"
                fill="none"
                stroke="currentColor"
                stroke-linecap="round"
                stroke-linejoin="round"
                stroke-width="1.8"
              />
            </svg>
          </a>
          <button
            type="button"
            class="close-panel-button"
            aria-label="Lukk sidepanelet"
            @click="closeSidePanel"
          >
            <span aria-hidden="true">X</span>
          </button>
        </div>
      </div>

      <div class="event-frame-wrap">
        <iframe
          :src="activeSidePanelUrl"
          :title="activeSidePanelTitle"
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
  height: 100vh;
  grid-template-columns: minmax(0, 1fr);
  position: relative;
  overflow: hidden;
}

.info-panel {
  position: fixed;
  top: 0;
  left: 0;
  height: 100vh;
  width: v-bind("`${infoPanelWidth}px`");
  display: flex;
  flex-direction: column;
  gap: 1.25rem;
  padding: 1.5rem;
  background: linear-gradient(
    180deg,
    rgba(250, 245, 236, 0.94),
    rgba(239, 231, 214, 0.94)
  );
  border-right: 1px solid rgba(36, 68, 92, 0.14);
  box-shadow: inset -1px 0 0 rgba(255, 255, 255, 0.45);
  z-index: 1;
  min-height: 0;
  overflow-y: auto;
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

.filter-controls {
  display: grid;
  gap: 0.75rem;
}

.filter-field {
  display: grid;
  gap: 0.35rem;
}

.filter-field span {
  color: #7b5b3d;
  font-size: 0.74rem;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.filter-field select,
.filter-field input {
  width: 100%;
  min-height: 2.8rem;
  padding: 0.7rem 0.9rem;
  border: 1px solid rgba(36, 68, 92, 0.14);
  border-radius: 14px;
  background: rgba(255, 252, 246, 0.88);
  color: #12202d;
  font: inherit;
}

.filter-field select:focus,
.filter-field input:focus {
  outline: 2px solid rgba(36, 68, 92, 0.2);
  outline-offset: 2px;
}

.search-filter-box {
  display: grid;
  gap: 0.7rem;
  padding: 0.8rem 0.9rem;
  border: 1px solid rgba(36, 68, 92, 0.12);
  border-radius: 14px;
  background: rgba(255, 252, 246, 0.72);
}

.search-scope-controls {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.55rem;
  margin: 0;
  padding: 0.8rem 0.9rem;
  border: 1px solid rgba(36, 68, 92, 0.12);
  border-radius: 14px;
  background: rgba(255, 252, 246, 0.72);
}

.search-scope-controls--inside {
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
}

.search-scope-controls legend {
  padding: 0 0.2rem;
  color: #7b5b3d;
  font-size: 0.74rem;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.search-scope-option {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
  color: #12202d;
  font-size: 0.92rem;
}

.search-scope-option input {
  width: 1rem;
  height: 1rem;
  margin: 0;
  accent-color: #24445c;
}

.filter-results-card {
  display: grid;
  gap: 0.6rem;
  padding: 0.85rem 0.9rem;
  border: 1px solid rgba(36, 68, 92, 0.1);
  border-radius: 16px;
  background: rgba(255, 252, 246, 0.72);
}

.filter-results-label {
  margin: 0;
  color: #7b5b3d;
  font-size: 0.8rem;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}

.filter-results-list {
  display: grid;
  gap: 0.45rem;
  margin: 0;
  padding: 0;
  list-style: none;
}

.filter-result-button {
  width: 100%;
  display: grid;
  gap: 0.15rem;
  padding: 0.75rem 0.8rem;
  border: 1px solid rgba(36, 68, 92, 0.12);
  border-radius: 14px;
  background: rgba(255, 250, 240, 0.96);
  color: #12202d;
  text-align: left;
  cursor: pointer;
}

.filter-result-button strong {
  font-size: 0.96rem;
}

.filter-result-button:hover,
.filter-result-button:focus-visible {
  border-color: rgba(36, 68, 92, 0.28);
  transform: translateY(-1px);
}

.filter-result-kind,
.filter-result-meta {
  color: #566372;
  font-size: 0.78rem;
}

.filter-result-kind {
  text-transform: uppercase;
  letter-spacing: 0.08em;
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

.detail-card {
  border-radius: 18px;
}

.detail-card {
  padding: 0.95rem 1rem;
  background: rgba(255, 252, 246, 0.72);
  border: 1px solid rgba(36, 68, 92, 0.1);
  box-shadow: 0 12px 30px rgba(92, 77, 59, 0.08);
}

.detail-list dt {
  margin: 0;
  color: #7b5b3d;
  font-size: 0.74rem;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.detail-list dd {
  margin: 0.35rem 0 0;
  color: #12202d;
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

.date-text {
  white-space: nowrap;
}

.event-table thead {
  background: rgba(36, 68, 92, 0.08);
}

.event-table tbody tr + tr {
  border-top: 1px solid rgba(36, 68, 92, 0.08);
}

.close-panel-button {
  border: 1px solid rgba(36, 68, 92, 0.18);
  border-radius: 999px;
  background: rgba(255, 250, 240, 0.96);
  color: #24445c;
  cursor: pointer;
}

.event-title-link {
  color: #24445c;
  font-weight: 700;
  text-decoration: underline;
  text-decoration-thickness: 1px;
  text-underline-offset: 0.14em;
}

.description-inline-toggle,
:global(.description-inline-toggle) {
  display: inline;
  margin-left: 0.2rem;
  padding: 0;
  border: 0;
  background: transparent;
  color: #24445c;
  font: inherit;
  font-weight: 700;
  line-height: inherit;
  cursor: pointer;
  text-decoration: underline;
  text-underline-offset: 0.12em;
}

.event-panel-resize-handle {
  position: fixed;
  top: 0;
  width: 6px;
  height: 100vh;
  cursor: col-resize;
  z-index: 6;
  background: transparent;
  transition: background 0.15s ease;
}

.event-panel-resize-handle:hover {
  background: rgba(36, 68, 92, 0.2);
}

.event-panel-resize-handle:active {
  background: rgba(36, 68, 92, 0.35);
}

.info-panel-resize-handle {
  position: fixed;
  top: 0;
  width: 6px;
  height: 100vh;
  cursor: col-resize;
  z-index: 6;
  background: transparent;
  transition: background 0.15s ease;
}

.info-panel-resize-handle:hover {
  background: rgba(36, 68, 92, 0.2);
}

.info-panel-resize-handle:active {
  background: rgba(36, 68, 92, 0.35);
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
  justify-content: center;
  min-height: 2.4rem;
  min-width: 2.4rem;
  padding: 0;
  border: 1px solid rgba(36, 68, 92, 0.18);
  border-radius: 999px;
  background: rgba(255, 250, 240, 0.96);
  color: #24445c;
  text-decoration: none;
}

.open-external-icon {
  width: 1rem;
  height: 1rem;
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

.related-people-list {
  display: grid;
  gap: 0.6rem;
  margin: 0;
  padding: 0;
  list-style: none;
}

.related-person-button {
  width: 100%;
  text-align: left;
}

.detail-card.muted {
  color: #566372;
}

.map-panel {
  position: relative;
  min-height: 0;
  margin-left: v-bind("`${infoPanelWidth}px`");
}

.map-search-panel {
  position: absolute;
  top: 1rem;
  left: 1rem;
  z-index: 2;
  display: grid;
  gap: 0.65rem;
  width: min(26rem, calc(100% - 2rem));
  padding: 0.9rem;
  border: 1px solid rgba(36, 68, 92, 0.14);
  border-radius: 18px;
  background: rgba(255, 251, 244, 0.92);
  box-shadow: 0 14px 30px rgba(27, 36, 48, 0.14);
  backdrop-filter: blur(12px);
}

.map-search-form,
.map-search-field {
  display: grid;
  gap: 0.45rem;
}

.map-search-field span {
  color: #7b5b3d;
  font-size: 0.74rem;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.map-search-input-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 0.6rem;
}

.map-search-input-row input,
.map-search-input-row button,
.map-search-go {
  min-height: 2.8rem;
  border-radius: 14px;
}

.map-search-input-row input {
  width: 100%;
  padding: 0.7rem 0.9rem;
  border: 1px solid rgba(36, 68, 92, 0.14);
  background: rgba(255, 255, 255, 0.92);
  color: #12202d;
}

.map-search-input-row button,
.map-search-go {
  padding: 0.7rem 1rem;
  border: 1px solid rgba(36, 68, 92, 0.18);
  background: #24445c;
  color: #fffaf0;
  cursor: pointer;
  font-weight: 700;
}

.map-search-input-row button:disabled {
  cursor: wait;
  opacity: 0.7;
}

.map-search-input-row button {
  display: none;
  place-items: center;
  min-width: 2.8rem;
  padding: 0.7rem;
}

.map-search-button-icon {
  width: 1rem;
  height: 1rem;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.map-search-status {
  margin: 0;
  color: #41505f;
  font-size: 0.92rem;
}

.map-search-results {
  display: grid;
  gap: 0.6rem;
  max-height: min(20rem, 45vh);
  margin: 0;
  padding: 0;
  overflow: auto;
  list-style: none;
}

.map-search-result {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 0.8rem;
  align-items: start;
  padding: 0.8rem;
  border-radius: 14px;
  background: rgba(255, 255, 255, 0.72);
  border: 1px solid rgba(36, 68, 92, 0.1);
}

.map-search-result-name,
.map-search-result-type {
  margin: 0;
}

.map-search-result-name {
  color: #12202d;
  font-size: 0.95rem;
  line-height: 1.35;
}

.map-search-result-type {
  margin-top: 0.25rem;
  color: #7b5b3d;
  font-size: 0.78rem;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

.map-search-go {
  align-self: center;
  white-space: nowrap;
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

:global(.map-style-menu-control) {
  position: relative;
}

:global(.map-tool-button) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.45rem;
  min-width: 2.25rem;
  min-height: 2.25rem;
  padding: 0 0.6rem;
  border: 0;
  background: #fff;
  color: #24445c;
  font-size: 0.72rem;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  cursor: pointer;
}

:global(.map-tool-button[data-open="true"]) {
  background: #e7efe4;
  color: #173626;
}

:global(.map-tool-icon) {
  display: inline-flex;
  width: 1rem;
  height: 1rem;
}

:global(.map-tool-icon svg) {
  width: 100%;
  height: 100%;
}

:global(.map-style-trigger) {
  width: 2.25rem;
  min-width: 2.25rem;
  padding: 0;
}

:global(.map-style-menu-panel) {
  position: absolute;
  top: calc(100% + 0.45rem);
  right: 0;
  display: grid;
  min-width: 9.25rem;
  padding: 0.35rem;
  border: 1px solid rgba(36, 68, 92, 0.16);
  border-radius: 14px;
  background: rgba(255, 251, 244, 0.98);
  box-shadow: 0 14px 30px rgba(27, 36, 48, 0.16);
  backdrop-filter: blur(10px);
}

:global(.map-style-menu-panel[hidden]) {
  display: none;
}

:global(.map-style-option) {
  appearance: none;
  padding: 0.6rem 0.75rem;
  border: 0;
  border-radius: 0;
  background: transparent;
  outline: none;
  box-shadow: none;
  color: #24445c;
  font-weight: 500;
  text-align: left;
  white-space: nowrap;
  cursor: pointer;
}

:global(.map-style-option:hover) {
  background: transparent;
}

:global(.map-style-option:focus),
:global(.map-style-option:focus-visible) {
  outline: none;
  box-shadow: none;
}

:global(.map-style-option[data-active="true"]) {
  font-weight: 800;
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

:global(.poi-hover-popup .maplibregl-popup-content) {
  padding: 0.45rem 0.65rem;
  border-radius: 999px;
  background: rgba(27, 36, 48, 0.92);
  color: #fffaf0;
  font-size: 0.85rem;
  font-weight: 600;
  line-height: 1.2;
  box-shadow: 0 10px 22px rgba(27, 36, 48, 0.22);
}

:global(.poi-hover-popup .maplibregl-popup-tip) {
  border-top-color: rgba(27, 36, 48, 0.92);
}

@media (max-width: 900px) {
  .layout-shell {
    height: auto;
    min-height: 100vh;
    grid-template-columns: 1fr;
    grid-template-rows: auto minmax(55vh, 1fr);
    overflow: visible;
  }

  .info-panel {
    border-right: 0;
    border-bottom: 1px solid rgba(36, 68, 92, 0.14);
    overflow-y: visible;
  }

  .map-panel {
    min-height: 65vh;
  }

  .map-search-panel {
    top: 0.75rem;
    left: 0.75rem;
    width: min(30rem, calc(100% - 1.5rem));
    padding: 0.8rem;
  }

  .map-search-input-row,
  .map-search-result,
  .search-scope-controls {
    grid-template-columns: 1fr;
  }

  .map-search-input-row button {
    display: inline-grid;
  }

  .map-search-go {
    width: 100%;
  }

  .event-panel {
    width: 100vw;
  }

  .event-panel-resize-handle {
    display: none;
  }

  .info-panel {
    width: 100vw;
  }

  .info-panel-resize-handle {
    display: none;
  }

  .map-panel {
    margin-left: 0;
  }

  .event-panel-actions {
    flex-direction: column;
    align-items: stretch;
  }
}
</style>
