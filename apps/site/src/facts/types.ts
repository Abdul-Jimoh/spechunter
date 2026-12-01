/** One spec folder under `.kiro/specs/`. */
export interface KiroSpecFact {
  name: string;
  /** The `specType` of the folder's `.config.kiro`; null when the file is missing or has none. */
  specType: string | null;
  files: { requirements: boolean; bugfix: boolean; design: boolean; tasks: boolean };
}

/** One hook of a `.kiro/hooks/*.json` file. */
export interface KiroHookFact {
  file: string;
  name: string;
  trigger: string;
  actionType: string;
}

/** One `.kiro/steering/*.md` file. */
export interface KiroSteeringFact {
  file: string;
  /** The `inclusion` of the file's front matter; null when the file has no front matter or no `inclusion`. */
  inclusion: string | null;
}

export interface KiroInventory {
  specs: KiroSpecFact[];
  hooks: KiroHookFact[];
  steering: KiroSteeringFact[];
}

/** The figures and lists the Site_Build computes from the repository (interface 16.1). */
export interface SiteFacts {
  kiro: KiroInventory;
  mcpTools: { name: string; description: string }[];
  checkShapes: string[];
  propertySuiteCount: number;
  /**
   * The start of a Bugfix_Spec written by the Bugfix_Writer for a test fixture (interface 15.7): the golden
   * `bugfix.md` that `test/bugfix/writer.test.ts` pins byte for byte to `renderBugfixSpec` output, up to its
   * Evidence section. `source` is the fixture's repository path.
   */
  bugfixExample: { source: string; excerpt: string };
  /** ISO 8601 time the facts were collected. */
  builtAt: string;
}
