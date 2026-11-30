import { readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compareCriterionNumbers } from '../api/views.js';
import type { CompiledCheck } from '../checks/types.js';
import { loadChecks, type LoadSummary } from '../hunt-server.js';
import { displaySpecPath, specNameOf } from '../spec-name.js';

export interface ChecksIo {
  /** Where a relative argument is resolved: `INIT_CWD`, which npm sets to where the command was typed. */
  cwd: string;
  /** The directory holding spec-bindings.json. */
  repoRoot: string;
  /** Throws on a missing file. */
  readFile(path: string): string;
  isFile(path: string): boolean;
}

export interface CliOutcome {
  exitCode: 0 | 1 | 2;
  stdout: string[];
  stderr: string[];
}

export const BINDINGS_MAP_FILE = 'spec-bindings.json';
export const USAGE = 'usage: npm run checks -- <path to a requirements.md file>';
const EMPTY_BINDINGS = '{"version":"1.0","bindings":{}}';
const EMPTY_BINDINGS_LABEL = 'an empty binding file';

const SHAPES: ReadonlyArray<[CompiledCheck['type'], string]> = [
  ['latency', 'latency checks'],
  ['error-rate', 'error-rate checks'],
  ['sequence', 'sequence checks'],
];

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface Labelled {
  criterion?: string;
  line?: number;
  text: string;
}

function compareLabelled(a: Labelled, b: Labelled): number {
  if (a.criterion !== undefined && b.criterion !== undefined) {
    const byCriterion = compareCriterionNumbers(a.criterion, b.criterion);
    if (byCriterion !== 0) return byCriterion;
  } else if (a.criterion !== undefined) {
    return -1;
  } else if (b.criterion !== undefined) {
    return 1;
  } else if ((a.line ?? 0) !== (b.line ?? 0)) {
    return (a.line ?? 0) - (b.line ?? 0);
  }
  return a.text < b.text ? -1 : a.text > b.text ? 1 : 0;
}

function where(criterion: string | undefined, line: number | undefined): string {
  return criterion !== undefined ? criterion : `(line ${line ?? '?'})`;
}

/** The Compile_Summary (1.2). Pure. */
export function formatCompileSummary(file: string, bindingsLabel: string, loaded: LoadSummary): string[] {
  const lines = [`compiled ${file} with ${bindingsLabel}`];

  for (const [type, label] of SHAPES) {
    const checks = loaded.checks
      .filter((check) => check.type === type)
      .map((check) => ({
        criterion: check.metadata.criterionNumber,
        line: check.metadata.lineNumber,
        text: check.id,
      }))
      .sort(compareLabelled);
    const listed = checks.map((c) => where(c.criterion, c.line));
    lines.push(`${label}: ${listed.length === 0 ? 'none' : listed.join(', ')}`);
  }

  lines.push(`unobservable requirements: ${loaded.counts.unobservable}`);

  const phrases: Labelled[] = [];
  for (const { requirement, missingBindings } of loaded.compiled.unbound) {
    for (const phrase of missingBindings) {
      phrases.push({
        criterion: requirement.metadata.requirementNumber,
        line: requirement.metadata.lineNumber,
        text: phrase,
      });
    }
  }
  if (phrases.length === 0) {
    lines.push('unbound phrases: none');
  } else {
    lines.push('unbound phrases:');
    for (const p of phrases.sort(compareLabelled)) {
      const at = p.criterion !== undefined ? `criterion ${p.criterion}` : `line ${p.line ?? '?'}`;
      lines.push(`  ${JSON.stringify(p.text)} (${at})`);
    }
  }

  const parseLines = loaded.errorLines.filter((l) => l.startsWith('parse error'));
  const compileLines = loaded.errorLines.filter((l) => l.startsWith('compile error'));
  lines.push(`parse errors: ${loaded.counts.parseErrors}`, ...parseLines.map((l) => `  ${l}`));
  lines.push(`compile errors: ${loaded.counts.compileErrors}`, ...compileLines.map((l) => `  ${l}`));
  return lines;
}

