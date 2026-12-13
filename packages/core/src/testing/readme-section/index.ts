const NEXT_SECTION = /^## /;

/** The lines under a README's `## heading`, up to the next `## ` heading; empty when the heading is absent. */
export function readmeSectionLines(readme: string, heading: string): string[] {
  const lines = readme.split('\n');
  const start = lines.indexOf(heading);
  if (start === -1) {
    return [];
  }
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => NEXT_SECTION.test(line));
  return end === -1 ? rest : rest.slice(0, end);
}
