import '../styles/autopsy.css';
import { startAutopsy } from '../autopsy/controller.js';
import { startShell } from '../shell/start.js';

const config = await startShell();
startAutopsy(document, { publicDemo: config.publicDemo });
