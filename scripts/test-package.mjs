// Packs the project, installs the tarball into an empty directory and uses it the way a user would.
// This catches what tests on the source cannot: files missing from the package and a broken bin.
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const directory = mkdtempSync(join(tmpdir(), 'mcp-era-check-package-'));

function run(command, expectedCode = 0) {
  let output;
  let code = 0;
  try {
    output = execSync(command, { cwd: directory, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    output = `${error.stdout}${error.stderr}`;
    code = error.status;
  }
  assert.equal(code, expectedCode, `"${command}" exited with ${code}:\n${output}`);
  return output;
}

try {
  execSync(`npm pack --pack-destination "${directory}"`, { stdio: ['ignore', 'ignore', 'inherit'] });
  copyFileSync('test/fixtures/fake-server.mjs', join(directory, 'server.mjs'));
  writeFileSync(join(directory, 'package.json'), '{ "private": true, "type": "module" }');
  run(`npm install --no-audit --no-fund --prefer-offline ./mcp-era-check-${version}.tgz`);

  assert.equal(run('npx mcp-era-check --version').trim(), version);
  assert.match(run('npx mcp-era-check -- node server.mjs'), /PASS/);
  assert.match(run('npx mcp-era-check -- npx mcp-era-check shim -- node server.mjs'), /PASS/);
  run('npx mcp-era-check -- no-such-command', 2);

  writeFileSync(
    join(directory, 'api.mjs'),
    `import { checkServer } from 'mcp-era-check';
     const report = await checkServer({ command: process.execPath, args: ['server.mjs'] });
     console.log(report.era, report.ok);`,
  );
  assert.equal(run('node api.mjs').trim(), 'legacy true');

  // The types have to work in a project that has no @types/node.
  writeFileSync(
    join(directory, 'types.ts'),
    `import { checkServer, loadConfig, type Finding, type Report } from 'mcp-era-check';
     const report: Report = await checkServer({ command: 'node' }, { require: 'dual-era' });
     export const ids: Finding['id'][] = report.findings.map((finding) => finding.id);
     export const names: string[] = loadConfig('.mcp.json').map((server) => server.name);
     // @ts-expect-error there is no such era
     await checkServer({ command: 'node' }, { require: 'both' });`,
  );
  const tsc = join(process.cwd(), 'node_modules', 'typescript', 'bin', 'tsc');
  run(`node "${tsc}" --noEmit --strict --module nodenext --target es2023 types.ts`);

  console.log(`mcp-era-check ${version}: the package works.`);
} finally {
  rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
}
