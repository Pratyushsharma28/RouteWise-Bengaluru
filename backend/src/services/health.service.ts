import { databaseService } from '../database/database.service.js';
import { getDatabaseStatus, type DatabaseStatus } from '../database/supabase.js';
import { bmtcService } from '../integrations/bmtc/bmtc.service.js';
import { metroService } from '../integrations/metro/metro.service.js';
import { env } from '../config/env.js';

export function getHealthSnapshot() {
  return {
    service: 'routewise-bengaluru-api',
    milestone: '01' as const,
    environment: env.NODE_ENV,
    uptimeSeconds: Math.floor(process.uptime()),
    database: getDatabaseStatus(),
    integrations: {
      bmtc: {
        configured: bmtcService.isConfigured(),
        liveVehicles: false,
      },
      metro: {
        configured: metroService.isConfigured(),
        serviceAlerts: false,
      },
      mapTiles: {
        configured: env.isMapTileConfigured,
      },
    },
  };
}

export async function getDatabaseHealthSnapshot(): Promise<DatabaseStatus> {
  return databaseService.checkHealth({ timeoutMs: 4000 });
}
