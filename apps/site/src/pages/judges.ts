import facts from 'virtual:site-facts';
import '../styles/judges.css';
import { startJudges } from '../judges/controller.js';
import { startShell } from '../shell/start.js';

const config = await startShell();
startJudges(document, { config, facts });
