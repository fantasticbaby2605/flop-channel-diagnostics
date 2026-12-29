#!/usr/bin/env node
// flop-diag: read-only FLOP compute-channel diagnostics.
// No private keys, no signing, no transaction submission.
import { normalizeTxHash, renderMarkdown, renderTxText, renderMinerText } from '../src/lib.js';
import { diagnoseTx, diagnoseMiner } from '../src/chain.js';

const HELP = `flop-diag — read-only diagnostics for FLOP compute channels

Usage:
  flop-diag tx <0xhash> [options]       Diagnose a finalized transaction
  flop-diag miner <address> [options]   Read miner capacity / slotsEq
  flop-diag report <0xhash> [options]   GitHub-ready report for a transaction

Tx options:
  --block N            Only check block N (fastest when known)
  --from-block N       Search range start
  --to-block N         Search range end (default: finalized head)
  --era-birth N        Search the mortal-era window starting at block N
  --era-period N       Era period for --era-birth (default 64)
  --search-blocks N    Without a hint, search last N finalized blocks (default 512)
  --no-indexer         Do not use the public FlopScan API as a block hint
  --rpc wss://...      Use one RPC instead of freshest-of-three
  --json               JSON output

Miner options:
  --rate N             Session rate in G_n/s (default: on-chain stored rate)
  --rpc wss://...      Use one RPC instead of freshest-of-three
  --json               JSON output

Report options:
  --format markdown|json   (default markdown)
  plus the tx options above

Safety: read-only. This tool never loads keys, signs, or submits transactions.
A bare tx hash has no on-chain index; without --block/--era-birth the tool
uses the public FlopScan API only as a block hint, then verifies on chain.
`;

function parseArgs(argv) {
  const positional = [];
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') opts.json = true;
    else if (a === '--no-indexer') opts.noIndexer = true;
    else if (a.startsWith('--')) {
      const key = a.slice(2);
      const val = argv[++i];
      if (val === undefined) throw new Error(`missing value for --${key}`);
      opts[key] = val;
    } else positional.push(a);
  }
  return { positional, opts };
}

const intOpt = (opts, key) => {
  if (opts[key] === undefined) return undefined;
  const n = Number(opts[key]);
  if (!Number.isInteger(n) || n < 0) throw new Error(`--${key} must be a non-negative integer`);
  return n;
};

function txOpts(opts) {
  return {
    rpc: opts.rpc,
    block: intOpt(opts, 'block'),
    fromBlock: intOpt(opts, 'from-block'),
    toBlock: intOpt(opts, 'to-block'),
    eraBirth: intOpt(opts, 'era-birth'),
    eraPeriod: intOpt(opts, 'era-period'),
    searchBlocks: intOpt(opts, 'search-blocks'),
    noIndexer: opts.noIndexer,
    onProgress: (done, to) => process.stderr.write(`\rsearched to block ${done}/${to}`),
  };
}

async function main() {
  const [cmd, arg, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === '--help' || cmd === '-h' || cmd === 'help') {
    process.stdout.write(HELP);
    return;
  }
  const { opts } = parseArgs(rest);

  if (cmd === 'tx' || cmd === 'report') {
    if (!arg) throw new Error(`usage: flop-diag ${cmd} <0xhash> [options]`);
    const hash = normalizeTxHash(arg);
    const tx = await diagnoseTx(hash, txOpts(opts));
    process.stderr.write('\n');
    if (cmd === 'report') {
      const format = opts.format ?? (opts.json ? 'json' : 'markdown');
      if (format === 'json') console.log(JSON.stringify(tx, null, 2));
      else if (format === 'markdown') process.stdout.write(renderMarkdown(tx));
      else throw new Error('--format must be markdown or json');
    } else if (opts.json) {
      console.log(JSON.stringify(tx, null, 2));
    } else {
      console.log(renderTxText(tx));
    }
    if (!tx.found) process.exitCode = 2;
    return;
  }

  if (cmd === 'miner') {
    if (!arg) throw new Error('usage: flop-diag miner <address> [options]');
    const m = await diagnoseMiner(arg, { rpc: opts.rpc, rate: opts.rate });
    console.log(opts.json ? JSON.stringify(m, null, 2) : renderMinerText(m));
    return;
  }

  throw new Error(`unknown command: ${cmd}\n\n${HELP}`);
}

main().catch((e) => {
  console.error(`error: ${e.message ?? e}`);
  process.exitCode = 1;
});
