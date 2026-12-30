# Proxy, storage and token

[README](../README.md) · [Architecture and money flow](ARCHITECTURE.md) · [Roles](ROLES.md)

## The proxy

`TronEnergyPoolProxy` is the pool's address. The state, the TRX and the stake belong to it, and every
call it does not know is passed to the implementation with `DELEGATECALL`. Its own state is in slots
apart from the pool's:

| Slot | What it holds |
| --- | --- |
| `keccak256("eip1967.proxy.implementation") - 1` | The implementation |
| `keccak256("eip1967.proxy.admin") - 1` | The proxy administrator |
| `keccak256("tep.proxy.pendingAdmin") - 1` | The proposed administrator |

Its constructor `(implementation, admin, operator)` names the same `admin` as administrator of the proxy
and of the pool, and initializes the pool in the same transaction. `initialize` works only while
the pool has no administrator, so it cannot be called a second time. The implementation's own
constructor does the same for its own storage: nobody can take over the bare implementation.

The implementation's address has storage of its own and is not the token. Wallets and programs use the
proxy's address with the ABI of `TronEnergyPool`.

## Upgrades

`setImplementation(address)` by the proxy administrator changes the code at once. The proxy checks only
that there is code at the address and that it is not the proxy itself. It does not check that the
new code fits the storage, and calls nothing in it: a new version that has to prepare its state needs a
function of its own for that.

The proxy's own code cannot be changed.

## Storage layout

The next implementation reads what the last one wrote, so a variable keeps its slot for good and a new
one goes after the last. A [unit test](../test/unit/pool.test.mjs) holds this list:

| Slot | Variable | Type |
| ---: | --- | --- |
| 0 | `admin` | `address` |
| 1 | `pendingAdmin` | `address` |
| 2 | `totalSupply` | `uint256` |
| 3 | `accountedLiquid` | `uint256` |
| 4 | `nonLiquid` | `uint256` |
| 5 | `inFlight` | `uint256` |
| 6 | `nextUnstakeAt` | `uint256` |
| 7 | `totalReserved` | `uint256` |
| 8 | `readyLiabilities` | `uint256` |
| 9 | `votingRewardLiquid` | `uint256` |
| 10 | `nextExitId` | `uint256` |
| 11 | `openEpoch` | `uint256` |
| 12 | `settleCursor` | `uint256` |
| 13 | `balanceOf` | `mapping(address => uint256)` |
| 14 | `allowance` | `mapping(address => mapping(address => uint256))` |
| 15 | `exitTickets` | `mapping(uint256 => ExitTicket)` |
| 16 | `exitOutstanding` | `mapping(uint256 => uint256)` |
| 17 | `operator`, `operatorEpoch` | `address`, `uint64` from byte 20 |
| 18 | `operatorDepositKey` | `bytes` |
| 19 | `unused19` | `bool`, not used any more |
| 20 | `leaseWord` | `mapping(bytes32 => uint256)` |
| 21 | `rewards` | `address` |
| 22 | `exitWindows` | `uint256` |

`ExitTicket` is `owner`, then in a second slot `assets` (128 bits), `epoch` (64) and `madeAt` (64).

Two words are packed by hand, from the lowest bit up:

| Word | Fields |
| --- | --- |
| `leaseWord[lease]` | receiver (160 bits), amount in SUN (55), paid parts (8), resource (1), end in seconds (32) |
| `exitWindows` | window length in blocks (8; 0 means 20), block the length was set at (56), number of the window (64), exits of it in SUN (64), exits of the window before (64) |

Up to December 2026 slot 16 held a struct whose first word was the same number; two flags in its second
word are now reckoned from `openEpoch` and `settleCursor`, and what stands there is not read.

`leases(lease)`, `paidParts(lease)`, `exitWindow()` and `freshExits()` read them.

## TEP as a TRC-20 token

Name `Tron Energy Pool`, symbol `TEP`, 18 decimals. The functions and events are the standard ones. The
details:

- A transfer to the zero address or to the pool itself is refused.
- A failed transfer reverts; it never returns `false`.
- An allowance of `2^256 - 1` is not used up. Any other is reduced by `transferFrom`, which then emits
  `Approval` with what is left.
- `approve` replaces the allowance. To change one that may be used at the same moment, set it to zero
  first.
- Issuing and burning are a `Transfer` from and to the zero address.
- There is no fee, no blacklist and no pause.

TEP in an exit are burned at once, so they are not in `totalSupply`.

### Token functions in the proxy

Some wallets and explorers recognize a token by looking for the selectors and the `Transfer` topic in
the bytecode, which a bare proxy does not have. So the proxy names the nine TRC-20 functions, each of
which only passes the call on, and has `transferEventTopic()`, which returns the topic. No balance and
no rule of the token is in the proxy, and the implementation alone emits the events.

Solidity does not allow `DELEGATECALL` in a `view` function. In the proxy's own ABI the getters
are therefore marked as `nonpayable`. A constant call works all the same; use the ABI of
`TronEnergyPool`, where they are `view`.
