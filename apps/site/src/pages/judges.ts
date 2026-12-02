import facts from 'virtual:site-facts';
import '../styles/judges.css';
import { startJudges } from '../judges/controller.js';
import { startSmoothScroll } from '../motion/smooth.js';
import { startShell } from '../shell/start.js';
startSmoothScroll(window, 'judges');
const config = await startShell();
startJudges(document, { config, facts });
