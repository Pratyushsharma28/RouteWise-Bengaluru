import dotenv from 'dotenv';
import { z } from 'zod';
import {
  activateStagedGtfsImport,
  cleanupIncompleteGtfsImport,
  importGtfsArchive,
  listIncompleteGtfsImports,
} from '../integrations/gtfs/gtfs.importer.js';
import { SupabaseGtfsStorageAdapter } from '../integrations/gtfs/gtfs.storage.js';
import { GTFS_PROVIDER_METADATA } from '../integrations/gtfs/gtfs.types.js';
import { validateGtfsArchive } from '../integrations/gtfs/gtfs.validator.js';

dotenv.config();

const validateArgsSchema = z.object({
  provider: z.enum(['bmtc', 'metro']),
  file: z
    .string()
    .trim()
    .min(1, '--file path is required')
    .refine((val) => !/^(https?|ftp|file):\/\//i.test(val), {
      message: 'Remote URLs are forbidden. Supply a local ZIP archive path.',
    }),
});

const importArgsSchema = validateArgsSchema.extend({
  batchSize: z.coerce.number().int().min(1).max(2000).optional().default(500),
  dryRun: z.boolean().optional().default(false),
});

const activateArgsSchema = z.object({
  importId: z.string().uuid('--import-id must be a valid UUID'),
});

const cleanupArgsSchema = z.object({
  importId: z.string().uuid('--import-id must be a valid UUID'),
  reason: z
    .string()
    .trim()
    .max(500)
    .optional()
    .default('Manual cleanup of incomplete staging import'),
});

function parseFlags(argv: string[]): Record<string, string | boolean> {
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags[key] = next;
      i += 1;
    } else {
      flags[key] = true;
    }
  }
  return flags;
}

