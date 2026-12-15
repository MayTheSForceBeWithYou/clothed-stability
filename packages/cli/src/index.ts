#!/usr/bin/env node
import { Command } from 'commander';
import { registerMigrateCommand } from './commands/migrate.js';
import { registerValidateCommand } from './commands/validate.js';
import { registerDryRunCommand } from './commands/dry-run.js';
import { registerBulkUpdateCommand } from './commands/bulk-update.js';
import { registerPluginsCommand } from './commands/plugins.js';
import { registerJournalCommand } from './commands/journal.js';

const program = new Command();

program.name('ado-migrate').description('Azure DevOps migration tool').version('0.0.1');

registerMigrateCommand(program);
registerValidateCommand(program);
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
  process.exitCode = 1;
});
