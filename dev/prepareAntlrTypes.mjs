import { cpSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ANTLR 4.13.2 ships extensionless declaration imports inside an ESM package.
// Give only the copied declarations CommonJS resolution until the installed release
// includes https://github.com/antlr/antlr4/pull/4826. See README.md for removal steps.
const source = join(import.meta.dirname, '../node_modules/antlr4/src/antlr4');
const target = join(import.meta.dirname, '../build/antlr-types');

rmSync(target, { recursive: true, force: true });
cpSync(source, target, {
  recursive: true,
  filter: path => statSync(path).isDirectory() || /\.d\.c?ts$/.test(path)
});
writeFileSync(join(target, 'package.json'), JSON.stringify({ type: 'commonjs' }));