function usage(reason: string): CliOutcome {
  return { exitCode: 2, stdout: [], stderr: [reason, USAGE] };
}

function loadFailure(message: string): CliOutcome {
  return { exitCode: 2, stdout: [], stderr: [message] };
}

function readBindingsMap(io: ChecksIo): Record<string, string> | string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(io.readFile(resolve(io.repoRoot, BINDINGS_MAP_FILE)));
  } catch (error) {
    return messageOf(error);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return 'expected a JSON object mapping spec names to binding file paths';
  }
  for (const [name, value] of Object.entries(parsed)) {
    if (typeof value !== 'string') return `the entry for "${name}" is not a string`;
  }
  return parsed as Record<string, string>;
}

/** Compiles one requirements file and reports what can be checked (Requirement 1). Writes nothing. */
export function runChecksCli(argv: string[], io: ChecksIo): CliOutcome {
  if (argv.length !== 1 || argv[0] === undefined || argv[0] === '') {
    return usage(argv.length === 0 ? 'no requirements file given' : 'expected exactly one requirements file');
  }
  const absolute = resolve(io.cwd, argv[0]);
  if (basename(absolute) !== 'requirements.md') return usage(`not a requirements.md file: ${argv[0]}`);
  if (!io.isFile(absolute)) return usage(`no such file: ${argv[0]}`);

  const map = readBindingsMap(io);
  if (typeof map === 'string') return loadFailure(`cannot load ${BINDINGS_MAP_FILE}: ${map}`);

  const file = displaySpecPath(absolute, io.cwd);
  const specName = specNameOf(absolute) ?? '';
  const stdout: string[] = [];
  let bindingsJson = EMPTY_BINDINGS;
  let bindingsLabel = EMPTY_BINDINGS_LABEL;
  const mapped = Object.hasOwn(map, specName) ? map[specName] : undefined;
  if (mapped === undefined) {
    stdout.push(`no binding file is mapped for spec "${specName}" in ${BINDINGS_MAP_FILE}`);
  } else {
    try {
      bindingsJson = io.readFile(resolve(io.repoRoot, mapped));
    } catch (error) {
      return loadFailure(`cannot load binding file ${mapped}: ${messageOf(error)}`);
    }
    bindingsLabel = mapped;
  }

  // Paths stay as displayed so error lines read like the summary header; reads resolve them.
  const loaded = loadChecks(
    dirname(file),
    bindingsJson,
    (path) => io.readFile(resolve(io.cwd, path)),
    () => ['requirements.md'],
  );
  if ('type' in loaded) {
    const line = loaded.lineNumber !== undefined ? ` (line ${loaded.lineNumber})` : '';
    return loadFailure(`cannot load binding file ${mapped ?? EMPTY_BINDINGS_LABEL}: ${loaded.message}${line}`);
  }

  stdout.push(...formatCompileSummary(file, bindingsLabel, loaded));
  const failed = loaded.counts.parseErrors + loaded.counts.compileErrors > 0;
  return { exitCode: failed ? 1 : 0, stdout, stderr: [] };
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function main(): void {
  const outcome = runChecksCli(process.argv.slice(2), {
    cwd: process.env.INIT_CWD || process.cwd(),
    // dist/cli/checks.js and src/cli/checks.ts both sit two levels below the repository root.
    repoRoot: fileURLToPath(new URL('../..', import.meta.url)),
    readFile: (path) => readFileSync(path, 'utf8'),
    isFile,
  });
  for (const line of outcome.stdout) process.stdout.write(`${line}\n`);
  for (const line of outcome.stderr) process.stderr.write(`${line}\n`);
  process.exitCode = outcome.exitCode;
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return false;
  }
}

if (isEntryPoint()) main();
