/**
 * The release's MCP handshake step must be able to FAIL.
 *
 * It used to end in `| head -1` under a shell without pipefail, so its
 * status was `head`'s: a server that crashed still passed. The step's own
 * script is run here as the runner runs it (`bash -e`), with `timeout` —
 * the command that wraps `docker run` — replaced by a stand-in server.
 */
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

import { jobOf, loadWorkflow } from './workflows.js';

const EXPECTED = 'Schedule for Rating Disabilities';

function handshakeScript(): string {
  const job = jobOf(loadWorkflow('release.yml'), 'container-e2e');
  const step = job?.steps.find((s) => s.label.startsWith('MCP stdio handshake'));
  if (step?.run === undefined) throw new Error('release.yml has no MCP handshake step');
  return step.run;
}

function runStep(server: string): number | null {
  const standIn = `timeout() { cat >/dev/null; ${server}; }\n`;
  return spawnSync('bash', ['-e', '-c', standIn + handshakeScript()]).status;
}

describe.skipIf(process.platform === 'win32')('the release MCP handshake step', () => {
  it('passes when the server answers with the expected part', () => {
    expect(runStep(`echo '${EXPECTED}'`)).toBe(0);
  });

  it('fails when the server crashes', () => {
    expect(runStep('return 1')).not.toBe(0);
  });

  it('fails when the server answers and then exits with an error', () => {
    expect(runStep(`echo '${EXPECTED}'; return 124`)).not.toBe(0);
  });

  it('fails when the answer does not hold the expected part', () => {
    expect(runStep(`echo '{"error":"nothing indexed"}'`)).not.toBe(0);
  });
});
