// The Site_Facts, served by the `spechunter-site-facts` plugin of build/vite.ts from the facts step's output.
declare module 'virtual:site-facts' {
  import type { SiteFacts } from './types.js';
  const facts: SiteFacts;
  export default facts;
}
