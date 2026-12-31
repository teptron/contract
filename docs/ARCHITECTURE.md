# Architecture and money flow

[README](../README.md) · [Roles](ROLES.md) · [Proxy, storage and token](PROXY.md) ·
[Rewards of holders](REWARDS.md) · [Energy costs](ENERGY.md)

Amounts are in SUN (1 TRX = 1,000,000 SUN) unless they say otherwise. In every call a
resource is a number: 0 is Bandwidth, 1 is Energy.

## The parts

| Contract | What it is |
| --- | --- |
| `TronEnergyPoolProxy` | The address of the pool. It holds the TRX, the stake and all of the state, and runs the implementation's code by `DELEGATECALL` |
| `TronEnergyPool` | The implementation: deposits, TEP, exits, staking, votes, leases |
| `TepRewards` | A separate contract, not behind a proxy. It holds what holders have been given out of rentals and pays it out against signed statements |

Off the chain there is an **operator**, the account that votes, leases and signs statements. How
Energy is priced and how a payment is divided is decided there, not in the contracts.

## What the pool counts

| Variable | What it holds |
| --- | --- |
| `accountedLiquid` | TRX on the contract that belong to the pool |
| `nonLiquid` | The pool's stake: free, delegated, and unstaked but not yet returned |
| `inFlight` | The part of `nonLiquid` that is being unstaked |
| `totalReserved` | What is owed to all exits not yet paid |
| `readyLiabilities` | The part of `totalReserved` whose groups are funded |
| `votingRewardLiquid` | The part of `accountedLiquid` that came from voting rewards and may be staked again |

TRX that reach the contract by a plain transfer are in none of them. They are the **surplus**:

```text
surplusBalance = balance of the contract - accountedLiquid
```

A surplus is not a deposit and not income, and it does not change the price of TEP. Only the
operator can say what it is: return it (`withdrawSurplus`), make it somebody's deposit
(`mintSurplusFor`) or give it to the pool (`addRewards`). Nothing on the chain proves that the
operator returns it to the one who sent it.

## The price of TEP

TEP are shares in the pool's net assets. They have 18 decimals.

```text
grossAssets = accountedLiquid + nonLiquid + unclaimed voting rewards
totalAssets = grossAssets - totalReserved

shares for a deposit = assets * (totalSupply + 10^12) / (totalAssets + 1)
assets for an exit   = shares * (totalAssets + 1) / (totalSupply + 10^12)
```

Both are rounded down. The added constants make the first TEP cost 1 TRX and keep an early
depositor from moving the price against the next one with a small donation.

What moves the price:

- voting rewards, as the network accrues them, before anybody collects them;
- `addRewards`, at once.

Rentals do not move it. Their payments go to the rewards contract and to the operator, and
come into the price only if somebody puts them in with `addRewards`.

## Deposit

`mint(minShares, resource)` stakes the attached TRX for the resource named and issues TEP to the
caller in the same transaction. `mintFor(owner, minShares, resource)` issues them to another
account. A deposit is at least 1 TRX. It is priced before it is counted, so it leaves the price
where it was, but for rounding. If fewer than `minShares` would come out, the call is refused.

## Exit

An exit takes several steps, because the network returns stake only after a delay of its own
(`unfreezeDelayDays`, 14 days on mainnet in December 2026).

1. **`unmint(shares, minAssets)`** burns the TEP and records an exit: its owner and a fixed
   amount of TRX. From here on the exit earns nothing and loses nothing. It belongs to the open
   **group** (`openEpoch`).
2. **`unstake()`**, by anyone, seals the open group and unstakes what the exits need, first out
   of the free Energy stake, then out of the free Bandwidth stake. With a single free slot for
   unstaking only one of the two can be used: the one with more free stake, Energy where they are
   equal. What it lacks is left to the next round. Delegated stake has to come back from its leases
   first.
