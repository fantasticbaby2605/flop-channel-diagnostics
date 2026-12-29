// Pure helpers: formatting, era math, capacity math, report rendering.
// No network, no keys, no signing anywhere in this project.

export const DEFAULT_RPCS = [
  'wss://testnet.flop.network',
  'wss://flop-testnet-rpc.publicnode.com',
  'wss://flop-testnet-rpc.rubynodes.io',
];

export const FLOP_DECIMALS = 18;

export function isTxHash(s) {
  return /^0x[0-9a-fA-F]{64}$/.test(String(s ?? ''));
}

export function normalizeTxHash(s) {
  if (!isTxHash(s)) throw new Error(`invalid transaction hash: ${s} (expected 0x + 64 hex chars)`);
  return String(s).toLowerCase();
}

/** Format planck (BigInt or string) as FLOP with up to `digits` decimals, trimmed. */
export function formatFlop(planck, digits = 10) {
  if (planck === null || planck === undefined) return null;
  const v = BigInt(planck);
  const neg = v < 0n;
  const abs = neg ? -v : v;
  const base = 10n ** BigInt(FLOP_DECIMALS);
  const whole = abs / base;
  let frac = (abs % base).toString().padStart(FLOP_DECIMALS, '0').slice(0, digits);
  frac = frac.replace(/0+$/, '');
  return `${neg ? '-' : ''}${whole.toString()}${frac ? '.' + frac : ''}`;
}

/**
 * Era window for a mortal extrinsic. `birth` is the finalized block the era
 * was born at; inclusion is possible in [birth, birth + period].
 * Phase alone does not pin the birth block: birth % period === phase.
 */
export function eraWindow(birth, period) {
  const b = BigInt(birth);
  const p = BigInt(period);
  if (p <= 0n) throw new Error('era period must be positive');
  return { birth: b, period: p, phase: b % p, lastIncludable: b + p };
}

/** Blocks between signing (era birth) and inclusion; the capacity-race window. */
export function inclusionLag(birth, landedBlock) {
  return BigInt(landedBlock) - BigInt(birth);
}

/**
 * slotsEq = free / rate. `free` is capacity in G_n/s, NOT a slot count.
 * Returns a Number rounded to 2 decimals, or null when rate is unknown/zero.
 */
export function slotsEq(free, rate) {
  if (rate === null || rate === undefined || BigInt(rate) === 0n) return null;
  return Math.round((Number(BigInt(free)) / Number(BigInt(rate))) * 100) / 100;
}

export function headroomWarning(eq) {
  if (eq === null) return 'rate unknown: pass --rate to compute slotsEq';
  if (eq < 1) return 'no room: free capacity is below one session rate; an open now would likely fail with MinerCapacityFullyReserved and still pay the fee';
  if (eq < 3) return 'low headroom: fewer than 3 session-rates free; other buyers can take the room before inclusion';
  if (eq === 3) return 'exactly 3.00: observed in practice to still lose the capacity race when inclusion lags signing by ~60 blocks; prefer more headroom or a shorter era';
  return 'headroom looks comfortable at this finalized block; re-read immediately before signing';
}

export function conclusionFor(tx) {
  if (!tx.found) {
    return `Transaction not found in searched finalized blocks ${tx.searched.from}..${tx.searched.to}. ` +
      'That does not prove expiry: it may have landed outside the range, still be pending, or never have been broadcast. ' +
      'Narrow with --block/--from-block/--to-block or --era-birth/--era-period.';
  }
  if (tx.dispatch && !tx.dispatch.success) {
    const name = tx.dispatch.error ?? 'unknown dispatch error';
    if (name.endsWith('MinerCapacityFullyReserved')) {
      return 'Open was rejected on chain: miner capacity was fully reserved at inclusion. ' +
        'No channel was created and no escrow moved, but the transaction fee (including tip) was still charged. ' +
        'Capacity read at signing can be stale by inclusion time; prefer more headroom (slotsEq well above 3) and/or a shorter mortal era, then re-read room and re-sign.';
    }
    return `Transaction finalized but dispatch failed (${name}). Fee was charged; check whether escrow moved before retrying.`;
  }
  if (tx.channel?.id) {
    return `Transaction finalized successfully and created channel ${tx.channel.id}. ` +
      'If the session later does not settle, that is a separate evidence/close problem, not an open failure.';
  }
  return 'Transaction finalized successfully.';
}

