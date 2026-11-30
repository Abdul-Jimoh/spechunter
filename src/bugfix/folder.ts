const MAX_SPEC_NAME = 64;

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * The Bugfix_Folder: `fix-<spec>-<criterion>-violation-<id>`. Spec_Name and criterion come from the spec
 * files, never from telemetry, and are still reduced to `a-z`, `0-9` and `-` so the name is one safe path
 * segment.
 */
export function bugfixFolderName(specName: string | undefined, criterion: string | undefined, violationId: number): string {
  // Trimmed again after the cut, so a cut landing on a hyphen run leaves no trailing hyphen.
  const spec = slug(specName ?? '').slice(0, MAX_SPEC_NAME).replace(/-+$/, '') || 'spec';
  const number = slug((criterion ?? '').replace(/\./g, '-')) || 'unnumbered';
  return `fix-${spec}-${number}-violation-${violationId}`;
}
