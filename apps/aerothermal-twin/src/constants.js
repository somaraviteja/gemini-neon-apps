/**
 * Shared physical constants, material optical/thermal properties, and grid defaults
 * for AeroThermal Twin.
 */

export const GRID_NX = 72;
export const GRID_NY = 56;
export const CELL_SIZE_M = 4.0; // 4 meters per grid cell (288m x 224m urban district)

export const GROUND = {
  ASPHALT: 0,
  CONCRETE: 1,
  COOL_LIMESTONE: 2,
  WATER_PLAZA: 3,
  GRASS_PARK: 4,
};

export const ROOF = {
  STANDARD: 0,
  GREEN_ROOF: 1,
};

export const CANOPY = {
  NONE: 0,
  OAK_TREE: 1,
  SHADE_SAIL: 2,
};

export const GROUND_PROPS = {
  [GROUND.ASPHALT]: {
    name: 'Dark Asphalt',
    albedo: 0.08,
    emissivity: 0.95,
    evapCoolW: 0,
    airSinkC: 0.0,
    thermalMass: 0.65,
    heatFactor: 1.0,
    baseColor: [44, 47, 54],
  },
  [GROUND.CONCRETE]: {
    name: 'Urban Concrete',
    albedo: 0.28,
    emissivity: 0.92,
    evapCoolW: 0,
    airSinkC: 0.0,
    thermalMass: 0.72,
    heatFactor: 0.82,
    baseColor: [98, 102, 108],
  },
  [GROUND.COOL_LIMESTONE]: {
    name: 'Cool Limestone',
    albedo: 0.68,
    emissivity: 0.88,
    evapCoolW: 15,
    airSinkC: 0.35,
    thermalMass: 0.80,
    heatFactor: 0.42,
    baseColor: [204, 198, 184],
  },
  [GROUND.WATER_PLAZA]: {
    name: 'Evaporative Mist Plaza',
    albedo: 0.14,
    emissivity: 0.96,
    evapCoolW: 280,
    airSinkC: 4.8,
    thermalMass: 0.95,
    heatFactor: 0.18,
    baseColor: [38, 134, 158],
  },
  [GROUND.GRASS_PARK]: {
    name: 'Park Turf',
    albedo: 0.24,
    emissivity: 0.94,
    evapCoolW: 120,
    airSinkC: 1.4,
    thermalMass: 0.75,
    heatFactor: 0.48,
    baseColor: [74, 126, 76],
  },
};

export const CANOPY_PROPS = {
  [CANOPY.NONE]: {
    name: 'Open Sky',
    shadeFraction: 0.0,
    evapCoolW: 0,
    airSinkC: 0.0,
    windDrag: 0.0,
    heightM: 0,
  },
  [CANOPY.OAK_TREE]: {
    name: 'Mature Oak Canopy',
    shadeFraction: 0.84,
    evapCoolW: 195,
    airSinkC: 2.9,
    windDrag: 0.18,
    heightM: 11.5,
  },
  [CANOPY.SHADE_SAIL]: {
    name: 'Plaza Shade Sail',
    shadeFraction: 0.88,
    evapCoolW: 10,
    airSinkC: 0.55,
    windDrag: 0.03,
    heightM: 6.5,
  },
};

export const ROOF_PROPS = {
  [ROOF.STANDARD]: {
    name: 'Dark Bitumen Roof',
    albedo: 0.14,
    evapCoolW: 0,
    plumeHeatC: 1.6,
  },
  [ROOF.GREEN_ROOF]: {
    name: 'Living Green Roof',
    albedo: 0.28,
    evapCoolW: 165,
    plumeHeatC: -1.35,
  },
};

export const BRUSHES = [
  { id: 'tree', label: 'Oak Tree', short: 'Tree', key: '1', desc: 'Dense shade + evapotranspiration + soft wind drag', color: '#34d399' },
  { id: 'green_roof', label: 'Green Roof', short: 'Green Roof', key: '2', desc: 'Cools building rooftops & lowers thermal plume', color: '#84cc16' },
  { id: 'limestone', label: 'Cool Limestone', short: 'Limestone', key: '3', desc: 'High-albedo (0.68) reflective stone paving', color: '#e7e0cf' },
  { id: 'water', label: 'Mist Plaza', short: 'Mist Plaza', key: '4', desc: 'Evaporative water basin & cool downwind plume', color: '#38bdf8' },
  { id: 'shade_sail', label: 'Shade Sails', short: 'Shade Sail', key: '5', desc: '88% solar block with open street-level breeze', color: '#fbbf24' },
  { id: 'tower', label: 'Extrude Tower', short: 'Tower +', key: '6', desc: 'Raise buildings to sculpt wind canyons & shadows', color: '#94a3b8' },
  { id: 'demolish', label: 'Demolish / Clear', short: 'Demolish', key: '7', desc: 'Remove buildings or clear interventions to asphalt', color: '#f87171' },
  { id: 'probe', label: 'Inspect Probe', short: 'Probe', key: '8', desc: 'Hover to read UTCI without modifying the city', color: '#c084fc' },
];
