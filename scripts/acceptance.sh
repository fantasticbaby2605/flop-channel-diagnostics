#!/bin/bash
# Live acceptance checks against public transactions (network required).
# 1) era16 open that landed: block 2141152 index 69, dispatch success.
# 2) slotsEq=3.00 capacity burn: block 2129487 index 61, MinerCapacityFullyReserved.
# 3) slotsEq=3.00 capacity burn: block 2128376 index 80, MinerCapacityFullyReserved.
set -euo pipefail
cd "$(dirname "$0")/.."
./bin/flop-diag.js tx 0xf69da0c7b237d8d89b37712e03815c1dafba120811b23bfdec11caea811ff34a --block 2141152 2>/dev/null | grep -q "dispatch: success"
./bin/flop-diag.js tx 0x28b9ff054b0e15a42c2e2547c77da94a73aba50ad5b6957f3d7554af2c5afde1 --block 2129487 2>/dev/null | grep -q "MinerCapacityFullyReserved"
./bin/flop-diag.js tx 0x61c131dc5b1c8b5f4cc1f1d3495471b8359ab275b4c51d122ed36e28c4f6c8ea --block 2128376 2>/dev/null | grep -q "MinerCapacityFullyReserved"
./bin/flop-diag.js miner 5GCTTyZ8c9YtQVddUKo5JLoCPhzp8XveXo7GEsAnaGoHgjeJ 2>/dev/null | grep -q "slotsEq"
echo "acceptance OK"
