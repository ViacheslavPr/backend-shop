import { readmeSectionLines } from '../../readme-section/index.ts';
import type { EnvSchemaShape, ReadmeConfigRow, ReadmeSchemaComparison } from '../../types.ts';

const SECTION_HEADING = '## Configuration';
/** `| \`NAME\` | required | default | ...`: the name and the default cell of a row of the Configuration table. */
const CONFIG_ROW = /^\|\s*`([A-Z][A-Z0-9_]*)`\s*\|[^|]*\|([^|]*)\|/;
const CODE_SPAN = /^`(.*)`$/;

/** The variable names a service's env schema declares, sorted. */
export function envNamesOf(schema: EnvSchemaShape): string[] {
  return Object.keys(schema.shape).toSorted();
}

function unquote(cell: string): string {
  const trimmed = cell.trim();
  return CODE_SPAN.exec(trimmed)?.[1] ?? trimmed;
}

/** Rows of the table under `## Configuration` whose first cell is a variable name as code; other text is ignored. */
function readmeConfigRows(readme: string): ReadmeConfigRow[] {
  return readmeSectionLines(readme, SECTION_HEADING)
    .map((line) => CONFIG_ROW.exec(line))
    .filter((match) => match !== null)
    .map((match) => ({ name: match[1] ?? '', defaultValue: unquote(match[2] ?? '') }));
}

/** Both directions: schema keys without a README row, and README rows without a schema key. */
export function compareReadmeWithSchema(readme: string, schema: EnvSchemaShape): ReadmeSchemaComparison {
  const documented = new Set(readmeConfigRows(readme).map(({ name }) => name));
  const declared = new Set(envNamesOf(schema));
  return {
    undocumented: [...declared].filter((name) => !documented.has(name)),
    stale: [...documented].filter((name) => !declared.has(name)).toSorted(),
  };
}

/** Variable name → the README's default cell, without backticks (`-` when there is none). */
export function readmeDefaults(readme: string): Record<string, string> {
  return Object.fromEntries(readmeConfigRows(readme).map(({ name, defaultValue }) => [name, defaultValue]));
}
