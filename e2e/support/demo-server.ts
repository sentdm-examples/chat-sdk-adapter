import { spawn } from 'node:child_process';

const ROOT = new URL('../..', import.meta.url).pathname;

// Starts the offline demo on its own port, for the scripts that make the screenshots and the GIF. The demo runs in its own process group, so
// stopping it also stops everything it started.
export async function startDemo(port: number, stepMs = 700): Promise<() => void> {
  const child = spawn('npx', ['tsx', 'scripts/demo.ts'], { cwd: ROOT, detached: true, env: { ...process.env, PORT: String(port), DEMO_STEP_MS: String(stepMs) }, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('The demo did not start in 60 seconds.')), 60_000);
    child.stdout.on('data', (chunk: Buffer) => {
      if (chunk.toString().includes('Demo on http')) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.on('exit', (code) => reject(new Error(`The demo stopped with code ${code}.`)));
  });
  return () => process.kill(-(child.pid ?? 0), 'SIGTERM');
}
