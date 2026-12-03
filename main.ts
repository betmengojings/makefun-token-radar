// Token Launch Radar entry point.
//
// Reads the sealed snapshot, builds the ranked board with the Launchlight
// model in lib/model.ts, and writes everything the gate and the judge read:
//
//   <output>/board.json     the ranked board, the file the gate scores
//   <output>/data.js        the same board as a script the dashboard loads
//   <output>/dashboard/     a copy of this repository's dashboard/
//   <output>/screenshots/   a copy of this repository's screenshots/
//   <output>/dossier.json   buildDossier's summary of the two copies
//
// Paths: --input names the snapshot file, or a directory holding
// snapshot.json; --output names the output directory. MAKEFUN_INPUT_DIR and
// MAKEFUN_OUTPUT_DIR set the same things for the harness's local runs, and
// the defaults are the grader's own /input and /output. The program writes
// the same bytes on every run of the same snapshot: nothing here reads a
// clock, a random source or the network.

import { cpSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-board.ts';
import {
  buildBoard,
  dashboardPayload,
  MODEL_ID,
  parseSnapshot,
  validateBoard,
} from './lib/model.ts';

const REPO_ROOT = dirname(fileURLToPath(import.meta.url));
const DOSSIER_TEXT_MAX_BYTES = 65_536;

interface RunPaths {
  inputFile: string;
  outputDir: string;
}

// A flag's value is the argument after it; a trailing flag with nothing
// after it is a usage error, not a silent default.
function flagValue(argv: string[], flag: string): string | null {
  const at = argv.indexOf(flag);
  if (at === -1) return null;
  const value = argv[at + 1];
  if (value === undefined || value.startsWith('--')) {
    throw new Error(`flag ${flag} needs a value`);
  }
  return value;
}

function resolvePaths(argv: string[]): RunPaths {
  const inputArg = flagValue(argv, '--input') ?? process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outputArg = flagValue(argv, '--output') ?? process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const inputPath = resolve(inputArg);
  const inputFile =
    existsSync(inputPath) && statSync(inputPath).isDirectory()
      ? join(inputPath, 'snapshot.json')
      : inputPath;
  return { inputFile, outputDir: resolve(outputArg) };
}

function readSnapshotFile(inputFile: string) {
  if (!existsSync(inputFile)) {
    throw new Error(`snapshot not found at ${inputFile}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(inputFile, 'utf8'));
  } catch (error) {
    throw new Error(`snapshot at ${inputFile} is not valid JSON: ${(error as Error).message}`);
  }
  return parseSnapshot(parsed);
}

// The board file: rows first, then the provenance a reader needs to know
// which frozen record the ranking claims to describe.
function boardFileBytes(board: ReturnType<typeof buildBoard>, snapshot: ReturnType<typeof parseSnapshot>): string {
  const body = {
    model: MODEL_ID,
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    rows: board.rows.map((row) => ({
      slug: row.slug,
      name: row.name,
      rank: row.rank,
      implied_value_usd: row.implied_value_usd,
      farm_steps: row.farm_steps,
    })),
  };
  return `${JSON.stringify(body, null, 2)}\n`;
}

// The dashboard reads its data from a script, so the page renders from disk
// with no fetch and no network. The payload is JSON with one guard: a
// literal closing script tag inside a string would end the script early,
// so angle brackets in the JSON text are escaped, which JSON.parse and the
// script parser both read back as the same characters.
function dataScriptBytes(board: ReturnType<typeof buildBoard>, snapshot: ReturnType<typeof parseSnapshot>): string {
  const payload = dashboardPayload(board, snapshot);
  const json = JSON.stringify(payload).split('<').join('\\u003c');
  return `'use strict';\nwindow.RADAR_DATA = ${json};\n`;
}

function copyTree(from: string, to: string, label: string): void {
  if (!existsSync(from)) {
    throw new Error(`${label} not found at ${from}`);
  }
  cpSync(from, to, { recursive: true });
}

function main(): void {
  const { inputFile, outputDir } = resolvePaths(process.argv.slice(2));
  const snapshot = readSnapshotFile(inputFile);
  const board = buildBoard(snapshot);
  const problems = validateBoard(board, snapshot);
  if (problems.length > 0) {
    throw new Error(`board refused before writing:\n - ${problems.join('\n - ')}`);
  }

  mkdirSync(outputDir, { recursive: true });
  writeFileSync(join(outputDir, 'board.json'), boardFileBytes(board, snapshot));
  writeFileSync(join(outputDir, 'data.js'), dataScriptBytes(board, snapshot));
  copyTree(join(REPO_ROOT, 'dashboard'), join(outputDir, 'dashboard'), 'dashboard/');
  copyTree(join(REPO_ROOT, 'screenshots'), join(outputDir, 'screenshots'), 'screenshots/');

  // The dossier goes last: it summarises the dashboard and screenshots as
  // they now stand in the output, and the gate compares it byte for byte
  // with a fresh buildDossier over the same tree.
  const dossier = buildDossier(outputDir, { text_max_bytes: DOSSIER_TEXT_MAX_BYTES });
  writeFileSync(join(outputDir, 'dossier.json'), dossier);

  console.log(`snapshot ${snapshot.as_of}: ${snapshot.protocols.length} protocols, ${snapshot.watchlist.length} watchlisted`);
  console.log(`board: ${board.rows.length} rows, watchlist ${board.watchlist_covered}/${snapshot.watchlist.length} covered`);
  console.log(`top row: ${board.rows[0].name} at $${board.rows[0].implied_value_usd.toLocaleString('en-US')} implied`);
  console.log(`wrote board.json, data.js, dashboard/, screenshots/, dossier.json to ${outputDir}`);
}

main();
