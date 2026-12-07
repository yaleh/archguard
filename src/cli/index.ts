#!/usr/bin/env node
/**
 * ArchGuard CLI Entry Point
 */

import { Command } from 'commander';
import { createAnalyzeCommand } from './commands/analyze.js';
import { createCacheCommand } from './commands/cache.js';
import { createInitCommand } from './commands/init.js';
import { createQueryCommand } from './commands/query.js';
import { createMcpCommand } from './commands/mcp.js';
import { createDiffCommand } from './commands/diff.js';
import { createCheckCommand } from './commands/check.js';
import { createSliceDeltaCommand } from './commands/slice-delta.js';
import { createDoctorCommand } from './commands/doctor.js';
import { createRequire } from 'module';

// Read package.json for version
const require = createRequire(import.meta.url);
const packageJson = require('../../package.json') as { version: string };

/**
 * Create the main CLI program
 */
export function createCLI(): Command {
  const program = new Command();

  program
    .name('archguard')
    .version(packageJson.version)
    .description('ArchGuard - Multi-Language Architecture Analyzer and Documentation Generator');

  // Add commands
  program.addCommand(createAnalyzeCommand());
  program.addCommand(createCacheCommand());
  program.addCommand(createInitCommand());
  program.addCommand(createQueryCommand());
  program.addCommand(createMcpCommand());
  program.addCommand(createDiffCommand());
  program.addCommand(createCheckCommand());
  program.addCommand(createSliceDeltaCommand());
  program.addCommand(createDoctorCommand());

  return program;
}

import * as fs from 'fs';
import * as url from 'url';

/**
 * Main CLI entry point (only run when executed directly)
 */
const isMain =
  process.argv[1] && import.meta.url === url.pathToFileURL(fs.realpathSync(process.argv[1])).href;
if (isMain) {
  const program = createCLI();
  program.parse(process.argv);
}
