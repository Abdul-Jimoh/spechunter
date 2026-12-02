// @vitest-environment node
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const STYLES = fileURLToPath(new URL('../src/styles', import.meta.url));
const TOKENS_FILE = join(STYLES, 'tokens.css');

// The Colour_Tokens named in interface requirements.md; tokens.css may add further shades only after its
// "Further shades" comment.
const NAMED_TOKENS: Record<string, string> = {
  '--bg': '#F4F2EC',
  '--card': '#FBFAF7',
  '--panel': '#E9E6DE',
  '--line': '#E2DED5',
  '--ink': '#121212',
  '--muted': '#4A4944',
  '--accent': '#E0512B',
  '--accent-text': '#9E3416',
  '--accent-text-2': '#B83E1C',
  '--alive': '#17784A',
  '--dark': '#121411',
};

const COLOUR_PROPERTY = /^(color|background|background-color|border(-[a-z]+)*|outline(-color)?|fill|stroke|box-shadow|text-decoration(-color)?|caret-color|accent-color)$/;
const ALLOWED_KEYWORDS = new Set(['transparent', 'currentcolor', 'inherit', 'none', 'initial', 'unset']);
const NAMED_COLOURS = /\b(white|black|red|green|blue|gray|grey|orange|yellow|silver)\b/i;

interface Rule {
  file: string;
  selector: string;
  declarations: Map<string, string>;
}

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

/** Innermost `selector { declarations }` blocks; at-rule wrappers such as `@media` drop out. */
function rules(file: string, css: string): Rule[] {
  const out: Rule[] = [];
  for (const m of stripComments(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const declarations = new Map<string, string>();
    for (const part of (m[2] ?? '').split(';')) {
      const i = part.indexOf(':');
      if (i < 0) continue;
      declarations.set(part.slice(0, i).trim().toLowerCase(), part.slice(i + 1).trim());
    }
    out.push({ file, selector: (m[1] ?? '').trim(), declarations });
  }
  return out;
}

function tokenDefinitions(): { name: string; value: string; derived: boolean }[] {
  const css = readFileSync(TOKENS_FILE, 'utf8');
  const split = css.indexOf('Further shades');
  expect(split).toBeGreaterThan(0);
  return [...css.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)].map((m) => ({
    name: m[1] ?? '',
    value: (m[2] ?? '').trim(),
    derived: (m.index ?? 0) > split,
  }));
}

const styleFiles = readdirSync(STYLES)
  .filter((f) => f.endsWith('.css'))
  .map((f) => ({ file: f, css: readFileSync(join(STYLES, f), 'utf8') }));
const allRules = styleFiles.flatMap(({ file, css }) => rules(file, css));

describe('Colour_Tokens', () => {
  it('defines every named Colour_Token with its value, and any other colour only as a documented shade', () => {
    const defs = tokenDefinitions();
    for (const [name, value] of Object.entries(NAMED_TOKENS)) {
      expect(defs.find((d) => d.name === name)?.value.toUpperCase(), name).toBe(value);
    }
    const colours = defs.filter((d) => !d.name.startsWith('--font-'));
    const undocumented = colours.filter((d) => !(d.name in NAMED_TOKENS) && !d.derived).map((d) => d.name);
    expect(undocumented).toEqual([]);
    for (const d of colours) expect(d.value, d.name).toMatch(/^#[0-9A-F]{6}$/);
  });

  it('writes no colour literal outside tokens.css', () => {
    const found = styleFiles
      .filter(({ file }) => file !== 'tokens.css')
      .flatMap(({ file, css }) =>
        stripComments(css)
          .split('\n')
          .flatMap((line, i) => (/#[0-9a-f]{3,8}\b|\b(rgba?|hsla?|oklch|color-mix)\(/i.test(line) ? [`${file}:${i + 1}: ${line.trim()}`] : [])),
      );
    expect(found).toEqual([]);
  });

  it('gives every colour property a defined token or a non-colour keyword', () => {
    const defined = new Set(tokenDefinitions().map((d) => d.name));
    const bad: string[] = [];
    for (const rule of allRules) {
      if (rule.file === 'tokens.css') continue;
      for (const [property, value] of rule.declarations) {
        if (!COLOUR_PROPERTY.test(property)) continue;
        for (const m of value.matchAll(/var\((--[a-z0-9-]+)\)/g)) {
          if (!defined.has(m[1] ?? '')) bad.push(`${rule.file} ${rule.selector}: ${property}: ${value}`);
        }
        const rest = value.replace(/var\(--[a-z0-9-]+\)/g, '');
        if (NAMED_COLOURS.test(rest)) bad.push(`${rule.file} ${rule.selector}: ${property}: ${value}`);
        if (/^[a-z]+$/i.test(rest.trim()) && property === 'color' && !ALLOWED_KEYWORDS.has(rest.trim().toLowerCase())) {
          bad.push(`${rule.file} ${rule.selector}: ${property}: ${value}`);
        }
      }
    }
    expect(bad).toEqual([]);
  });
});

describe('accent buttons', () => {
  const onAccent = allRules.filter((r) => /^var\(--accent\)$/.test(r.declarations.get('background') ?? r.declarations.get('background-color') ?? ''));

  it('finds the accent button rule', () => {
    expect(onAccent.some((r) => r.selector.includes('.btn--accent'))).toBe(true);
  });

  it('writes every label on the accent background in ink (interface 23.11)', () => {
    const bad = onAccent
      .filter((r) => /btn|button/.test(r.selector) || r.declarations.has('color'))
      .filter((r) => r.declarations.get('color') !== 'var(--ink)')
      .map((r) => `${r.file} ${r.selector}: color ${r.declarations.get('color') ?? '(unset)'}`);
    expect(bad).toEqual([]);
  });
});
