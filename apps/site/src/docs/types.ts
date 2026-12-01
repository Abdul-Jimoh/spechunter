/** One heading of a Docs_Page with the text under it, up to the next heading of level two or more. */
export interface DocsIndexSection {
  id: string;
  heading: string;
  level: number;
  text: string;
}

export interface DocsIndexPage {
  slug: string;
  title: string;
  /** The text before the page's first second-level heading. */
  text: string;
  sections: DocsIndexSection[];
}

/** The Docs_Index the Site_Build writes to `/docs-index.json` (interface 17.7). */
export interface DocsIndex {
  pages: DocsIndexPage[];
}
