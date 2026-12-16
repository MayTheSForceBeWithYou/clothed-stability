#!/usr/bin/env node
import { Command } from 'commander';
import { registerMigrateCommand } from './commands/migrate.js';
import { registerValidateCommand } from './commands/validate.js';
import { registerDryRunCommand } from './commands/dry-run.js';
import { registerBulkUpdateCommand } from './commands/bulk-update.js';
import { registerPluginsCommand } from './commands/plugins.js';
import { registerJournalCommand } from './commands/journal.js';
import { registerPreflightCommand } from './commands/preflight.js';

const program = new Command();

program
  .name('ado-migrate')
  .description('Azure DevOps migration tool')
  .version('0.0.1')
  .addHelpText(
    'after',
    `
Typical order on a new network:
  1. ado-migrate plugins list                         what this build supports
  2. ado-migrate validate -c config.json --offline    config and credentials, no network
  3. ado-migrate preflight -c config.json             reach and authenticate to every system
  4. ado-migrate dry-run -c config.json --limit 50    smoke test the read path
  5. ado-migrate dry-run -c config.json               full preview; nothing is written
  6. ado-migrate migrate -c config.json               the real run

Run "ado-migrate <command> --help" for a command's options and examples.
Full guide: docs/RUNNING.md`,
  );

registerMigrateCommand(program);
registerValidateCommand(program);
registerPreflightCommand(program);
registerDryRunCommand(program);
registerBulkUpdateCommand(program);
registerPluginsCommand(program);
registerJournalCommand(program);

// Command actions are async, and Commander does not handle their rejections.
// Without this an invalid config file surfaces as an unhandled rejection with a
// raw stack trace; report it as a clean message and a non-zero exit instead.
void program.parseAsync(process.argv).catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`ado-migrate: ${message}\n`);
  // Actions set a specific code (2 config invalid, 3 preflight failed) before they
  // throw; only fall back to 1 when none was set, or the documented codes never reach the shell.
  if (process.exitCode === undefined || process.exitCode === 0) process.exitCode = 1;
});
