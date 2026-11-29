import type { ImageSourcePropType } from 'react-native'

/** The map's own symbol for an obstacle or landmark kind (the same PNGs the map layers use), for the popups. */
const OBSTACLE: Record<string, ImageSourcePropType> = {
  wind_turbine: require('../../assets/poi_icons/obs-wind-turbine.png'),
  tower:        require('../../assets/poi_icons/obs-tower.png'),
  chimney:      require('../../assets/poi_icons/obs-chimney.png'),
  building:     require('../../assets/poi_icons/obs-building.png'),
  water_tower:  require('../../assets/poi_icons/lmk-water-tower.png'),
}
const OBSTACLE_OTHER: ImageSourcePropType = require('../../assets/poi_icons/obs-other.png')

const LANDMARK: Record<string, ImageSourcePropType> = {
  church:      require('../../assets/poi_icons/lmk-church.png'),
  mast:        require('../../assets/poi_icons/lmk-mast.png'),
  windmill:    require('../../assets/poi_icons/lmk-windmill.png'),
  water_tower: require('../../assets/poi_icons/lmk-water-tower.png'),
  chimney:     require('../../assets/poi_icons/lmk-chimney.png'),
}

export function obstacleIcon(kind: unknown): ImageSourcePropType {
  return OBSTACLE[String(kind ?? '')] ?? OBSTACLE_OTHER
}
export function landmarkIcon(kind: unknown): ImageSourcePropType {
  return LANDMARK[String(kind ?? '')] ?? LANDMARK.church!
}
