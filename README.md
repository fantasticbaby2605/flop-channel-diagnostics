# flop-channel-diagnostics

Read-only diagnostics for FLOP compute channel opens, capacity failures, and
unsettled sessions.

When an `openChannel` transaction seems to vanish — fee charged, no channel,
no clear error — this CLI answers three questions from finalized chain data:

1. **What actually happened to this transaction?** Block, index, era, dispatch
   result (decoded, e.g. `computeChannel.MinerCapacityFullyReserved`), fee and
   tip paid, channel created or not, escrow locked or not.
2. **How much room does this miner really have?** On-chain capacity in G_n/s,
   reserved vs free, and `slotsEq = free / rate`.
3. **Can I paste this into a GitHub issue?** Yes: `report --format markdown`.

## Safety

- **Read-only.** No private keys, no signing, no transaction submission, ever.
- Connects to public RPC endpoints and (optionally) the public FlopScan API
  as a block hint, which is always verified on chain.
- Nothing is sent anywhere except read queries to the RPC you choose.

## Install

```bash
git clone https://github.com/fantasticbaby2605/flop-channel-diagnostics.git
cd flop-channel-diagnostics
npm install
./bin/flop-diag.js --help
```

Requires Node.js >= 20.

## Usage

### Diagnose a transaction

```bash
./bin/flop-diag.js tx 0x28b9ff054b0e15a42c2e2547c77da94a73aba50ad5b6957f3d7554af2c5afde1
```

```text
tx 0x28b9ff054b0e15a42c2e2547c77da94a73aba50ad5b6957f3d7554af2c5afde1
  found: finalized block 2129487 index 61
  method: computeChannel.openChannel
  signer: 5HA637nW1KyE67hkcDkXjFnkALTt5KchF4tGR2iC1iNeSwGT nonce 711
  era: mortal period=64 phase=16
  tip: 0.1 FLOP
  dispatch: FAILED computeChannel.MinerCapacityFullyReserved
  fee paid: 1.0431124467 FLOP
  conclusion: Open was rejected on chain: miner capacity was fully reserved
  at inclusion. No channel was created and no escrow moved, but the
  transaction fee (including tip) was still charged. ...
```

A bare transaction hash has no on-chain index on Substrate chains, so locating
it needs a search strategy, in order:

| Option | Meaning |
| --- | --- |
| `--block N` | Check exactly block N (fastest when known) |
| *(default)* | Public FlopScan API block hint, verified on chain |
| `--era-birth N --era-period P` | Search the mortal-era window `[N, N+P]` |
| `--from-block N --to-block M` | Explicit finalized range |
| `--search-blocks N` | Last N finalized blocks (default 512) |
| `--no-indexer` | Skip the FlopScan hint |
| `--rpc wss://...` | Use one RPC instead of freshest-of-three |
| `--json` | Machine-readable output |

If the transaction is not found, the tool reports the exact range searched and
does **not** claim the transaction expired — absence in a range is not proof.

### Read miner capacity

```bash
./bin/flop-diag.js miner 5GCTTyZ8c9YtQVddUKo5JLoCPhzp8XveXo7GEsAnaGoHgjeJ
```

```text
miner 5GCTTyZ8c9YtQVddUKo5JLoCPhzp8XveXo7GEsAnaGoHgjeJ
  cap: 363315 G_n/s
  reserved: 351943 G_n/s (31 live reservation(s))
  free: 11372 G_n/s  <-- capacity, NOT a slot count
  rate: 11353 G_n/s (on-chain minerCapacityReservationRate)
  slotsEq = free / rate: 1
  warning: low headroom: fewer than 3 session-rates free; ...
```

**`free` is capacity in G_n/s, not a number of slots.** The useful figure is
`slotsEq = free / rate`: how many more sessions at the miner's rate fit right
now. In observed capacity races, `slotsEq` of exactly 3.00 at signing still
lost when inclusion lagged signing by ~60 blocks (a 64-block mortal era),
because other buyers took the room meanwhile. Prefer more headroom and/or a
shorter era, and re-read capacity immediately before signing.

`--rate N` overrides the on-chain stored reservation rate.

### GitHub-ready report

```bash
./bin/flop-diag.js report 0x... --format markdown
```

See [`examples/report-capacity-failure.md`](examples/report-capacity-failure.md).

## How it works

- Connects to three public RPCs
  (`wss://testnet.flop.network`, `wss://flop-testnet-rpc.publicnode.com`,
  `wss://flop-testnet-rpc.rubynodes.io`), freshest finalized head first, and
  falls back across them when a pruned node has discarded old block state.
- Decodes `system.ExtrinsicFailed` module errors via runtime metadata,
  `transactionPayment.TransactionFeePaid`, and channel-opened events.
- Reads `computeChannel` capacity storage (ledger layout, legacy fallback)
  plus `hwCalibration` caps at the finalized head.

## Limitations

- Finalized data only; pending transactions are reported as not found.
- Historical blocks need an archival RPC; pruned nodes may discard old state
  (the tool falls back across the three default RPCs and says so).
- Era phase alone does not reveal the era birth block; `--era-birth` needs the
  block you signed at.
- Channel/escrow extraction depends on emitted events; some methods may not
  surface a channel id.
- Capacity is a snapshot at one finalized block and can change before your
  transaction is included. That race is exactly what this tool helps diagnose.

## Development

```bash
npm test        # unit tests (era math, slotsEq, formatting, reports)
npm run lint    # syntax checks
./scripts/acceptance.sh   # live checks against public transactions (network)
```

## License

## Maintainer identity

- GitHub: [@fantasticbaby2605](https://github.com/fantasticbaby2605)
- FLOP testnet wallet: `5HA637nW1KyE67hkcDkXjFnkALTt5KchF4tGR2iC1iNeSwGT`
- DID: `did:key:z6MkucfWNEKkXzDtNXvaWCipxTD6t7Xt1nS9LdkNVtbjEVdw`

This repository is maintained by the same operator who reported the channel-open capacity failures in [flop-labs/network#4595](https://github.com/flop-labs/network/issues/4595) and [flop-labs/network#4633](https://github.com/flop-labs/network/issues/4633). Only public identifiers are listed here; no private keys are used by this tool.

MIT — see [LICENSE](LICENSE).
