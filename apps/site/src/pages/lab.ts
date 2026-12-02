import '../styles/lab.css';
import { startLab } from '../lab/controller.js';
import { startLabJolt } from '../motion/jolt.js';
import { startShell } from '../shell/start.js';
startLabJolt(document);
// The first poll does not wait for the config; the Lab reads Public_Demo from its own snapshot.
startLab(document);
await startShell();
