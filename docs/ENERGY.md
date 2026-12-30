# Energy costs

[README](../README.md) · [Architecture and money flow](ARCHITECTURE.md)

## How it was measured

In December 2026, on the bytecode this source compiles to, the pool behind its proxy. The chain was
[memnode](https://github.com/teptron/node/tree/main/memnode): the transaction execution of Teptron Node in memory,
with mainnet's parameters of that month. The figures are `energy_usage_total` and the Bandwidth of the
receipts, one call each.

They are not fixed prices. A call costs more when it writes a storage slot that was empty, so the first
deposit, exit or lease costs more than later ones, and amounts and time change a little too. On mainnet a
contract that is used much also pays the *dynamic Energy* surcharge, which was zero here.

## Holders

| Call | Energy | Bandwidth |
| --- | ---: | ---: |
| `mint`, the first of the pool | 78,380 | 352 |
| `mint`, a new holder | 48,380 | 352 |
| `mint`, a holder of TEP | 33,380 | 352 |
| `mintFor`, a new holder | 48,490 | 384 |
| `transfer` to a new holder | 29,043 | 346 |
| `transfer` to a holder | 14,043 | 346 |
| `approve`, first | 23,280 | 346 |
| `approve`, changed | 8,280 | 346 |
| `transferFrom` to a holder, limited allowance | 21,707 | 379 |
| `unmint`, the first exit of the pool | 124,847 | 346 |
| `unmint`, the first of a later group | 94,847 | 346 |
| `unmint`, another of the same group | 79,815 | 346 |
| `cancelUnmint` | 45,814 | 346 |

## Exits and upkeep, open to everybody

| Call | Energy | Bandwidth |
| --- | ---: | ---: |
| `unstake`, the first of the pool, one resource | 64,378 | 280 |
| `unstake`, a later one, both resources | 46,272 | 280 |
| `unstake`, nothing to do | 2,823 | 280 |
| `collectUnfrozen`, stake returned and two groups funded | 72,274 | 280 |
| `collectUnfrozen`, nothing to do | 1,771 | 280 |
| `settleEpochs`, nothing to do | 2,157 | 314 |
| `withdraw`, a part | 37,643 | 346 |
| `withdraw`, the rest of an exit | 42,459 | 346 |
| `withdraw`, a whole exit, the last of its group | 42,427 | 346 |
| `endLease` | 18,667 | 314 |
| `endLease`, ended before | 1,248 | 314 |
| `endLeases`, eight of one receiver side by side | 76,223 | 604 |
| `endLeases`, eight of eight receivers | 146,776 | 604 |
| `collectVotingRewards` | 48,144 | 280 |
| `collectVotingRewards`, nothing to do | 1,744 | 280 |
| `addRewards`, own TRX | 19,290 | 351 |

The owner of an exit may be a contract. What its own code uses when it is paid comes on top of `withdraw`.

## Leases

`setDelegationPaid`, 576 of Bandwidth each:

| | A part to rewards | All to the operator |
| --- | ---: | ---: |
| A new lease | 61,495 | 52,637 |
| A larger amount | 46,848 | 37,990 |
| A later end alone | 36,544 | 27,686 |

`setLeasePaid`, 640 of Bandwidth each:

| | A part to rewards | All to the operator |
| --- | ---: | ---: |
| A new lease under a name used before | 47,009 | 38,151 |
| A later end alone, by another order | 36,981 | 28,123 |

A payment ends with a transfer of TRX, for which the network holds 2,300 of Energy more for a moment
and gives them back. A fee limit has to cover them too, or the call runs out of Energy.

## The operator and the administrators

| Call | Energy | Bandwidth |
| --- | ---: | ---: |
| `voteForSrs`, one Super Representative | 34,590 | 476 |
| `claimVotingRewards`, staking rewards straight from the network | 40,179 | 314 |
| `claimVotingRewards`, staking rewards collected before | 29,239 | 314 |
| `mintSurplusFor`, a holder of TEP | 33,972 | 412 |
| `withdrawSurplus` | 9,854 | 346 |
| `setOperator` with the first deposit key | 79,279 | 444 |
| `setOperator` with a key again | 34,422 | 444 |
| `setRewards`, first | 22,762 | 314 |
| `setExitWindow`, first | 22,124 | 314 |
| `proposeAdmin` | 22,767 | 314 |
| `acceptAdmin` | 12,601 | 280 |
| `proposeProxyAdmin` | 22,348 | 314 |
| `acceptProxyAdmin` | 12,445 | 280 |
| `setImplementation` | 7,062 | 314 |

## The rewards contract

| Call | Energy | Bandwidth |
| --- | ---: | ---: |
| `claim`, the first of all | 53,974 | 540 |
| `claim`, a holder's first | 38,974 | 540 |
| `claim`, a later one | 23,974 | 540 |
| `fund` | 1,614 | 285 |
| `setExcluded` | 22,419 | 346 |
| `voidStatements` | 6,659 | 280 |

## Deployment

| Contract | Energy | Bandwidth |
| --- | ---: | ---: |
| `TronEnergyPool` | 4,098,059 | 25,595 |
| `TronEnergyPoolProxy`, with the initialization | 621,970 | 4,684 |
| `TepRewards` | 761,308 | 5,654 |
