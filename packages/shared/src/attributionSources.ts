/**
 * Map data credits shown by the map's info (i) button -- web's MapInfoBar
 * and native's AviationMap attribution dialog both render this list, so the
 * two platforms can't drift apart.
 *
 * Mirrors README.md's "Data & attribution" section -- keep in sync with it.
 * Every source whose data is shown in the app: base layers, aviation
 * layers, the live overlays (model wind arrows, traffic, NOTAM areas,
 * METAR/TAF-based aerodrome colouring) and the vertical profile's terrain
 * (OpenTopoData / EU-DEM). Open-Meteo (CC BY 4.0), OGN (ODbL) and EU-DEM
 * (Copernicus: name the source, acknowledge EU funding) require the credit.
 */
/**
 * Notice the Copernicus DEM licence requires for ADAPTED GLO-30 data (our
 * hillshade, contours and offline terrain DEM are smoothed, extended and
 * re-encoded): copied verbatim from the Copernicus Data Space "User
 * Obligations" for COP-DEM. Use it wherever that data is credited (map source
 * attributions, credits list, README).
 */
export const COPERNICUS_GLO30_NOTICE =
  'produced using Copernicus WorldDEM-30 \u00a9 DLR e.V. 2010-2014 and \u00a9 Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved'

/**
 * Last row of the credits dialog (web + native): the website's full credits
 * page, with every source's licence and required notice.
 */
export const FULL_CREDITS_LINK: AttributionSource = {
  name: 'Full credits & licences',
  note: 'All data sources, their licences and required notices \u2014 openvfr.org/credits',
  url: 'https://openvfr.org/credits',
}

/**
 * Settings -> About (web + native): the open-source packages in the apps with
 * their licences. Rendered by the site from THIRD-PARTY-NOTICES.md.
 */
export const OPEN_SOURCE_LICENCES_LINK = {
  name: 'Open-source licences',
  url: 'https://openvfr.org/licences',
} as const

export interface AttributionSource {
  name: string
  note: string
  url: string
}

