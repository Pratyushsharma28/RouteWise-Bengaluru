import { bmtcService } from '../integrations/bmtc/bmtc.service.js';
import { metroService } from '../integrations/metro/metro.service.js';
import type {
  MetroDeparturesQuery,
  MetroJourneySearchQuery,
  MetroStationSearchOptions,
} from '../integrations/metro/metro.types.js';

export async function getBmtcRoutes(query?: string) {
  return bmtcService.listRoutes(query);
}

export async function getMetroDatasetStatus() {
  return metroService.getDatasetMetadata();
}

export async function getMetroLines(includeShapes = false) {
  return metroService.listLines({ includeShapes });
}

export async function getMetroStations(
  options?: MetroStationSearchOptions | string,
) {
  if (typeof options === 'string') {
    return metroService.listStations(options);
  }
  if (!options) {
    return metroService.listStations();
  }
  return metroService.searchStations(options);
}

export async function getMetroStationConnections(stationId: string) {
  return metroService.getConnections(stationId);
}

export async function getMetroStationTimetable(
  stationId: string,
  serviceDate?: string,
) {
  return metroService.getTimetable(stationId, serviceDate);
}

export async function getMetroStationDepartures(query: MetroDeparturesQuery) {
  return metroService.getScheduledDepartures(query);
}

export async function getMetroRouteShapes(routeId?: string) {
  return metroService.getRouteShapes(routeId);
}

export async function findMetroJourneys(query: MetroJourneySearchQuery) {
  return metroService.findStationJourneys(query);
}

export async function getMetroFare(fromStationId: string, toStationId: string) {
  return metroService.estimateFare(fromStationId, toStationId);
}
