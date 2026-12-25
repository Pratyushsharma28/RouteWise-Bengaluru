export type GtfsProvider = 'bmtc' | 'metro';

export interface GtfsDatasetMetadata {
  provider: GtfsProvider;
  displayName: string;
  sourceUrl: string;
  licenseName: string;
  licenseUrl: string;
  attribution: string;
  isCommunityMaintained: true;
  isOfficialLiveFeed: false;
  caveats: string;
}

/**
 * Source attribution and license metadata verified from upstream repositories.
 * Both datasets are community-maintained unofficial feeds under ODbL-1.0.
 */
export const GTFS_PROVIDER_METADATA: Record<GtfsProvider, GtfsDatasetMetadata> = {
  bmtc: {
    provider: 'bmtc',
    displayName: 'BMTC Bus GTFS (Community)',
    sourceUrl: 'https://github.com/Vonter/bmtc-gtfs',
    licenseName: 'ODbL-1.0',
    licenseUrl: 'https://opendatacommons.org/licenses/odbl/1-0/',
    attribution:
      'Community-maintained GTFS from Vonter/bmtc-gtfs (ODbL-1.0). Underlying transit content remains copyright BMTC (Bangalore Metropolitan Transport Corporation). Not an official live feed.',
    isCommunityMaintained: true,
    isOfficialLiveFeed: false,
    caveats:
      'Derived from Namma BMTC 2.0. Arrival and departure times are set equal at stops; missing intermediate stop times are distance-interpolated and may contain upstream inaccuracies.',
  },
  metro: {
    provider: 'metro',
    displayName: 'Namma Metro GTFS (Community)',
    sourceUrl: 'https://github.com/Vonter/bmrcl-gtfs',
    licenseName: 'ODbL-1.0',
    licenseUrl: 'https://opendatacommons.org/licenses/odbl/1-0/',
    attribution:
      'Community-maintained GTFS from Vonter/bmrcl-gtfs (Vivek Matthew, ODbL-1.0), derived from BMRCL timetables and OpenStreetMap. Not an official live feed.',
    isCommunityMaintained: true,
    isOfficialLiveFeed: false,
    caveats:
      'Intermediate stop timings are approximated from stop spacing, average speed, and dwell times. Short-loop trains may not be comprehensively listed.',
  },
};

export const REQUIRED_GTFS_FILES = [
  'agency.txt',
  'stops.txt',
  'routes.txt',
  'trips.txt',
  'stop_times.txt',
] as const;

export const OPTIONAL_GTFS_FILES = [
  'calendar.txt',
  'calendar_dates.txt',
  'shapes.txt',
  'transfers.txt',
  'fare_attributes.txt',
  'fare_rules.txt',
  'feed_info.txt',
] as const;

export type GtfsFileName =
  | (typeof REQUIRED_GTFS_FILES)[number]
  | (typeof OPTIONAL_GTFS_FILES)[number];

export type GtfsImportStatus =
  | 'pending'
  | 'validating'
  | 'staging'
  | 'staged'
  | 'activating'
  | 'active'
  | 'superseded'
  | 'failed'
  | 'rolled_back';

export type GtfsValidationStatus =
  | 'pending'
  | 'passed'
  | 'passed_with_warnings'
  | 'failed';

export interface GtfsRejection {
  fileName: string;
  rowNumber?: number;
  recordKey?: string;
  reasonCode: string;
  reason: string;
}

export interface GtfsImportCounts {
  agencies: number;
  stops: number;
  routes: number;
  calendar: number;
  calendarDates: number;
  shapes: number;
  shapePoints: number;
  trips: number;
  stopTimes: number;
  transfers: number;
  fareAttributes: number;
  fareRules: number;
  feedInfo: number;
}

export interface GtfsValidationReport {
  provider: GtfsProvider;
  archiveFilename: string;
  archiveSha256: string;
  archiveSizeBytes: number;
  validationStatus: GtfsValidationStatus;
  presentFiles: string[];
  missingRequiredFiles: string[];
  missingOptionalFiles: string[];
  recordCounts: GtfsImportCounts;
  rejectedCounts: Record<string, number>;
  rejections: GtfsRejection[];
  warnings: string[];
  errors: string[];
  feedVersion: string | null;
  feedStartDate: string | null;
  feedEndDate: string | null;
  feedTimezone: string;
  validatedAt: string;
}

export interface GtfsImportRecord {
  id: string;
  provider: GtfsProvider;
  sourceUrl: string;
  licenseName: string;
  licenseUrl: string;
  attribution: string;
  isCommunityMaintained: boolean;
  isOfficialLiveFeed: boolean;
  archiveFilename: string;
  archiveSha256: string;
  archiveSizeBytes: number;
  feedVersion: string | null;
  feedStartDate: string | null;
  feedEndDate: string | null;
  feedTimezone: string;
  status: GtfsImportStatus;
  validationStatus: GtfsValidationStatus;
  isActive: boolean;
  recordCounts: GtfsImportCounts;
  rejectedCounts: Record<string, number>;
  errorSummary: string | null;
  importedAt: string;
  validatedAt: string | null;
  activatedAt: string | null;
  supersededAt: string | null;
}

export interface GtfsFeedInfoRow {
  import_id: string;
  provider: GtfsProvider;
  feed_publisher_name: string | null;
  feed_publisher_url: string | null;
  feed_lang: string | null;
  default_lang: string | null;
  feed_start_date: string | null;
  feed_end_date: string | null;
  feed_version: string | null;
  feed_contact_email: string | null;
  feed_contact_url: string | null;
}

