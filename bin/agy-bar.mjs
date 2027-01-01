#!/usr/bin/env node

import { runCli } from '../src/cli.mjs';

const SUBCOMMANDS = new Set(['install', 'uninstall', 'preview', 'doctor', 'help']);
const META_FLAGS = new Set(['--help', '-h', '--version', '-v', '--refresh-cache']);

runCli(process.argv.slice(2)).catch((err) => {
  // Never crash with a non-zero exit when invoked as a statusLine hook (even with display flags),
  // because agy disables custom statusLine scripts after 30 consecutive failures.
  const args = process.argv.slice(2);
  const isInteractiveSubcommand = args.some((a) => SUBCOMMANDS.has(a) || META_FLAGS.has(a));
  if (!process.stdin.isTTY && !isInteractiveSubcommand) {
    process.stdout.write('agy │ --\n');
    process.exit(0);
  }
  process.stderr.write(`agy-bar error: ${err?.message || err}\n`);
  process.exit(1);
});
