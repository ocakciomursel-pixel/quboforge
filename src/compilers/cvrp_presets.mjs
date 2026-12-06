// SPDX-License-Identifier: Apache-2.0
// Real Turkish fleet-routing recipes for the CVRP compiler.
//
// Coordinates are approximate centroids of the named industrial zones and
// districts (WGS84, decimal degrees), good enough for routing at city scale; a
// stop can always be re-geocoded through POST /api/geocode. Demands are illustrative kilogram loads, not measured customer orders.
//
// roadTable: an embedded road distance (km) and duration (min) matrix for the
// depot + stops, measured once with OSRM or Google and written into this file by
//   node scripts/fetch-road-tables.mjs            (needs network access)
// While a recipe has roadTable === null the studio opens instantly with the
// documented estimate (great-circle km x TR_ROAD_FACTOR, see cvrp.mjs) and the
// "live road network" button fetches the real table from the server.

export const CVRP_PRESETS = {
  istanbul_osb: {
    key: 'istanbul_osb',
    kind: 'geo',
    region: 'marmara',
    vehicles: 4,
    capacity: 60,
    unit: 'kg',
    depot: { label: 'Tuzla OSB Merkez Depo', lat: 40.8846, lng: 29.3726 },
    stops: [
      { label: 'Gebze OSB', lat: 40.818, lng: 29.462, demand: 18 },
      { label: 'Çayırova Şekerpınar', lat: 40.83, lng: 29.38, demand: 12 },
      { label: 'Dilovası OSB', lat: 40.779, lng: 29.545, demand: 16 },
      { label: 'Pendik Kurtköy', lat: 40.91, lng: 29.3, demand: 9 },
      { label: 'Kartal', lat: 40.889, lng: 29.188, demand: 7 },
      { label: 'Ataşehir', lat: 40.984, lng: 29.124, demand: 6 },
      { label: 'Ümraniye Dudullu OSB', lat: 41.008, lng: 29.16, demand: 14 },
      { label: 'Kağıthane', lat: 41.08, lng: 28.97, demand: 8 },
      { label: 'Maslak', lat: 41.111, lng: 29.02, demand: 5 },
      { label: 'Bayrampaşa', lat: 41.044, lng: 28.907, demand: 10 },
      { label: 'Zeytinburnu', lat: 40.994, lng: 28.905, demand: 9 },
      { label: 'İkitelli OSB', lat: 41.07, lng: 28.8, demand: 20 },
      { label: 'Hadımköy', lat: 41.15, lng: 28.63, demand: 15 },
      { label: 'Esenyurt', lat: 41.033, lng: 28.675, demand: 11 },
      { label: 'Beylikdüzü OSB', lat: 41.0, lng: 28.64, demand: 13 },
      { label: 'Bağcılar', lat: 41.039, lng: 28.857, demand: 8 },
      { label: 'Tuzla Tersaneler', lat: 40.823, lng: 29.3, demand: 10 },
      { label: 'Sancaktepe Samandıra', lat: 40.99, lng: 29.23, demand: 7 },
    ],
    roadTable: null,
  },
  ankara_ostim: {
    key: 'ankara_ostim',
    kind: 'geo',
    region: 'ic-anadolu',
    vehicles: 3,
    capacity: 50,
    unit: 'kg',
    depot: { label: 'OSTİM OSB Depo', lat: 39.97, lng: 32.745 },
    stops: [
      { label: 'İvedik OSB', lat: 39.993, lng: 32.76, demand: 16 },
      { label: 'Sincan 1. OSB', lat: 39.948, lng: 32.56, demand: 18 },
      { label: 'Şaşmaz Oto Sanayi', lat: 39.94, lng: 32.705, demand: 9 },
      { label: 'Siteler Mobilya', lat: 39.962, lng: 32.892, demand: 12 },
      { label: 'Kahramankazan', lat: 40.205, lng: 32.683, demand: 10 },
      { label: 'Saray Sanayi', lat: 40.1, lng: 32.71, demand: 7 },
      { label: 'Macunköy', lat: 39.985, lng: 32.782, demand: 8 },
      { label: 'Balgat', lat: 39.905, lng: 32.813, demand: 6 },
      { label: 'Kızılay', lat: 39.92, lng: 32.854, demand: 5 },
      { label: 'Gölbaşı', lat: 39.79, lng: 32.805, demand: 9 },
      { label: 'Esenboğa', lat: 40.11, lng: 32.99, demand: 7 },
      { label: 'Mamak', lat: 39.93, lng: 32.92, demand: 6 },
      { label: 'Etimesgut', lat: 39.95, lng: 32.67, demand: 8 },
      { label: 'Elvankent', lat: 39.937, lng: 32.63, demand: 7 },
    ],
    roadTable: null,
  },
  izmir_ege: {
    key: 'izmir_ege',
    kind: 'geo',
    region: 'ege',
    vehicles: 3,
    capacity: 55,
    unit: 'kg',
    depot: { label: 'Kemalpaşa OSB Depo', lat: 38.452, lng: 27.356 },
    stops: [
      { label: 'Aliağa', lat: 38.8, lng: 26.97, demand: 18 },
      { label: 'Menemen', lat: 38.607, lng: 27.07, demand: 9 },
      { label: 'Çiğli Atatürk OSB', lat: 38.49, lng: 27.01, demand: 16 },
      { label: 'Pınarbaşı', lat: 38.43, lng: 27.22, demand: 8 },
      { label: 'Bornova', lat: 38.462, lng: 27.217, demand: 7 },
      { label: 'Işıkkent', lat: 38.402, lng: 27.197, demand: 10 },
      { label: 'Torbalı', lat: 38.16, lng: 27.36, demand: 12 },
      { label: 'Gaziemir Serbest Bölge', lat: 38.322, lng: 27.15, demand: 11 },
      { label: 'Bayraklı', lat: 38.462, lng: 27.165, demand: 5 },
      { label: 'Karşıyaka', lat: 38.46, lng: 27.11, demand: 6 },
      { label: 'Buca', lat: 38.388, lng: 27.175, demand: 7 },
      { label: 'Turgutlu', lat: 38.5, lng: 27.7, demand: 9 },
      { label: 'Manisa OSB', lat: 38.615, lng: 27.39, demand: 17 },
      { label: 'Torbalı Pancar OSB', lat: 38.256, lng: 27.438, demand: 8 },
    ],
    roadTable: null,
  },
  grid24: {
    key: 'grid24',
    kind: 'grid',
    customers: 24,
    vehicles: 4,
    seed: 2026,
  },
};

