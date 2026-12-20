/**
 * Map icon per obstacle `kind` (MapLibre `icon-image` expression), the native counterpart of the web obstacle layer
 * in apps/web/src/styles/map-style.ts. Every image named here must be registered in AviationMap's <Images>.
 *
 * Water towers use the landmark water-tower image: web draws its obstacle water tower from the same symbol in the same
 * colour (OBSTACLE_COLORS.waterTower), so no separate obstacle asset exists.
 */
export const OBSTACLE_ICON_IMAGE = ['match', ['get', 'kind'],
  'wind_turbine', 'obs-wind-turbine',
  'tower',        'obs-tower',
  'chimney',      'obs-chimney',
  'building',     'obs-building',
  'water_tower',  'lmk-water-tower',
  'obs-other',
] as const
