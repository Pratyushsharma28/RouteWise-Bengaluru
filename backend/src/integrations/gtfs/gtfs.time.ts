export interface ParsedGtfsTime {
  raw: string;
  totalSeconds: number;
  dayOffset: number;
}

export const BENGALURU_TIMEZONE = 'Asia/Kolkata';

const GTFS_TIME_PATTERN = /^(\d{1,3}):([0-5]\d):([0-5]\d)$/;
const GTFS_DATE_PATTERN = /^(\d{4})(\d{2})(\d{2})$/;

/**
 * Parses GTFS time strings including values >= 24:00:00 (e.g., 25:15:30).
 * Preserves the exact raw time alongside total seconds and service-day offset.
 */
export function parseGtfsTime(value: string | undefined): ParsedGtfsTime | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;

  const match = GTFS_TIME_PATTERN.exec(trimmed);
  if (!match) return null;

  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);

  if (!Number.isInteger(hours) || hours < 0 || hours > 99) {
    return null;
  }

  const totalSeconds = hours * 3600 + minutes * 60 + seconds;
  const dayOffset = Math.floor(totalSeconds / 86400);

  return {
    raw: trimmed,
    totalSeconds,
    dayOffset,
  };
}

/**
 * Validates and converts a GTFS YYYYMMDD date string into ISO YYYY-MM-DD.
 * Rejects impossible calendar dates such as 20260230 or 20261301.
 */
export function parseGtfsDate(value: string | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  const match = GTFS_DATE_PATTERN.exec(trimmed);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }

  const candidate = new Date(Date.UTC(year, month - 1, day));
  if (
    candidate.getUTCFullYear() !== year ||
    candidate.getUTCMonth() !== month - 1 ||
    candidate.getUTCDate() !== day
  ) {
    return null;
  }

  return `${match[1]}-${match[2]}-${match[3]}`;
}

/**
 * Returns the current service date in Bengaluru (Asia/Kolkata) as YYYY-MM-DD.
 */
export function getBengaluruServiceDate(date: Date = new Date()): string {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: BENGALURU_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return formatter.format(date);
}

/**
 * Validates a pair of ISO YYYY-MM-DD dates ensuring end >= start.
 */
export function isValidServiceDateRange(startIso: string, endIso: string): boolean {
  return endIso >= startIso;
}