/** Order of the recipes in the studio (the first one opens by default). */
export const CVRP_PRESET_ORDER = ['istanbul_osb', 'ankara_ostim', 'izmir_ege', 'grid24'];

/**
 * Small offline gazetteer of Turkish industrial zones (approximate centroids).
 * Used by the studio under file:// and by the server when no geocoder answers.
 */
export const TR_GAZETTEER = [
  { label: 'Tuzla OSB', lat: 40.8846, lng: 29.3726, region: 'İstanbul' },
  { label: 'Gebze OSB (GOSB)', lat: 40.818, lng: 29.462, region: 'Kocaeli' },
  { label: 'Gebze Plastikçiler OSB', lat: 40.856, lng: 29.417, region: 'Kocaeli' },
  { label: 'Çayırova Şekerpınar', lat: 40.83, lng: 29.38, region: 'Kocaeli' },
  { label: 'Dilovası OSB', lat: 40.779, lng: 29.545, region: 'Kocaeli' },
  { label: 'İzmit', lat: 40.765, lng: 29.94, region: 'Kocaeli' },
  { label: 'Pendik Kurtköy', lat: 40.91, lng: 29.3, region: 'İstanbul' },
  { label: 'Kartal', lat: 40.889, lng: 29.188, region: 'İstanbul' },
  { label: 'Ataşehir', lat: 40.984, lng: 29.124, region: 'İstanbul' },
  { label: 'Ümraniye Dudullu OSB', lat: 41.008, lng: 29.16, region: 'İstanbul' },
  { label: 'Sancaktepe Samandıra', lat: 40.99, lng: 29.23, region: 'İstanbul' },
  { label: 'Kağıthane', lat: 41.08, lng: 28.97, region: 'İstanbul' },
  { label: 'Maslak', lat: 41.111, lng: 29.02, region: 'İstanbul' },
  { label: 'Bayrampaşa', lat: 41.044, lng: 28.907, region: 'İstanbul' },
  { label: 'Zeytinburnu', lat: 40.994, lng: 28.905, region: 'İstanbul' },
  { label: 'İkitelli OSB Başakşehir', lat: 41.07, lng: 28.8, region: 'İstanbul' },
  { label: 'Bağcılar', lat: 41.039, lng: 28.857, region: 'İstanbul' },
  { label: 'Hadımköy', lat: 41.15, lng: 28.63, region: 'İstanbul' },
  { label: 'Esenyurt', lat: 41.033, lng: 28.675, region: 'İstanbul' },
  { label: 'Beylikdüzü OSB', lat: 41.0, lng: 28.64, region: 'İstanbul' },
  { label: 'Tuzla Tersaneler', lat: 40.823, lng: 29.3, region: 'İstanbul' },
  { label: 'Bursa Nilüfer OSB', lat: 40.231, lng: 28.952, region: 'Bursa' },
  { label: 'Bursa Demirtaş OSB', lat: 40.272, lng: 29.09, region: 'Bursa' },
  { label: 'OSTİM OSB', lat: 39.97, lng: 32.745, region: 'Ankara' },
  { label: 'İvedik OSB', lat: 39.993, lng: 32.76, region: 'Ankara' },
  { label: 'Sincan 1. OSB', lat: 39.948, lng: 32.56, region: 'Ankara' },
  { label: 'Şaşmaz Oto Sanayi', lat: 39.94, lng: 32.705, region: 'Ankara' },
  { label: 'Siteler Mobilya', lat: 39.962, lng: 32.892, region: 'Ankara' },
  { label: 'Kahramankazan', lat: 40.205, lng: 32.683, region: 'Ankara' },
  { label: 'Macunköy', lat: 39.985, lng: 32.782, region: 'Ankara' },
  { label: 'Gölbaşı', lat: 39.79, lng: 32.805, region: 'Ankara' },
  { label: 'Esenboğa', lat: 40.11, lng: 32.99, region: 'Ankara' },
  { label: 'Kemalpaşa OSB', lat: 38.452, lng: 27.356, region: 'İzmir' },
  { label: 'Aliağa', lat: 38.8, lng: 26.97, region: 'İzmir' },
  { label: 'Menemen', lat: 38.607, lng: 27.07, region: 'İzmir' },
  { label: 'Çiğli Atatürk OSB', lat: 38.49, lng: 27.01, region: 'İzmir' },
  { label: 'Pınarbaşı', lat: 38.43, lng: 27.22, region: 'İzmir' },
  { label: 'Bornova', lat: 38.462, lng: 27.217, region: 'İzmir' },
  { label: 'Işıkkent', lat: 38.402, lng: 27.197, region: 'İzmir' },
  { label: 'Torbalı', lat: 38.16, lng: 27.36, region: 'İzmir' },
  { label: 'Torbalı Pancar OSB', lat: 38.256, lng: 27.438, region: 'İzmir' },
  { label: 'Gaziemir Serbest Bölge', lat: 38.322, lng: 27.15, region: 'İzmir' },
  { label: 'Manisa OSB', lat: 38.615, lng: 27.39, region: 'Manisa' },
  { label: 'Turgutlu', lat: 38.5, lng: 27.7, region: 'Manisa' },
];
