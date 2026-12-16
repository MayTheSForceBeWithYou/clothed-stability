import { describe, expect, it } from 'vitest';
import { Command } from 'commander';
import { registerBulkUpdateCommand } from '../commands/bulk-update.js';
import { registerDryRunCommand } from '../commands/dry-run.js';
import { registerJournalCommand } from '../commands/journal.js';
import { registerMigrateCommand } from '../commands/migrate.js';
import { registerPluginsCommand } from '../commands/plugins.js';
import { registerPreflightCommand } from '../commands/preflight.js';
import { registerValidateCommand } from '../commands/validate.js';

/**
 * `--help` is the only documentation guaranteed to be on the host the tool is
 * installed on, so every command and subcommand must carry real help text.
 */

function buildProgram(): Command {
  const program = new Command();
  program.name('ado-migrate');
  registerMigrateCommand(program);
  registerValidateCommand(program);
  registerPreflightCommand(program);
  registerDryRunCommand(program);
  registerBulkUpdateCommand(program);
  registerPluginsCommand(program);
  registerJournalCommand(program);
  return program;
}

function helpOf(command: Command): string {
  let text = '';
  command.configureOutput({
    writeOut: (s) => {
      text += s;
    },
  });
  command.outputHelp();
  return text;
}

function allCommands(program: Command): Command[] {
  return program.commands.flatMap((c) => [c, ...c.commands]);
}

describe('--help coverage', () => {
  const program = buildProgram();

  it('registers every documented command', () => {
    expect(program.commands.map((c) => c.name()).sort()).toEqual([
      'bulk-update',
      'dry-run',
      'journal',
      'migrate',
      'plugins',
      'preflight',
      'validate',
    ]);
  });

  it('gives every command and subcommand a description of more than a few words', () => {
    for (const command of allCommands(program)) {
      expect(command.description().split(' ').length, command.name()).toBeGreaterThan(5);
    }
  });

  it('describes every option', () => {
    for (const command of allCommands(program)) {
      for (const option of command.options) {
        expect(option.description.length, `${command.name()} ${option.flags}`).toBeGreaterThan(10);
      }
    }
  });

  it('shows examples for every command that does work', () => {
    const names = ['migrate', 'dry-run', 'preflight', 'validate', 'bulk-update'];
    for (const command of program.commands.filter((c) => names.includes(c.name()))) {
      expect(helpOf(command), command.name()).toContain('Examples:');
    }
    for (const sub of ['list', 'inspect']) {
      const command = allCommands(program).find((c) => c.name() === sub);
      expect(helpOf(command as Command), sub).toContain('Examples:');
    }
  });

  it('documents exit codes where they carry meaning', () => {
    for (const name of ['migrate', 'dry-run', 'preflight']) {
      const command = program.commands.find((c) => c.name() === name);
      expect(helpOf(command as Command), name).toContain('Exit codes:');
    }
  });

  it('documents the dry-run flag and its guarantees on migrate', () => {
    const help = helpOf(program.commands.find((c) => c.name() === 'migrate') as Command).replace(
      /\s+/g,
      ' ',
    );
    expect(help).toContain('--dry-run');
    expect(help).toContain('blocked at the HTTP layer');
    expect(help).toContain('--limit <n>');
    expect(help).toContain('--request-timeout <seconds>');
  });
});
