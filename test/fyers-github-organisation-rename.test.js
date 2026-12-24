import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const ignoredDirectories = new Set(['.git', 'node_modules', 'coverage', 'dist']);
const retiredOrganisation = ['Fyers', 'Dev'].join('');
const retiredGithubPrefix = ['github.com', retiredOrganisation, ''].join('/');

function collectTextFiles(directory, files = []) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!ignoredDirectories.has(entry.name)) collectTextFiles(join(directory, entry.name), files);
      continue;
    }
    if (!entry.isFile()) continue;
    const path = join(directory, entry.name);
    const bytes = readFileSync(path);
    if (bytes.includes(0)) continue;
    files.push({ path, content: bytes.toString('utf8') });
  }
  return files;
}

test('repository contains no references to the retired FYERS GitHub organisation', () => {
  const matches = collectTextFiles(repositoryRoot)
    .filter(({ content }) => content.includes(retiredOrganisation) || content.includes(retiredGithubPrefix))
    .map(({ path }) => relative(repositoryRoot, path));

  assert.deepEqual(matches, [], `Update retired FYERS GitHub organisation references in: ${matches.join(', ')}`);
});
