// Read-only chain access via @polkadot/api. This module never loads a
// keyring, never signs, and never submits an extrinsic.
import { ApiPromise, WsProvider } from '@polkadot/api';
import { DEFAULT_RPCS, formatFlop, slotsEq, headroomWarning, conclusionFor } from './lib.js';

const FLOPSCAN_TX = 'https://testnet.flopscan.io/api/transactions/';

async function connectOne(url, timeoutMs = 15000) {
  const provider = new WsProvider(url, 1000);
  const api = await Promise.race([
    ApiPromise.create({ provider, throwOnConnect: true }),
    new Promise((_, reject) => setTimeout(() => reject(new Error(`connect timeout ${url}`)), timeoutMs)),
  ]);
  await api.isReady;
  const head = await api.rpc.chain.getFinalizedHead();
  const header = await api.rpc.chain.getHeader(head);
  return { api, url, finalized: Number(header.number.toString()), finalizedHash: head.toHex() };
}

/** Connect to all RPCs, freshest finalized head first. Caller disconnects. */
export async function connectAll(rpcOpt) {
  const urls = rpcOpt ? [rpcOpt] : DEFAULT_RPCS;
  const results = await Promise.allSettled(urls.map((u) => connectOne(u)));
  const ok = results.filter((r) => r.status === 'fulfilled').map((r) => r.value);
  if (!ok.length) {
    const why = results.map((r, i) => `${urls[i]}: ${r.reason?.message ?? r.reason}`).join('; ');
    throw new Error(`no RPC reachable (${why})`);
  }
  ok.sort((a, b) => b.finalized - a.finalized);
  return ok;
}

/** Connect to the RPC with the freshest finalized head. */
export async function connect(rpcOpt) {
  const all = await connectAll(rpcOpt);
  for (const extra of all.slice(1)) { try { await extra.api.disconnect(); } catch {} }
  return all[0];
}

/** Optional public indexer hint: hash -> block number. Verified on chain after. */
export async function indexerBlockHint(hash) {
  try {
    const res = await fetch(FLOPSCAN_TX + hash, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) return null;
    const data = await res.json();
    return Number.isInteger(data?.blockNumber) ? data.blockNumber : null;
  } catch {
    return null;
  }
}

async function blockExtrinsics(api, n) {
  const hash = await api.rpc.chain.getBlockHash(n);
  const signed = await api.rpc.chain.getBlock(hash);
  return { hash, extrinsics: signed.block.extrinsics };
}

function decodeExtrinsic(api, ex) {
  const out = { section: ex.method.section, method: ex.method.method, args: [] };
  try { out.args = ex.method.args.map((a) => a.toString()); } catch {}
  if (ex.isSigned) {
    out.signer = ex.signer.toString();
    out.nonce = ex.nonce.toString();
    try { out.tipPlanck = ex.tip.toString(); } catch {}
    try {
      const era = ex.era;
      if (era.isMortalEra) {
        out.era = { kind: 'mortal', period: era.asMortalEra.period.toString(), phase: era.asMortalEra.phase.toString() };
      } else {
        out.era = { kind: 'immortal' };
      }
    } catch {}
  }
  return out;
}

async function decodeOutcome(api, blockHash, index) {
  const events = await api.query.system.events.at(blockHash);
  let dispatch = { success: true, error: null };
  let feePlanck = null;
  let channel = null;
  const seen = [];
  for (const rec of events) {
    if (!rec.phase.isApplyExtrinsic || rec.phase.asApplyExtrinsic.toNumber() !== index) continue;
    const ev = rec.event;
    seen.push(`${ev.section}.${ev.method}`);
    if (ev.section === 'system' && ev.method === 'ExtrinsicFailed') {
      const err = ev.data[0];
      let name = err.toString();
      try {
        const meta = err.isModule ? api.registry.findMetaError(err.asModule) : null;
        if (meta) name = `${meta.section}.${meta.name}`;
      } catch {}
      dispatch = { success: false, error: name };
    }
    if (ev.section === 'transactionPayment' && ev.method === 'TransactionFeePaid') {
      try { feePlanck = ev.data[1].toString(); } catch {}
    }
    if (ev.section === 'computeChannel' && /ChannelOpened|Opened/.test(ev.method)) {
      channel = channel ?? {};
      try {
        const names = ev.data.names ?? [];
        ev.data.forEach((v, i) => {
          const key = names[i] ?? '';
          if (/channel/i.test(key)) channel.id = v.toString();
          if (/escrow/i.test(key)) channel.escrowPlanck = v.toString();
        });
        if (!channel.id && ev.data[0]) channel.id = ev.data[0].toString();
      } catch {}
    }
    if (ev.section === 'balances' && ev.method === 'Reserved') {
      channel = channel ?? {};
      try { channel.escrowPlanck = channel.escrowPlanck ?? ev.data[1].toString(); } catch {}
    }
  }
  return { dispatch, feePlanck, channel, events: seen };
}

