import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const sourceRoots = ['src', 'public'];
const importReference = /(?:\bimport\s*(?:\(\s*)?|\bfrom\s*|\brequire\s*\()\s*['"][^'"]*technical-studies(?:\.js)?['"]/;

async function collectProductionJavaScript(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const absolute = join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...await collectProductionJavaScript(absolute));
    } else if (/\.(?:js|mjs|cjs)$/.test(entry.name) && !/\.test\.(?:js|mjs|cjs)$/.test(entry.name)) {
      files.push(absolute);
    }
  }
  return files;
}

test('research-only technical studies stay outside the production Entry import graph', async () => {
  const files = [
    join(projectRoot, 'server.js'),
    ...(await Promise.all(sourceRoots.map(root => collectProductionJavaScript(join(projectRoot, root))))).flat()
  ];
  const violations = [];
  for (const file of files) {
    const source = await readFile(file, 'utf8');
    if (importReference.test(source)) violations.push(relative(projectRoot, file));
  }
  assert.deepEqual(
    violations,
    [],
    'Production modules must not import technical-studies.js; research calculations must remain isolated from scanner and Entry decisions.'
  );
});