export interface GtfsAgencyRow {
  import_id: string;
  provider: GtfsProvider;
  agency_id: string;
  source_agency_key: string;
  agency_name: string;
  agency_url: string | null;
  agency_timezone: string;
  agency_lang: string | null;
  agency_phone: string | null;
  agency_fare_url: string | null;
  agency_email: string | null;
}

export interface GtfsStopRow {
  import_id: string;
  provider: GtfsProvider;
  stop_id: string;
  source_stop_key: string;
  stop_code: string | null;
  stop_name: string;
  tts_stop_name: string | null;
  stop_desc: string | null;
  stop_lat: number;
  stop_lon: number;
  location: string; // EWKT: SRID=4326;POINT(lon lat)
  zone_id: string | null;
  stop_url: string | null;
  location_type: number;
  parent_station: string | null;
  stop_timezone: string | null;
  wheelchair_boarding: number;
  platform_code: string | null;
}

export interface GtfsRouteRow {
  import_id: string;
  provider: GtfsProvider;
  route_id: string;
  source_route_key: string;
  agency_id: string | null;
  route_short_name: string | null;
  route_long_name: string | null;
  route_desc: string | null;
  route_type: number;
  route_url: string | null;
  route_color: string | null;
  route_text_color: string | null;
  route_sort_order: number | null;
  continuous_pickup: number | null;
  continuous_drop_off: number | null;
}

export interface GtfsCalendarRow {
  import_id: string;
  provider: GtfsProvider;
  service_id: string;
  source_service_key: string;
  monday: boolean;
  tuesday: boolean;
  wednesday: boolean;
  thursday: boolean;
  friday: boolean;
  saturday: boolean;
  sunday: boolean;
  start_date: string;
  end_date: string;
}

export interface GtfsCalendarDateRow {
  import_id: string;
  provider: GtfsProvider;
  service_id: string;
  source_service_key: string;
  service_date: string;
  exception_type: number;
}

export interface GtfsShapeRow {
  import_id: string;
  provider: GtfsProvider;
  shape_id: string;
  source_shape_key: string;
  point_count: number;
  total_distance_traveled: number | null;
}

export interface GtfsShapePointRow {
  import_id: string;
  provider: GtfsProvider;
  shape_id: string;
  shape_pt_sequence: number;
  shape_pt_lat: number;
  shape_pt_lon: number;
  location: string; // EWKT: SRID=4326;POINT(lon lat)
  shape_dist_traveled: number | null;
}

export interface GtfsTripRow {
  import_id: string;
  provider: GtfsProvider;
  trip_id: string;
  source_trip_key: string;
  route_id: string;
  service_id: string;
  trip_headsign: string | null;
  trip_short_name: string | null;
  direction_id: number | null;
  block_id: string | null;
  shape_id: string | null;
  wheelchair_accessible: number | null;
  bikes_allowed: number | null;
}

export interface GtfsStopTimeRow {
  import_id: string;
  provider: GtfsProvider;
  trip_id: string;
  stop_sequence: number;
  stop_id: string;
  arrival_time: string | null;
  departure_time: string | null;
  arrival_seconds: number | null;
  departure_seconds: number | null;
  arrival_day_offset: number | null;
  departure_day_offset: number | null;
  stop_headsign: string | null;
  pickup_type: number | null;
  drop_off_type: number | null;
  continuous_pickup: number | null;
  continuous_drop_off: number | null;
  shape_dist_traveled: number | null;
  timepoint: number | null;
}

export interface GtfsTransferRow {
  import_id: string;
  provider: GtfsProvider;
  transfer_key: string;
  from_stop_id: string | null;
  to_stop_id: string | null;
  from_route_id: string | null;
  to_route_id: string | null;
  from_trip_id: string | null;
  to_trip_id: string | null;
  transfer_type: number;
  min_transfer_time: number | null;
}

export interface GtfsFareAttributeRow {
  import_id: string;
  provider: GtfsProvider;
  fare_id: string;
  source_fare_key: string;
  price: number;
  currency_type: string;
  payment_method: number;
  transfers: number | null;
  agency_id: string | null;
  transfer_duration: number | null;
}

export interface GtfsFareRuleRow {
  import_id: string;
  provider: GtfsProvider;
  rule_key: string;
  fare_id: string;
  route_id: string | null;
  origin_id: string | null;
  destination_id: string | null;
  contains_id: string | null;
}

export interface GtfsImportRejectionRow {
  import_id: string;
  provider: GtfsProvider;
  file_name: string;
  row_number: number | null;
  record_key: string | null;
  reason_code: string;
  reason: string;
}

export interface GtfsProgressEvent {
  stage: 'checksum' | 'zip' | 'validate' | 'stage' | 'complete' | 'rollback' | 'activate';
  fileName?: string;
  processedRows?: number;
  message: string;
}

export type GtfsProgressCallback = (event: GtfsProgressEvent) => void;

export function emptyImportCounts(): GtfsImportCounts {
  return {
    agencies: 0,
    stops: 0,
    routes: 0,
    calendar: 0,
    calendarDates: 0,
    shapes: 0,
    shapePoints: 0,
    trips: 0,
    stopTimes: 0,
    transfers: 0,
    fareAttributes: 0,
    fareRules: 0,
    feedInfo: 0,
  };
}
