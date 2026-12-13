import { DOCS_UI_PATH } from '../../../platform/http/openapi/docs-routes/index.ts';
import { toOpenApiPath } from '../../openapi/openapi-guard/index.ts';
import { readmeSectionLines } from '../../readme-section/index.ts';
import type { ReadmeRouteComparison } from '../../types.ts';

const SECTION_HEADING = '## Endpoints';
/** `| \`GET\` | \`/orders/:id?status=\` | ...`: the method and the path of a row, without the query string. */
const ENDPOINT_ROW = /^\|\s*`([A-Z]+)`\s*\|\s*`([^`?]+)(?:\?[^`]*)?`\s*\|/;
const HEAD_METHOD = 'HEAD';
const GET_METHOD = 'GET';
const DOCS_UI_FILES = `${DOCS_UI_PATH}/`;

/** The rows of the table under `## Endpoints` as `METHOD /path`, with `:id` written `{id}` as operations write it. */
export function readmeEndpoints(readme: string): string[] {
  return readmeSectionLines(readme, SECTION_HEADING)
    .map((line) => ENDPOINT_ROW.exec(line))
    .filter((match) => match !== null)
    .map((match) => `${match[1] ?? ''} ${toOpenApiPath(match[2] ?? '')}`)
    .toSorted();
}

// A README states once that each GET answers HEAD, and lists Swagger UI by its page, not by the files under it.
function listedInReadme(routeKey: string, served: ReadonlySet<string>): boolean {
  const [method = '', path = ''] = routeKey.split(' ');
  if (path.startsWith(DOCS_UI_FILES)) {
    return false;
  }
  return method !== HEAD_METHOD || !served.has(`${GET_METHOD} ${path}`);
}

/** Both directions: served routes without a README row, and README rows the app does not serve or lists twice. */
export function compareReadmeWithRoutes(readme: string, routeKeys: readonly string[]): ReadmeRouteComparison {
  const rows = readmeEndpoints(readme);
  const listed = new Set(rows);
  const all = new Set(routeKeys);
  const served = new Set(routeKeys.filter((key) => listedInReadme(key, all)));
  const repeated = rows.filter((key, index) => rows.indexOf(key) !== index);
  return {
    undocumented: [...served].filter((key) => !listed.has(key)).toSorted(),
    stale: [...new Set([...[...listed].filter((key) => !served.has(key)), ...repeated])].toSorted(),
  };
}
