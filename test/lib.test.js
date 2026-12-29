import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isTxHash, normalizeTxHash, formatFlop, eraWindow, inclusionLag,
  slotsEq, headroomWarning, conclusionFor, renderMarkdown,
} from '../src/lib.js';

test('tx hash validation', () => {
  assert.equal(isTxHash('0x' + 'ab'.repeat(32)), true);
  assert.equal(isTxHash('ab'.repeat(32)), false);
  assert.equal(normalizeTxHash('0x' + 'AB'.repeat(32)), '0x' + 'ab'.repeat(32));
  assert.throws(() => normalizeTxHash('0x1234'), /invalid transaction hash/);
});

test('formatFlop', () => {
  assert.equal(formatFlop('1043112446735000000'), '1.0431124467');
  assert.equal(formatFlop('1100000000000000000'), '1.1');
  assert.equal(formatFlop('0'), '0');
  assert.equal(formatFlop(null), null);
});

test('era window and inclusion lag', () => {
  const w = eraWindow(2129400, 64);
  assert.equal(w.phase, 2129400n % 64n);
  assert.equal(w.lastIncludable, 2129464n);
  // Observed capacity-race pattern: signed, then included ~62 blocks later.
  assert.equal(inclusionLag(2129425, 2129487), 62n);
  assert.throws(() => eraWindow(1, 0), /positive/);
});

test('slotsEq: free is G_n/s, not slots', () => {
  assert.equal(slotsEq(37594, 12528), 3);
  assert.equal(slotsEq(56784, 11353), 5);
  assert.equal(slotsEq(100, 0), null);
  assert.equal(slotsEq(100, null), null);
});

test('headroom warnings', () => {
  assert.match(headroomWarning(0.5), /no room/);
  assert.match(headroomWarning(2), /low headroom/);
  assert.match(headroomWarning(3), /exactly 3\.00/);
  assert.match(headroomWarning(5), /comfortable/);
  assert.match(headroomWarning(null), /--rate/);
});

test('capacity failure conclusion names fee burn and no escrow', () => {
  const c = conclusionFor({
    found: true,
    dispatch: { success: false, error: 'computeChannel.MinerCapacityFullyReserved' },
  });
  assert.match(c, /fully reserved/);
  assert.match(c, /no escrow moved/);
  assert.match(c, /fee/);
});

test('not-found conclusion does not claim expiry', () => {
  const c = conclusionFor({ found: false, searched: { from: 10, to: 20 } });
  assert.match(c, /does not prove expiry/);
});

test('markdown report is GitHub-ready', () => {
  const md = renderMarkdown({
    hash: '0x' + 'ab'.repeat(32), found: true, block: 2141152, index: 69,
    section: 'computeChannel', method: 'openChannel', signer: '5Example',
    nonce: '717', tipFlop: '0.1', era: { kind: 'mortal', period: '16', phase: '3' },
    dispatch: { success: true }, feeFlop: '1.0431',
    channel: { id: '0x' + 'cd'.repeat(32), escrowFlop: '1.1' },
    searched: { from: 2141152, to: 2141152 }, rpc: 'wss://testnet.flop.network',
  });
  assert.match(md, /## FLOP channel diagnostic report/);
  assert.match(md, /2141152/);
  assert.match(md, /period=16/);
  assert.match(md, /read-only/);
});