3. **`collectUnfrozen()`**, by anyone, takes back stake whose delay is over. `unstake()` does the
   same on its way.
4. Groups are **funded** in their order, each as a whole. All three of `unstake()`,
   `collectUnfrozen()` and `settleEpochs(max)` go on with it, 32 groups a call at most.
5. **`withdraw(id, assets)`**, by anyone, pays a funded exit, in parts or whole. The TRX go only
   to the owner recorded in it.

`unstake()` starts a new round once in `unstakeInterval()`: the network's delay divided by 16 and
rounded up to whole days, at least one day. The network allows 32 unstakings of an account at
a time, and a round can use two. A call that comes too early, or finds nothing to take, does not
move the time of the next round (`nextUnstakeAt`).

**Turning back.** `cancelUnmint(id, minShares)` gives the owner new TEP for the exit's amount at the
present price. It works only while the group is open. A group is sealed by an `unstake()` that takes
something, or by `settleEpochs` once the TRX in the pool cover every exit there is. Anyone may call
either, but neither seals a group for which the pool has nothing yet and has taken nothing.

**How long it takes.** There is no upper bound in the contract. An exit waits for free stake (no
lease ends later than 31 days from its last payment, and none is paid for more time or stake while
exits that are not fresh lack theirs), for the next round, for the network's delay, and
for the groups before its own. A small exit in a large group waits for the whole group.

**Contracts as holders.** A contract is paid like any owner. Its code runs when the TRX come, on the
Energy of whoever called `withdraw`, with no limit set by the pool: set a fee limit before you pay
out somebody else's exit. A contract that refuses TRX cannot be paid, and the owner of an exit cannot
be changed: such a contract should not call `unmint`.

### Fresh exits

A delegation signed before an exit was seen must not fail because of it. Blocks are counted in
windows of `exitWindow()` blocks (20 unless the administrator has set another length). An exit asked
for in the current window or the one before it is *fresh*. Fresh exits are left out of what a
delegation has to leave free and of what `unstake()` takes:

```text
unstakeNeeded = max(0, totalReserved - accountedLiquid - inFlight)
exitReserve   = max(0, totalReserved - accountedLiquid - inFlight - freshExits)
```

A group may be sealed with a fresh exit in it. The stake for that exit is then left to a later
round, the next one if it has the free stake and the slots, and the whole group waits for it.

## Leases

A lease is stake of the pool delegated to a receiver until a time. Each has a **name** of 32 bytes,
chosen by whoever makes the call. The contract does not interpret the name. A receiver may have
several leases side by side.

Two calls make or change one, and nothing else does:

- `setDelegationPaid(order, owner, toRewards)`: the lease bears the name of the order it is paid by;
- `setLeasePaid(order, lease, runsTo, owner, toRewards)`: the lease has a name of its own. One order
  can so extend the lease another made, and a new order can take the name of a lease that is over,
  which costs less Energy than a new name. `runsTo` is the end the caller takes the lease to have, 0
  where it holds nothing; the call is refused where that is not so. So a payment for more time never
  makes a new lease of one that was taken back, and a payment for a new lease never goes to one that is
  held.

The TRX sent with the call are the payment. In one transaction, which happens as a whole or not at
all, it