export const ATTRIBUTION_SOURCES: readonly AttributionSource[] = [
  { name: 'Protomaps', note: 'Vector basemap tiles, fonts, sprites (BSD-3-Clause)', url: 'https://protomaps.com/' },
  { name: 'OpenStreetMap', note: 'Basemap + landuse data (\u00a9 OpenStreetMap contributors, ODbL)', url: 'https://www.openstreetmap.org/copyright' },
  { name: 'OpenFlightMaps', note: 'Airspace, aerodromes, navaids, waypoints and runways (ODbL)', url: 'https://www.openflightmaps.org/' },
  { name: 'OpenAIP', note: 'Obstacles, plus airspace and aerodromes where OpenFlightMaps has gaps (CC BY-NC 4.0 \u2014 non-commercial use only)', url: 'https://www.openaip.net/' },
  { name: 'Länsstyrelserna \u00b7 Vindbrukskollen', note: 'Wind turbine heights and positions in Sweden (CC0 1.0; the county administrative boards ask to be named as the source)', url: 'https://vbk.lansstyrelsen.se/' },
  { name: 'Energistyrelsen \u00b7 Stamdataregister for vindkraftanl\u00e6g', note: 'Wind turbine heights and positions in Denmark (public register of the Danish Energy Agency; no explicit licence is published, credited as the source)', url: 'https://ens.dk/analyser-og-statistik/data-oversigt-over-energisektoren' },
  { name: 'Bundesnetzagentur \u00b7 Marktstammdatenregister', note: 'Wind turbine heights and positions in Germany (Datenlizenz Deutschland \u2013 Namensnennung \u2013 Version 2.0)', url: 'https://www.marktstammdatenregister.de/MaStR/Datendownload' },
  { name: 'DFS Deutsche Flugsicherung', note: 'Obstacle data set Germany (heights, positions and elevations of wind turbines, masts, chimneys, buildings; CC BY 4.0)', url: 'https://aip.dfs.de/datasets/' },
  { name: 'Land Nieder\u00f6sterreich', note: 'Wind turbine heights and positions in Lower Austria (Windkraftanlagen in Nieder\u00f6sterreich, CC BY 4.0)', url: 'https://www.noe.gv.at/noe/OGD_Detailseite.html?id=e1b09772-fd28-44db-9e35-f986d9f9882c' },
  { name: 'Land Steiermark', note: 'Luftfahrthindernisse Steiermark: heights, positions and elevations of masts and wind turbines in Styria (CC BY 4.0)', url: 'https://www.data.gv.at/katalog/datasets/e0993e81-595f-446a-8660-6277d7d67fed' },
  { name: 'Land Vorarlberg', note: 'Punktf\u00f6rmige Flughindernisse Vorarlberg: heights, positions and elevations of masts in Vorarlberg (CC BY 4.0)', url: 'https://www.data.gv.at/katalog/datasets/c101098d-c726-4cab-8f05-c4a09ccb2ccb' },
  { name: 'Austro Control', note: 'Austria: the AIP (aerodrome information, frequencies, circuits, routes) and the obstacle data set (heights, positions and elevations of wind turbines, masts and towers). © Austro Control GmbH, CC BY 4.0', url: 'https://www.austrocontrol.at/en/pilots/pre-flight_preparation/aim_products/obstacle_data_set_icao' },
  { name: 'National Geographic Institute Belgium (NGI/IGN)', note: 'Obstacle data set Belgium (heights, positions and elevations of wind turbines, masts, chimneys, buildings; CC BY 4.0)', url: 'https://www.geo.be/catalog/details/94bc04de-a424-11eb-a0b2-24418cae2e72?l=en' },
  { name: 'Naviair · VFR Flight Guide Denmark', note: 'Aerodrome information, frequencies, circuits and routes in Denmark (© Naviair / Trafikstyrelsen; the source is shown with each value)', url: 'https://aim.naviair.dk/' },
  { name: 'DFS · AIP VFR Germany', note: 'Aerodrome information, frequencies, circuits and routes in Germany, read from the AIP VFR and its visual charts (© DFS Deutsche Flugsicherung; the source is shown with each value)', url: 'https://aip.dfs.de/basicVFR/' },
  { name: 'LFV', note: 'En-route obstacle data in Sweden (heights and elevations of masts, towers, chimneys) and temporary restricted/danger areas set up by AIP supplements (CC BY 4.0 as published for LFV\u2019s open geodata services), the Daily Use Plan of planned activity in restricted and danger areas (published by LFV AMC Sweden, source named as LFV), and the aerodrome and airspace information of eAIP Sweden (\u00a9 LFV)', url: 'https://daim.lfv.se/echarts/dronechart/API/' },
  { name: 'Svenska Segelflygf\u00f6rbundet', note: 'Soaring sectors in Sweden (the federation\u2019s airspace file; not part of the AIP)', url: 'https://flygsport.se/grenar/segelflyg/segelflyget/verksamhet/luftrum' },
  { name: 'Worldwide Soaring Turnpoint Exchange', note: 'Gliding sectors in Denmark (a volunteer-maintained airspace file derived from AIP Denmark; unofficial)', url: 'https://www.soaringweb.org/Airspace/DK/HomePage.html' },
  { name: 'Deutscher Aero Club (DAeC)', note: 'Wave windows and gliding sectors in control zones in Germany (the DAeC airspace file; not part of the AIP)', url: 'https://www.daec.de/fachbereiche/luftraum-flugsicherheit-betrieb/luftraumdaten/' },
  { name: 'Copernicus DEM GLO-30', note: `Hillshade, contour lines, offline terrain \u2014 ${COPERNICUS_GLO30_NOTICE}`, url: 'https://doi.org/10.5270/ESA-c5d3d65' },
  { name: 'ESRI', note: 'Satellite imagery basemap toggle (proprietary, ESRI terms apply)', url: 'https://www.esri.com/en-us/legal/terms/full-master-agreement' },
  { name: 'OpenSky Network', note: 'Live air traffic (ADS-B) and the aircraft database (registration and type)', url: 'https://opensky-network.org/' },
  { name: 'Open Glider Network', note: 'Live glider / FLARM traffic and the device database (registration and type; ODbL)', url: 'https://www.glidernet.org/' },
  { name: 'FAA NOTAM Management Service', note: 'NOTAMs and NOTAM areas', url: 'https://www.faa.gov/air_traffic/publications/atpubs/notam_html/' },
  { name: 'aviationweather.gov (NOAA)', note: 'METAR and TAF', url: 'https://aviationweather.gov/' },
  { name: 'OpenTopoData \u00b7 EU-DEM v1.1', note: 'Terrain along the route (vertical profile, MSA, ground elevation). EU-DEM: Copernicus Land Monitoring Service, produced with funding by the European Union', url: 'https://www.opentopodata.org/datasets/eudem/' },
  { name: 'Open-Meteo', note: 'Weather data by Open-Meteo.com \u2014 model wind on the map, winds aloft, forecast wind (CC BY 4.0)', url: 'https://open-meteo.com/' },
]
