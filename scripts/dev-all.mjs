// Starts the engine bridge + web UI together for non-programmers.
import { spawn } from 'node:child_process';

const engine = spawn('node', ['packages/engine/server.mjs'], { stdio: 'inherit' });
const web = spawn('npm', ['run', 'dev:web'], { stdio: 'inherit' });

function stop() { engine.kill(); web.kill(); process.exit(0); }
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
