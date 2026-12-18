/**
 * Build the pinned multi-title fixture index for the retrieval runner
 * (issue #358 offline half). Human use:
 *
 *   npx tsx test/fixtures/retrieval/build-multititle-index.ts /tmp/multititle.sqlite
 *   CFR_INDEX_PATH=/tmp/multititle.sqlite npx tsx test/fixtures/retrieval/run.ts multititle
 *
 * The fixture is synthetic sections, not a corpus copy: scores against
 * it are fixture scores, labelled as such on #358.
 */
import { Store } from '../../../src/core/store.js';
import { seedMultititleIndex } from './queries.multititle.js';

export function buildMultititleIndex(file: string): void {
  const store = Store.open(file);
  try {
    seedMultititleIndex(store);
  } finally {
    store.close();
  }
}

if (process.argv[1]?.endsWith('build-multititle-index.ts')) {
  const target = process.argv[2];
  if (target === undefined) {
    console.error('usage: build-multititle-index.ts <output.sqlite>');
    process.exitCode = 2;
  } else {
    buildMultititleIndex(target);
    process.stdout.write(`wrote multi-title fixture index to ${target}\n`);
  }
}
