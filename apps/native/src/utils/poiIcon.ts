import type { ImageSourcePropType } from 'react-native'
import { isNdbType } from '@open-vfr/shared/waypointLabels'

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
  lighthouse:  require('../../assets/poi_icons/lmk-lighthouse.png'),
  floodlight:  require('../../assets/poi_icons/lmk-floodlight.png'),
}

export function obstacleIcon(kind: unknown): ImageSourcePropType {
  return OBSTACLE[String(kind ?? '')] ?? OBSTACLE_OTHER
}
export function landmarkIcon(kind: unknown): ImageSourcePropType {
  return LANDMARK[String(kind ?? '')] ?? LANDMARK.church!
}

const NAVAID: Record<string, ImageSourcePropType> = {
  VOR: require('../../assets/poi_icons/nav-vor.png'),
  NDB: require('../../assets/poi_icons/nav-ndb.png'),
}
/** VOR-type navaids (VOR, DVOR, VOR/DME, VORTAC) get the VOR symbol, the NDB and homers the NDB one. */
export function navaidIcon(kindOrType: unknown): ImageSourcePropType {
  return isNdbType(String(kindOrType ?? '')) ? NAVAID.NDB! : NAVAID.VOR!
}
const WAYPOINT: Record<string, ImageSourcePropType> = {
  MRP: require('../../assets/poi_icons/wp-mrp.png'),
  RP:  require('../../assets/poi_icons/wp-rp.png'),
}
export function waypointIcon(type: unknown): ImageSourcePropType {
  return WAYPOINT[String(type ?? '').toUpperCase()] ?? WAYPOINT.RP!
}
