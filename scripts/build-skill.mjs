// Copies the CLI and the modules it needs into the skill folder, so the skill works on
// machines without this repo (e.g. a remote devbox). Run: npm run build:skill
import { copyFileSync, mkdirSync } from 'node:fs';

// [source, destination], relative to the repo root. tests/core.test.mjs checks they stay identical.
export const SKILL_FILES = [
  ['bin/leidraad.mjs', 'agents/leidraad-schrijven/leidraad.mjs'],
  ['src/js/schema.js', 'agents/leidraad-schrijven/lib/schema.js'],
  ['src/js/actions.js', 'agents/leidraad-schrijven/lib/actions.js'],
  ['src/js/markdown.js', 'agents/leidraad-schrijven/lib/markdown.js'],
  ['autopilot/runner.mjs', 'agents/leidraad-schrijven/lib/runner.mjs'],
  ['autopilot/package.json', 'agents/leidraad-schrijven/package.json'],
  ['schema/leidraad.schema.json', 'agents/leidraad-schrijven/leidraad.schema.json'],
];

if (process.argv[1] === new URL(import.meta.url).pathname) {
  const root = new URL('..', import.meta.url).pathname;
  mkdirSync(`${root}agents/leidraad-schrijven/lib`, { recursive: true });
  for (const [from, to] of SKILL_FILES) copyFileSync(root + from, root + to);
  console.log(`${SKILL_FILES.length} bestanden gekopieerd naar agents/leidraad-schrijven/`);
}
