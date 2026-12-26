import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { USAGE } from '../src/args.ts';
import { finding, FINDING_IDS } from '../src/findings.ts';
import { path } from './helpers.ts';

test('docs/findings.md describes every finding with its severity, and no others', () => {
  const documented = readFileSync(path('../docs/findings.md'), 'utf8').matchAll(/^### `(.+)` \((.+)\)$/gm);
  const expected = FINDING_IDS.map((id) => `${id} ${finding(id, '').severity}`);
  assert.deepEqual([...documented].map(([, id, severity]) => `${id} ${severity}`).sort(), expected.sort());
});

test('README.md lists the same options as --help', () => {
  const options = (text: string) => [...new Set(text.match(/--[a-z-]+(?: <\w+>)?(?=`| {2})/g))].sort();
  const table = readFileSync(path('../README.md'), 'utf8').split('## Options')[1]?.split('## ')[0] ?? '';
  const help = USAGE.split('Options\n')[1]?.split('Exit codes')[0] ?? '';
  const generic = ['--help', '--version'];
  assert.deepEqual(
    options(table),
    options(help).filter((option) => !generic.includes(option)),
  );
});
