import facts from 'virtual:site-facts';
import '../styles/lab.css';
import '../styles/home.css';
import { startHome } from '../home/controller.js';
import { startShell } from '../shell/start.js';

const config = await startShell();
startHome(document, { config, facts });
