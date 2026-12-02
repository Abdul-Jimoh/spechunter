import '../styles/docs.css';
import { startDocsSearch } from '../docs/search.js';
import { startSmoothScroll } from '../motion/smooth.js';
import { startShell } from '../shell/start.js';
startSmoothScroll(window, 'docs');
startDocsSearch(document);
void startShell();
