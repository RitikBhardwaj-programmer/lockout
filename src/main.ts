// Stage 1 gate page (G1): shows that rows in opfs://lockout survive a reload.
// Stage 4 replaces it with the real UI.
import { createEngine } from './engine/browser';

const engine = createEngine();
const app = document.querySelector<HTMLElement>('#app')!;

const heading = document.createElement('h1');
heading.textContent = 'Lockout: storage gate';
const status = document.createElement('p');
status.id = 'status';
status.textContent = 'Opening the engine…';
const button = document.createElement('button');
button.type = 'button';
button.textContent = 'Write a test row';
app.append(heading, status, button);

async function showCount(): Promise<void> {
  const { rows } = await engine.execute('MATCH (n:GateProbe) RETURN count(n) AS total');
  status.textContent = `Rows stored in opfs://lockout: ${String(rows[0]?.total)}`;
}

function report(error: unknown): void {
  status.textContent = `Engine error: ${error instanceof Error ? error.message : String(error)}`;
}

button.addEventListener('click', () => {
  engine
    .execute('CREATE (:GateProbe {at: $at})', { at: new Date().toISOString() })
    .then(showCount)
    .catch(report);
});

showCount().catch(report);

// For gate checks from the browser console. Not part of the production build.
if (import.meta.env.DEV) Object.assign(window, { engine });
