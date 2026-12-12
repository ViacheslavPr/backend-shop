import type { LogLine, LogSink } from '../../types.ts';

export function isLogLine(value: unknown): value is LogLine {
  return typeof value === 'object' && value !== null;
}

function parseChunks(chunks: readonly string[]): LogLine[] {
  return chunks
    .flatMap((chunk) => chunk.split('\n'))
    .filter((line) => line.trim() !== '')
    .map((line): unknown => JSON.parse(line))
    .filter(isLogLine);
}

function parseJsonOrUndefined(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/** Parses the JSON object lines of raw process output; lines that are not JSON objects are skipped. */
export function parseLogLines(output: string): LogLine[] {
  return output.split('\n').map(parseJsonOrUndefined).filter(isLogLine);
}

/** An in-memory logger destination whose output can be read back as parsed JSON lines. */
export function createLogSink(): LogSink {
  const rawLines: string[] = [];
  return {
    destination: {
      write: (chunk) => {
        rawLines.push(chunk);
      },
    },
    rawLines,
    logLines: () => parseChunks(rawLines),
  };
}

/** A log line without the fields pino fills per run (time, pid, hostname), so whole lines can be compared. */
export function stableLogLine(line: LogLine): LogLine {
  const { time, pid, hostname, ...rest } = line;
  return rest;
}