function printUsage(): void {
  console.log(`
RouteWise Bengaluru — GTFS CLI (Backend Only)

Usage:
  npm run gtfs:validate   -- --provider <bmtc|metro> --file "/path/to/archive.zip"
  npm run gtfs:import     -- --provider <bmtc|metro> --file "/path/to/archive.zip" [--batch-size 500] [--dry-run]
  npm run gtfs:activate   -- --import-id <uuid>
  npm run gtfs:incomplete
  npm run gtfs:cleanup    -- --import-id <uuid> [--reason "..."]

Safety notes:
  - Accepts local ZIP archives only (no URL downloads).
  - Never logs database credentials or secret keys.
  - Uses disk-backed bounded-memory SQLite duplicate detection (Node >= 22.5).
  - Automatically caps PostgREST batch payloads at ~512 KB even at higher --batch-size values.
  - Import stages and verifies row counts without replacing any active dataset.
  - Run activate explicitly after reviewing staged validation counts.
  - Cleanup strictly refuses active and superseded datasets.
`);
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === '--help' || command === '-h') {
    printUsage();
    process.exit(command ? 0 : 1);
  }

  const flags = parseFlags(rest);
  const onProgress = (event: { stage: string; message: string }) => {
    console.log(`[${event.stage}] ${event.message}`);
  };

  if (command === 'validate') {
    const parsed = validateArgsSchema.safeParse({
      provider: flags.provider,
      file: flags.file,
    });
    if (!parsed.success) {
      console.error('Invalid CLI arguments:', parsed.error.flatten().fieldErrors);
      printUsage();
      process.exit(1);
    }

    const report = await validateGtfsArchive({
      provider: parsed.data.provider,
      filePath: parsed.data.file,
      onProgress,
    });
    const meta = GTFS_PROVIDER_METADATA[parsed.data.provider];
    console.log(
      JSON.stringify(
        {
          dataset: meta.displayName,
          sourceUrl: meta.sourceUrl,
          license: meta.licenseName,
          communityMaintained: meta.isCommunityMaintained,
          officialLiveFeed: meta.isOfficialLiveFeed,
          ...report,
        },
        null,
        2,
      ),
    );
    process.exit(report.validationStatus === 'failed' ? 1 : 0);
  }

  if (command === 'import') {
    const parsed = importArgsSchema.safeParse({
      provider: flags.provider,
      file: flags.file,
      batchSize: flags['batch-size'],
      dryRun: flags['dry-run'] === true,
    });
    if (!parsed.success) {
      console.error('Invalid CLI arguments:', parsed.error.flatten().fieldErrors);
      printUsage();
      process.exit(1);
    }

    const storage = new SupabaseGtfsStorageAdapter();
    if (!parsed.data.dryRun && !storage.isAuthorized()) {
      console.error(
        'Unauthorized: set SUPABASE_URL and SUPABASE_SECRET_KEY (or legacy SUPABASE_SERVICE_ROLE_KEY) in the backend environment before running gtfs:import.',
      );
      process.exit(1);
    }

    const outcome = await importGtfsArchive({
      provider: parsed.data.provider,
      filePath: parsed.data.file,
      storage,
      batchSize: parsed.data.batchSize,
      dryRun: parsed.data.dryRun,
      onProgress,
    });

    console.log(JSON.stringify(outcome, null, 2));
    process.exit(outcome.outcome === 'validation_failed' ? 1 : 0);
  }

  if (command === 'activate') {
    const parsed = activateArgsSchema.safeParse({
      importId: flags['import-id'],
    });
    if (!parsed.success) {
      console.error('Invalid CLI arguments:', parsed.error.flatten().fieldErrors);
      printUsage();
      process.exit(1);
    }

    const storage = new SupabaseGtfsStorageAdapter();
    if (!storage.isAuthorized()) {
      console.error(
        'Unauthorized: set SUPABASE_URL and SUPABASE_SECRET_KEY (or legacy SUPABASE_SERVICE_ROLE_KEY) in the backend environment before running gtfs:activate.',
      );
      process.exit(1);
    }

    const result = await activateStagedGtfsImport({
      importId: parsed.data.importId,
      storage,
      onProgress,
    });
    console.log(JSON.stringify(result, null, 2));
    process.exit(0);
  }

  if (command === 'list-incomplete') {
    const storage = new SupabaseGtfsStorageAdapter();
    if (!storage.isAuthorized()) {
      console.error(
        'Unauthorized: set SUPABASE_URL and SUPABASE_SECRET_KEY (or legacy SUPABASE_SERVICE_ROLE_KEY) in the backend environment before running gtfs:incomplete.',
      );
      process.exit(1);
    }

    const items = await listIncompleteGtfsImports({ storage });
    console.log(
      JSON.stringify(
        {
          count: items.length,
          imports: items.map((r) => ({
            id: r.id,
            provider: r.provider,
            status: r.status,
            validationStatus: r.validationStatus,
            archiveFilename: r.archiveFilename,
            importedAt: r.importedAt,
            errorSummary: r.errorSummary,
          })),
        },
        null,
        2,
      ),
    );
    process.exit(0);
  }

  if (command === 'cleanup') {
    const parsed = cleanupArgsSchema.safeParse({
      importId: flags['import-id'],
      reason: flags.reason,
    });
    if (!parsed.success) {
      console.error('Invalid CLI arguments:', parsed.error.flatten().fieldErrors);
      printUsage();
      process.exit(1);
    }

    const storage = new SupabaseGtfsStorageAdapter();
    if (!storage.isAuthorized()) {
      console.error(
        'Unauthorized: set SUPABASE_URL and SUPABASE_SECRET_KEY (or legacy SUPABASE_SERVICE_ROLE_KEY) in the backend environment before running gtfs:cleanup.',
      );
      process.exit(1);
    }

    const result = await cleanupIncompleteGtfsImport({
      importId: parsed.data.importId,
      reason: parsed.data.reason,
      storage,
      onProgress,
    });
    console.log(JSON.stringify(result, null, 2));
    process.exit(0);
  }

  console.error(`Unknown GTFS CLI command: ${command}`);
  printUsage();
  process.exit(1);
}

main().catch((err) => {
  const safeMessage = err instanceof Error ? err.message : 'Unexpected CLI error.';
  console.error('[RouteWise GTFS CLI Error]', safeMessage);
  process.exit(1);
});