/**
 * Locate a finalized tx. Search order: explicit --block, indexer hint
 * (verified on chain), era window, explicit range, else last N finalized.
 */
export async function diagnoseTx(hash, opts = {}) {
  const conns = await connectAll(opts.rpc);
  let last = null;
  try {
    for (const conn of conns) {
      last = await searchTxOn(conn, hash, opts);
      // A pruned RPC can discard old block state; another RPC may be archival.
      if (last.found || !last.fetchErrors) return last;
    }
    return last;
  } finally {
    for (const c of conns) { try { await c.api.disconnect(); } catch {} }
  }
}

async function searchTxOn(conn, hash, opts = {}) {
  const { api } = conn;
  {
    let from, to, source;
    if (opts.block !== undefined) {
      from = to = opts.block; source = '--block';
    } else if (opts.eraBirth !== undefined) {
      const period = opts.eraPeriod ?? 64;
      from = opts.eraBirth; to = Math.min(opts.eraBirth + period, conn.finalized); source = 'era window';
    } else if (opts.fromBlock !== undefined || opts.toBlock !== undefined) {
      to = opts.toBlock ?? conn.finalized;
      from = opts.fromBlock ?? Math.max(0, to - (opts.searchBlocks ?? 512) + 1);
      source = 'explicit range';
    } else {
      const hint = opts.noIndexer ? null : await indexerBlockHint(hash);
      if (hint !== null && hint <= conn.finalized) {
        from = to = hint; source = 'flopscan indexer hint, verified on chain';
      } else {
        const n = opts.searchBlocks ?? 512;
        to = conn.finalized; from = Math.max(0, to - n + 1); source = `last ${n} finalized blocks`;
      }
    }

    let fetchErrors = 0;
    const concurrency = 8;
    for (let start = from; start <= to; start += concurrency) {
      const nums = [];
      for (let n = start; n <= to && n < start + concurrency; n++) nums.push(n);
      const blocks = await Promise.all(nums.map(async (n) => {
        try { return { n, ...(await blockExtrinsics(api, n)) }; } catch { fetchErrors++; return null; }
      }));
      for (const blk of blocks.filter(Boolean)) {
        const idx = blk.extrinsics.findIndex((ex) => ex.hash.toHex().toLowerCase() === hash);
        if (idx < 0) continue;
        const decoded = decodeExtrinsic(api, blk.extrinsics[idx]);
        const outcome = await decodeOutcome(api, blk.hash, idx);
        const tx = {
          hash, found: true, block: blk.n, blockHash: blk.hash.toHex(), index: idx,
          ...decoded,
          tipFlop: decoded.tipPlanck !== undefined ? formatFlop(decoded.tipPlanck) : null,
          dispatch: outcome.dispatch,
          feePlanck: outcome.feePlanck,
          feeFlop: outcome.feePlanck ? formatFlop(outcome.feePlanck) : null,
          channel: outcome.channel ? {
            id: outcome.channel.id ?? null,
            escrowPlanck: outcome.channel.escrowPlanck ?? null,
            escrowFlop: outcome.channel.escrowPlanck ? formatFlop(outcome.channel.escrowPlanck) : null,
          } : null,
          events: outcome.events,
          searched: { from, to, source },
          rpc: conn.url, finalizedHead: conn.finalized,
        };
        tx.conclusion = conclusionFor(tx);
        return tx;
      }
      if (opts.onProgress && to - from > concurrency) opts.onProgress(Math.min(start + concurrency - 1, to), to);
    }

    const tx = {
      hash, found: false, searched: { from, to, source },
      rpc: conn.url, finalizedHead: conn.finalized, fetchErrors,
    };
    tx.conclusion = conclusionFor(tx) + (fetchErrors
      ? ` Note: ${fetchErrors} block fetch(es) failed on this RPC (pruned state?).`
      : '');
    return tx;
  }
}