1. checks that the caller is the deposit account of `owner` ([below](#deposit-accounts)), that the
   deadline has not passed and that `nonce` is the number of payments made under this name so far;
2. sets the lease to the amount of stake and the end that the call names;
3. sends `toRewards` of the payment to the rewards contract and the rest to the operator.

The rules of a lease:

- the amount is in SUN of stake, not in units of Energy, and is at least 1 TRX;
- the end of a new lease is at most 30 days from the call, that of one that holds stake already at most 31;
- a lease can be raised and extended, but not reduced or shortened, and a payment that changes neither
  is refused;
- from its end on only `setLeasePaid` extends it, which names that end, and only until somebody ends it:
  the receiver has had its Energy all the time;
- its receiver and its resource are fixed as long as it holds stake: also after its end, until
  `endLease`;
- a name has at most 255 payments; the count goes on when the name is used again;
- a call must leave enough free stake for the exits that are not fresh:

```text
free Energy stake + free Bandwidth stake + the lease's present amount >= exitReserve + the new amount
```

The contract does not check the price: any payment above zero is taken. Nor does it see what the
customer signed. Both are the operator's business.

After the end anyone may call `endLease(lease)` or `endLeases(names)` and the stake comes back. The
names are in the `LeaseSet` events, so this does not depend on the operator. A lease that was ended
before is passed over, so who comes second does not fail; one that still runs refuses the whole call.
Leases of one receiver and resource that stand side by side in the list come back by one native
operation, which costs less. Nothing ends a lease by itself.

The events of a payment stand together in the transaction: `LeaseSet` with the name of the lease,
`DelegationPaid` with that of the order and, if rewards get a part, `RewardsPaid` with that of the
order. In `LeaseSet` and `LeaseEnded` the field `order` is the name of the lease.

The network adds rules of its own. A single delegation is at least 1 TRX, so a raise smaller than
that is refused. Resources cannot be delegated to a contract. And `freeStake` is the stake
that can be unstaked: when the pool's account carries used Energy, for instance brought back by an
ended lease, less than that can be delegated, and the call is refused as a whole.

### Deposit accounts

A customer pays from a deposit account of its own, whose address follows from the operator's public
deposit key and the customer's address:

```text
domain = keccak256("TEP deposit relation prototype v1")
t      = uint256(keccak256(abi.encode(domain, pool, owner))) mod n
D      = root public key + t * G          (secp256k1)
d      = root private key + t  mod n
```

`relatedDeposit(owner)` computes the address of `D`, so everybody can check that a deposit address
is the operator's. Things to know about it:

- The operator holds the keys of all deposit accounts. TRX sent there are in the operator's
  hands until a lease is paid with them.
- `t` is public. Whoever learns the private key of one deposit account can compute the root key,
  and with it every other one.
- With another root key every deposit address changes. Without a key paid delegations are
  switched off.

## Voting

The operator votes with the pool's stake for Super Representatives (`voteForSrs`). Rewards count in
the price from the moment the network accrues them. `collectVotingRewards()`, by anyone, brings them
to `accountedLiquid`; the operator's `claimVotingRewards(resource)` also stakes them again, but only
what is left above all that is owed to exits. There is no way to send them anywhere else.

Exits may be paid out of collected voting rewards. Returned stake that no exit needs any more
stays liquid: it counts in the price and pays later exits, but there is no call that stakes it again.

## Where each payment ends

| TRX | Where they go |
| --- | --- |
| `mint`, `mintFor` | Stake of the pool; TEP to the holder |
| `addRewards` with a value | Stake of the pool; no TEP, the price rises |
| A plain transfer to the pool | Surplus, until the operator classifies it |
| The payment of a lease | `toRewards` to the rewards contract, the rest to the operator |
| Voting rewards | The pool |
| Stake that has come back | Exits, in the order of their groups |

## Following the pool by its events

There is no list of holders or orders on the chain; they come from the events. The open exits can
be read by their numbers, `exitTickets(1)` to `exitTickets(nextExitId())`; one that was paid in
full or cancelled is empty there, and its history is in the events.
`Transfer` and `Approval` give balances and allowances. `Unminted`, `ExitCancelled`, `EpochSealed`,
`EpochReady` and `PrincipalWithdrawn` give the exits, `LeaseSet` and `LeaseEnded` the leases,
`DelegationPaid` and `RewardsPaid` the payments.
[event-state.mjs](../test/helpers/event-state.mjs) is a small reducer that restores the state from
them; the tests use it.

Events do not show everything. A plain transfer to the pool, the accrual of voting rewards and the
end of an unstaking delay happen without one and are read from the node.
