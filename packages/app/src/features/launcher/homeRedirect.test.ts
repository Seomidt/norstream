import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

it('native Hjem-policy omdirigerer kun Googles startaktivitet efter tilvalg paa TV', () => {
  const out = mkdtempSync(resolve(tmpdir(), 'norstream-home-test-'));
  try {
    execFileSync('java', ['com.sun.tools.javac.Main', '-d', out,
      'modules/norstream-home/android/src/main/java/dk/seomidt/norstream/home/HomeRedirectPolicy.java',
      '../../scripts/native-home/HomeRedirectPolicyTest.java']);
    expect(execFileSync('java', ['-cp', out, 'HomeRedirectPolicyTest'], { encoding: 'utf8' })).toContain('OK');
  } finally { rmSync(out, { recursive: true, force: true }); }
}, 20000);

it('lokal Hjem-reparation kraever korrekt ADB-godkendelse og bekraeftet tilladelse', () => {
  const out = mkdtempSync(resolve(tmpdir(), 'norstream-home-repair-'));
  try {
    execFileSync('java', ['com.sun.tools.javac.Main', '-d', out,
      'modules/norstream-home/android/src/main/java/dk/seomidt/norstream/home/HomePermissionRepair.java',
      '../../scripts/native-home/HomePermissionRepairTest.java']);
    expect(execFileSync('java', ['-cp', out, 'dk.seomidt.norstream.home.HomePermissionRepairTest'], { encoding: 'utf8' })).toContain('OK');
  } finally { rmSync(out, { recursive: true, force: true }); }
}, 30000);
