/**
 * Every file-search integration suite that uses the isolated-schema fixture
 * (fileSearch/integration/schemaFixture.ts) has a schema of its own, but all of them share ONE database,
 * and jest runs them in parallel. A database-wide ANALYZE or VACUUM … ANALYZE (a statement that names no
 * table) analyses every other suite's tables too, whatever its moment: it once analysed lexicalBound's
 * table between its insert and its "never analysed" assertion. Such a suite analyses its own schema with
 * the fixture's analyze(), or names its own tables. This test reads the suites; it needs no database.
 */
import * as fs from 'fs';
import * as path from 'path';
import { describe, it, expect } from '@jest/globals';

const DIR = path.resolve(__dirname, 'fileSearch', 'integration');

/** Whether one SQL statement is an ANALYZE or VACUUM … ANALYZE that names no table (so: the whole database). */
function isDatabaseWideAnalyze(statement: string): boolean {
  const text = statement.trim().replace(/\s+/g, ' ');
  const analyze = /^ANALY[SZ]E(?: \([^)]*\))?(?: VERBOSE)?(?<rest>.*)$/i.exec(text);
  if (analyze) return analyze.groups!.rest.trim() === '';
  const vacuum = /^VACUUM(?: \((?<options>[^)]*)\))?(?<words>(?: (?:FULL|FREEZE|VERBOSE|ANALY[SZ]E))*)(?<rest>.*)$/i.exec(text);
  if (!vacuum) return false;
  const analyses = /\bANALY[SZ]E\b/i.test(vacuum.groups!.options ?? '') || /\bANALY[SZ]E\b/i.test(vacuum.groups!.words);
  return analyses && vacuum.groups!.rest.trim() === '';
}

/** The SQL statements in a source file's string literals ('…', "…", `…`), split at semicolons. */
function statements(source: string): string[] {
  const literals = [...source.matchAll(/'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`([^`]*)`/g)].map((m) => m[1] ?? m[2] ?? m[3]);
  return literals.flatMap((literal) => literal.split(';'));
}

function fixtureSuites(): string[] {
  return fs.readdirSync(DIR)
    .filter((name) => name.endsWith('.test.ts'))
    .filter((name) => /from '\.\/schemaFixture'/.test(fs.readFileSync(path.join(DIR, name), 'utf8')));
}

describe('file-search suites analyse only their own schema', () => {
  it('tells a database-wide ANALYZE from a scoped one', () => {
    for (const wide of ['ANALYZE', ' analyze ', 'ANALYZE VERBOSE', 'ANALYZE (VERBOSE)', 'VACUUM ANALYZE', 'VACUUM FULL ANALYZE', 'VACUUM (ANALYZE)', 'VACUUM (VERBOSE, ANALYZE)']) {
      expect([wide, isDatabaseWideAnalyze(wide)]).toEqual([wide, true]);
    }
    for (const scoped of ['ANALYZE vector_store_chunks', 'VACUUM ANALYZE vector_store_chunks', 'VACUUM vector_store_chunks', 'VACUUM',
      'ANALYZE "fs_test_1"."fs_files", "fs_test_1"."fs_jobs"', 'ANALYZE ${tables}', 'EXPLAIN (ANALYZE, FORMAT JSON) ${sql}', 'SELECT 1']) {
      expect([scoped, isDatabaseWideAnalyze(scoped)]).toEqual([scoped, false]);
    }
  });

  it('finds the suites that use the isolated-schema fixture', () => {
    expect(fixtureSuites()).toEqual(expect.arrayContaining(['lexicalBound.test.ts', 'annRecall.test.ts', 'recallShape.test.ts']));
  });

  it('no such suite runs a database-wide ANALYZE or VACUUM … ANALYZE', () => {
    const found = fixtureSuites().flatMap((name) =>
      statements(fs.readFileSync(path.join(DIR, name), 'utf8')).filter(isDatabaseWideAnalyze).map((s) => `${name}: ${s.trim()}`));
    expect(found).toEqual([]);
  });
});
