#!/usr/bin/env node

import { runCli } from '../src/cli.mjs';

runCli(process.argv.slice(2)).catch((err) => {
  // Never crash with a non-zero exit when invoked as a statusLine hook,
  // because agy disables custom statusLine scripts after 30 consecutive failures.
  if (!process.stdin.isTTY && process.argv.length <= 2) {
    process.stdout.write('agy │ --\n');
    process.exit(0);
  }
  process.stderr.write(`agy-bar error: ${err?.message || err}\n`);
  process.exit(1);
});
