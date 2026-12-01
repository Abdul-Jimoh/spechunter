import '../styles/lab.css';
import { startLab } from '../lab/controller.js';
import { startShell } from '../shell/start.js';

// The first poll does not wait for the config; the Lab reads Public_Demo from its own snapshot.
startLab(document);
await startShell();