function row(label, value) {
  return value === null || value === undefined || value === '' ? null : `| ${label} | ${value} |`;
}

export function renderMarkdown(tx) {
  const lines = [
    '## FLOP channel diagnostic report',
    '',
    '| Field | Value |',
    '| --- | --- |',
    row('Transaction', `\`${tx.hash}\``),
    row('Found', tx.found ? 'yes (finalized)' : 'no'),
    row('Block', tx.block),
    row('Block hash', tx.blockHash ? `\`${tx.blockHash}\`` : null),
    row('Extrinsic index', tx.index),
    row('Method', tx.method ? `${tx.section}.${tx.method}` : null),
    row('Signer', tx.signer ? `\`${tx.signer}\`` : null),
    row('Nonce', tx.nonce),
    row('Tip (FLOP)', tx.tipFlop),
    row('Era', tx.era ? `${tx.era.kind}${tx.era.period ? ` period=${tx.era.period} phase=${tx.era.phase}` : ''}` : null),
    row('Dispatch', tx.dispatch ? (tx.dispatch.success ? 'success' : `failed: ${tx.dispatch.error}`) : null),
    row('Fee paid (FLOP)', tx.feeFlop),
    row('Channel', tx.channel?.id ? `\`${tx.channel.id}\`` : null),
    row('Escrow locked (FLOP)', tx.channel?.escrowFlop),
    row('Searched blocks', tx.searched ? `${tx.searched.from}..${tx.searched.to}` : null),
    row('RPC', tx.rpc),
    '',
    '### Conclusion',
    '',
    tx.conclusion ?? conclusionFor(tx),
    '',
    '_Generated by flop-channel-diagnostics (read-only; no keys, no signing)._',
  ];
  return lines.filter((l) => l !== null).join('\n') + '\n';
}

export function renderTxText(tx) {
  const out = [`tx ${tx.hash}`];
  if (!tx.found) {
    out.push(`  found: no (searched finalized blocks ${tx.searched.from}..${tx.searched.to} via ${tx.rpc})`);
  } else {
    out.push(`  found: finalized block ${tx.block} index ${tx.index} (${tx.blockHash})`);
    if (tx.method) out.push(`  method: ${tx.section}.${tx.method}`);
    if (tx.signer) out.push(`  signer: ${tx.signer} nonce ${tx.nonce}`);
    if (tx.era) out.push(`  era: ${tx.era.kind}${tx.era.period ? ` period=${tx.era.period} phase=${tx.era.phase}` : ''}`);
    if (tx.tipFlop !== null && tx.tipFlop !== undefined) out.push(`  tip: ${tx.tipFlop} FLOP`);
    if (tx.dispatch) out.push(`  dispatch: ${tx.dispatch.success ? 'success' : 'FAILED ' + tx.dispatch.error}`);
    if (tx.feeFlop) out.push(`  fee paid: ${tx.feeFlop} FLOP`);
    if (tx.channel?.id) out.push(`  channel: ${tx.channel.id} escrow ${tx.channel.escrowFlop ?? '?'} FLOP`);
  }
  out.push(`  conclusion: ${tx.conclusion ?? conclusionFor(tx)}`);
  return out.join('\n');
}

export function renderMinerText(m) {
  const out = [
    `miner ${m.miner}`,
    `  finalized block: ${m.block} via ${m.rpc}`,
    `  cap: ${m.cap} G_n/s`,
    `  reserved: ${m.reserved} G_n/s (${m.reservations} live reservation(s))`,
    `  free: ${m.free} G_n/s  <-- capacity, NOT a slot count`,
    `  rate: ${m.rate ?? 'unknown'} G_n/s${m.rateSource ? ` (${m.rateSource})` : ''}`,
    `  slotsEq = free / rate: ${m.slotsEq ?? 'n/a'}`,
    `  fits one more session at this block: ${m.fits === null ? 'unknown' : m.fits}`,
    `  warning: ${m.warning}`,
  ];
  return out.join('\n');
}