const big = (v) => BigInt(v.toString());
const field = (v, camel, snake) => v?.[camel] ?? v?.[snake];

/** Read miner capacity ledger at the finalized head. Read-only storage reads. */
export async function diagnoseMiner(miner, opts = {}) {
  const conn = await connect(opts.rpc);
  const { api } = conn;
  try {
    const at = await api.at(conn.finalizedHash);
    const cc = at.query.computeChannel;
    const calibration = at.query.hwCalibration;
    if (typeof cc?.minerCapacityReservationRate !== 'function' ||
        typeof calibration?.benchmarkBurstCaps !== 'function') {
      throw new Error('runtime metadata lacks computeChannel capacity / hwCalibration storage; cannot read miner capacity');
    }
    const ledgerFn = cc.minerCapacityLedger;
    const legacyFn = cc.minerCapacityReservations;
    const [capRaw, rateRaw, rawReservations] = await Promise.all([
      calibration.benchmarkBurstCaps(miner),
      cc.minerCapacityReservationRate(miner),
      typeof ledgerFn === 'function' ? ledgerFn(miner)
        : typeof legacyFn === 'function' ? legacyFn(miner) : null,
    ]);
    const stored = capRaw?.isSome ? capRaw.unwrap() : undefined;
    const cap = stored ? big(field(stored, 'capGflopsPerSec', 'cap_gflops_per_sec')) : 0n;
    const acceptedAt = stored ? big(field(stored, 'acceptedAt', 'accepted_at')) : null;
    const lease = at.consts.hwCalibration?.calibrationLeaseBlocks;
    const leaseBlocks = lease != null ? big(lease) : null;
    const capLive = stored !== undefined && leaseBlocks !== null &&
      BigInt(conn.finalized) - acceptedAt < leaseBlocks;

    let reservations = [];
    let pendingRelease = 0n;
    if (rawReservations?.isSome) {
      const ledger = rawReservations.unwrap();
      const expiries = field(ledger, 'expiries', 'expiries') ?? [];
      reservations = [...expiries].map((e) => ({
        rateGnPerSec: big(field(e, 'rateGnPerSec', 'rate_gn_per_sec')),
        lapsesAt: big(field(e, 'lapsesAt', 'lapses_at')),
      }));
      const pb = field(ledger, 'pendingReleaseBlock', 'pending_release_block');
      const pr = field(ledger, 'pendingReleaseRate', 'pending_release_rate');
      if (pb != null && pr != null && big(pb) > BigInt(conn.finalized)) pendingRelease = big(pr);
    } else if (Array.isArray(rawReservations) || rawReservations?.length !== undefined) {
      reservations = [...rawReservations].map((e) => ({
        rateGnPerSec: big(field(e, 'rateGnPerSec', 'rate_gn_per_sec')),
        lapsesAt: big(field(e, 'lapsesAt', 'lapses_at')),
      }));
    }
    const live = reservations.filter((r) => r.lapsesAt > BigInt(conn.finalized));
    const reserved = pendingRelease + live.reduce((s, r) => s + r.rateGnPerSec, 0n);
    const effectiveCap = capLive ? cap : 0n;
    const free = effectiveCap > reserved ? effectiveCap - reserved : 0n;

    let rate = null, rateSource = null;
    if (opts.rate !== undefined) { rate = BigInt(opts.rate); rateSource = '--rate'; }
    else if (rateRaw?.isSome) { rate = big(rateRaw.unwrap()); rateSource = 'on-chain minerCapacityReservationRate'; }
    else if (effectiveCap > 0n) { rate = effectiveCap; rateSource = 'no stored rate: one session may reserve the whole cap'; }

    const eq = slotsEq(free, rate);
    return {
      miner, block: conn.finalized, rpc: conn.url,
      cap: effectiveCap.toString(), capStored: cap.toString(), capLive,
      reserved: reserved.toString(), reservations: live.length,
      free: free.toString(),
      rate: rate?.toString() ?? null, rateSource,
      slotsEq: eq,
      fits: rate === null ? null : reserved + rate <= effectiveCap && effectiveCap > 0n,
      warning: !capLive
        ? 'no live calibration cap at this finalized block (missing or lease expired); opens would not fit'
        : headroomWarning(eq),
      note: 'free is capacity in G_n/s, not a slot count; slotsEq = free / rate',
    };
  } finally {
    try { await api.disconnect(); } catch {}
  }
}
