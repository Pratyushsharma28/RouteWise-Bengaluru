import type { Readable } from 'node:stream';

export interface ParsedCsvRow {
  rowNumber: number; // 1-indexed data row (header is row 1, first data row is row 2)
  record: Record<string, string>;
}

/**
 * Streaming RFC-4180 CSV parser designed for large GTFS files (e.g., BMTC stop_times.txt).
 * Handles UTF-8 BOM, CRLF/LF newlines, quoted commas, quoted newlines, and escaped quotes ("").
 * Never loads the entire file into memory.
 */
export async function* streamCsvRecords(
  stream: Readable,
  options: { maxFieldLength?: number; maxColumns?: number } = {},
): AsyncGenerator<ParsedCsvRow> {
  const maxFieldLength = options.maxFieldLength ?? 65_536;
  const maxColumns = options.maxColumns ?? 128;

  stream.setEncoding('utf8');

  let headers: string[] | null = null;
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;
  let pendingQuoteClose = false;
  let isFirstChar = true;
  let lineNumber = 1;
  let rowStartLine = 1;

  const pushField = () => {
    if (currentRow.length >= maxColumns) {
      throw new Error(`CSV row at line ${rowStartLine} exceeds maximum column count (${maxColumns}).`);
    }
    currentRow.push(currentField);
    currentField = '';
  };

  const finishRow = (): ParsedCsvRow | null => {
    pushField();
    const completed = currentRow;
    const startLine = rowStartLine;
    currentRow = [];

    // Ignore completely blank lines (common trailing newline at EOF)
    if (completed.length === 1 && completed[0].trim() === '') {
      return null;
    }

    if (!headers) {
      headers = completed.map((h) => h.trim().toLowerCase());
      return null;
    }

    const record: Record<string, string> = {};
    for (let i = 0; i < headers.length; i += 1) {
      const key = headers[i];
      if (!key) continue;
      record[key] = (completed[i] ?? '').trim();
    }

    return { rowNumber: startLine, record };
  };

  for await (const chunk of stream as AsyncIterable<string>) {
    for (let i = 0; i < chunk.length; i += 1) {
      const ch = chunk[i];

      if (isFirstChar) {
        isFirstChar = false;
        if (ch === '\uFEFF') {
          continue;
        }
      }

      if (pendingQuoteClose) {
        if (ch === '"') {
          // Escaped double quote inside quoted field ("")
          if (currentField.length >= maxFieldLength) {
            throw new Error(`CSV field at line ${rowStartLine} exceeds maximum length.`);
          }
          currentField += '"';
          pendingQuoteClose = false;
          continue;
        }
        // Closing quote finalized
        inQuotes = false;
        pendingQuoteClose = false;
      }

      if (inQuotes) {
        if (ch === '"') {
          pendingQuoteClose = true;
        } else {
          if (ch === '\n') {
            lineNumber += 1;
          }
          if (currentField.length >= maxFieldLength) {
            throw new Error(`CSV field at line ${rowStartLine} exceeds maximum length.`);
          }
          currentField += ch;
        }
        continue;
      }

      if (ch === '"') {
        if (currentField.length === 0) {
          inQuotes = true;
        } else {
          throw new Error(
            `Malformed CSV quote inside unquoted field at line ${lineNumber}.`,
          );
        }
        continue;
      }

      if (ch === ',') {
        pushField();
        continue;
      }

      if (ch === '\r') {
        // Ignore CR; LF will finish the row (or EOF flush handles bare CR)
        continue;
      }

      if (ch === '\n') {
        const parsed = finishRow();
        lineNumber += 1;
        rowStartLine = lineNumber;
        if (parsed) yield parsed;
        continue;
      }

      if (currentField.length >= maxFieldLength) {
        throw new Error(`CSV field at line ${rowStartLine} exceeds maximum length.`);
      }
      currentField += ch;
    }
  }

  if (pendingQuoteClose) {
    inQuotes = false;
    pendingQuoteClose = false;
  }

  if (inQuotes) {
    throw new Error(`Malformed CSV: unclosed quoted field starting at line ${rowStartLine}.`);
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    const parsed = finishRow();
    if (parsed) yield parsed;
  }
}

/**
 * Convenience helper for tests/small files to parse a Readable stream into an array.
 */
export async function parseCsvStreamToArray(stream: Readable): Promise<ParsedCsvRow[]> {
  const rows: ParsedCsvRow[] = [];
  for await (const row of streamCsvRecords(stream)) {
    rows.push(row);
  }
  return rows;
}
