# Roles: who can do what

[README](../README.md) · [Architecture and money flow](ARCHITECTURE.md) ·
[Proxy, storage and token](PROXY.md) · [Rewards of holders](REWARDS.md)

There are three powers over the pool and two over the rewards contract. Each is one address. They
may be the same address or different ones, and handing over one does not hand over another.

| Role | Kept in | Handed over by |
| --- | --- | --- |
| Proxy administrator | the proxy, `proxyAdmin()` | `proposeProxyAdmin`, then `acceptProxyAdmin` by the new one |
| Pool administrator | the pool, `admin()` | `proposeAdmin`, then `acceptAdmin` by the new one |
| Pool operator | the pool, `operator()` | `setOperator` by the pool administrator, at once |
| Rewards administrator | `TepRewards`, `admin()` | `proposeAdmin`, then `acceptAdmin` by the new one |
| Rewards operator | `TepRewards`, `operator()` | `setOperator` by the rewards administrator, at once |

In the two-step ones the present holder keeps the role until the new one accepts. Proposing the
zero address takes a proposal back.

**No call has a delay, a vote or a second signature in the contracts.** Whoever wants those puts a
multi-signature account or a governance contract in the role.

## The proxy administrator can do anything

It calls `setImplementation(address)` and puts other code behind the pool's address at once. New
code can move all TRX, all stake and all balances. Every limit below holds only for the present
implementation, so it holds as far as the proxy administrator is trusted.

## The pool administrator

| Can | Call |
| --- | --- |
| Name the operator and its public deposit key | `setOperator(account, depositKey)` |
| Name the rewards contract, or take it away with zero | `setRewards(address)` |
| Set the length of the exit window, 20 to 120 blocks | `setExitWindow(blocks)` |
| Hand the role over | `proposeAdmin(address)` |

It cannot take TRX or TEP out of the pool, issue TEP, change an exit or a lease, stop deposits or
exits, or set a price. By naming an operator, itself included, it decides who has the operator's
powers. By naming a rewards contract it decides where the holders' part of rental payments goes.

## The pool operator

| Can | Call | Limit |
| --- | --- | --- |
| Vote with the pool's stake | `voteForSrs` | At most 30 Super Representatives; replaces the votes before |
| Stake collected voting rewards | `claimVotingRewards` | Only what exceeds all that is owed to exits |
| Send surplus to any address | `withdrawSurplus` | Only TRX that reached the pool by a plain transfer |
| Turn surplus into a deposit | `mintSurplusFor` | At the present price |
| Turn surplus into income of the pool | `addRewards(surplusAssets, resource)` | |
| Lease stake | `setDelegationPaid`, `setLeasePaid`, through the deposit accounts whose keys it holds | Must leave free what the exits need, but for the fresh ones; at most 30 days ahead, 31 for a lease that holds stake already |

The operator receives the part of every payment that it does not state for the rewards contract. That
part is its own choice in each call and may be zero. So is the price: a lease of the whole free
stake for 1 SUN passes the contract.

It cannot take staked TRX, collected voting rewards or what is owed to exits, change an exit's
amount or its owner, or issue TEP without TRX behind them.

What an operator that does nothing, or does harm, can lead to:

- It stops voting: the votes cast before stay and go on earning, but new stake is not voted with, and
  votes that unstaking takes away are not cast again.
- It stops leasing: no rental income. Exits do not need it: `unstake`, `collectUnfrozen`,
  `settleEpochs`, `withdraw`, `endLease` and `collectVotingRewards` are open to everybody.
- It leases everything free: exits wait for the leases to end. A lease can be extended only while the
  exits that are not fresh are covered.
- It keeps deposits of customers, since it holds their keys.

The administrator can replace it at once.

## The rewards administrator and operator

| Role | Can | Call |
| --- | --- | --- |
| Operator | Sign statements of what holders have been accrued | off the chain |
| Operator | Announce whose TEP earn nothing | `setExcluded(account, on)` |
| Administrator | Name another operator, which voids every earlier statement | `setOperator(address)` |
| Administrator | Void every earlier statement | `voidStatements()` |
| Administrator | Hand the role over | `proposeAdmin(address)` |

The rewards operator decides who gets the TRX of the rewards contract: a statement for any address,
up to what the contract holds, is paid. The contract limits it only by the sum: `accruedAll` in a
statement may not exceed all that ever came in. The administrator cannot take TRX out itself, but it
names the operator. The contract cannot be upgraded.

## Everybody

| Call | Who | What for |
| --- | --- | --- |
| `mint`, `mintFor` | Anyone | Deposit TRX |
| `addRewards(0, resource)` with a value | Anyone | Give TRX to the pool; no TEP are issued |
| `unmint` | A holder | Ask for an exit |
| `cancelUnmint` | The exit's owner | Turn back while the group is open |
| `unstake`, `collectUnfrozen`, `settleEpochs` | Anyone | Move the exits on |
| `withdraw` | Anyone | Pay a funded exit to its owner |
| `endLease`, `endLeases` | Anyone | Take back the stake of leases that have ended |
| `collectVotingRewards` | Anyone | Bring voting rewards into the pool |
| `transfer`, `approve`, `transferFrom` | Holders and those they allowed | TEP as a TRC-20 token |
| `TepRewards.fund` | Anyone | Add to the holders' rewards |
| `TepRewards.claim` | Anyone with a statement | Pay a holder; the TRX go to that holder only |
