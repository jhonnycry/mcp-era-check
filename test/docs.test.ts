import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { INPUT_NAMES } from '../src/action/inputs.ts';
import { USAGE } from '../src/args.ts';
import { finding, FINDING_IDS } from '../src/findings.ts';
import { VERSION } from '../src/version.ts';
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

test('README.md, action.yml and the code agree on the inputs and outputs of the action', () => {
  const metadata = readFileSync(path('../action.yml'), 'utf8');
  const readme =
    readFileSync(path('../README.md'), 'utf8').split('## GitHub Action')[1]?.split('\n## ')[0] ?? '';
  const keys = (section: string) => {
    const block = new RegExp(`^${section}:\\n((?: .*\\n|\\n)+)`, 'm').exec(metadata)?.[1] ?? '';
    return [...block.matchAll(/^ {2}([a-z-]+):/gm)].map(([, name]) => name);
  };
  const rows = (heading: string) => {
    const table = new RegExp(`^\\| ${heading} .*\\n((?:\\|.*\\n)+)`, 'm').exec(readme)?.[1] ?? '';
    return [...table.matchAll(/^\| `([a-z-]+)`/gm)].map(([, name]) => name);
  };
  assert.deepEqual(keys('inputs').sort(), [...INPUT_NAMES].sort());
  assert.deepEqual(rows('Input'), keys('inputs'));
  assert.deepEqual(rows('Output'), keys('outputs'));
});

test('README.md uses the current version of the action', () => {
  const used = readFileSync(path('../README.md'), 'utf8').matchAll(/mcp-era-check@v(\S+)/g);
  assert.deepEqual(
    [...used].map(([, version]) => version),
    [VERSION],
  );
});
