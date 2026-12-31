# Rewards of TEP holders

[README](../README.md) · [Architecture and money flow](ARCHITECTURE.md) · [Roles](ROLES.md)

Voting rewards raise the price of TEP by themselves. This page is about the other income, the
payments of those who rent Energy. A part of each goes to the contract `TepRewards`, and holders take
their share from there in TRX.

Who is owed how much is **not** counted by a contract. It is counted off the chain, by the rule
below, from blocks that everybody can read; the rewards operator signs the result, and the contract
pays it. The contract does not check the rule.

## How TRX come in

- **From the pool.** `setDelegationPaid(order, owner, toRewards)` and `setLeasePaid` send `toRewards` of the payment to
  the contract named in the pool's `rewards`, and the rest to the operator. If either transfer fails, the
  whole call is undone. The operator names the amount in every call; the pool only checks that it is not
  more than the payment. While `rewards` is zero, `toRewards` must be zero too. After `DelegationPaid`,
  whose `fee` is the whole payment, the pool emits `RewardsPaid(order, rewards, amount)`.
- **From anyone**, by `fund()`, which emits `Funded(from, amount)`.

A plain transfer to `TepRewards` is accepted, but no event tells of it and the rule below does not count
it. No function sends it back.

## How TRX go out

`claim(holder, accrued, accruedAll, amount, expiry, v, r, s)` pays `amount` to `holder`. Anyone may
call it; the TRX go to the holder only. It needs a statement signed by the operator: "in all, `accrued`
has been accrued to `holder` and `accruedAll` to everyone".

```text
inner  = keccak256(abi.encode(keccak256("TEP rewards statement v1"),
                              address(this), epoch, holder, accrued, accruedAll, expiry))
digest = keccak256("\x19TRON Signed Message:\n32" ‖ inner)
```

`statementDigest(holder, accrued, accruedAll, expiry)` returns it for the present `epoch`. A claim is
paid if

- `expiry` has not passed and the signer is the present operator;
- `taken[holder] + amount <= accrued`. A statement tells the sum since the beginning, so it can be
  presented any number of times and never pays more than it says;
- `accruedAll <= balance + takenByAll`: no more can have been accrued than has come in. A mistake in the
  count that breaks this stops the claims instead of paying some holders with the TRX of others.

`Claimed(holder, amount, taken)` is emitted, with the holder's new total.

`setOperator` and `voidStatements`, both the administrator's, raise `epoch`, and with that every
statement signed before stops being valid. What holders have taken stays recorded.

## What the indexer accrues

The indexer is the program that reads the chain and does the count. A **snapshot** is taken at the
first final block whose time is at or after each boundary of the **period**. The period is a setting
of the count; a day from midnight UTC is the usual one.

**Payments of rentals** (`RewardsPaid`) belong to holders over the time of the rental, not at once. A
payment is divided into equal parts over the periods the lease has left at that moment. A period
begun counts as whole, the first is the one the payment's block is in, and what does not divide goes
with the first. Each part is shared when its period is over. So whoever buys TEP gets nothing of the
periods before, and whoever leaves nothing of those after. A payment that moves the end of a lease
is for the time it adds: it is divided over the periods from the end the lease had to the new one, or
from the present one where that end has passed.

**What was added with `fund()`** is shared as a whole at the next snapshot. The events of `TepRewards` count
from the moment the pool first names the contract with `setRewards`; what was added before that is not
counted.

At a snapshot the parts of the periods now over, together with what has been added since the
last one, are shared among the holders of the **previous** snapshot in proportion to their TEP there:

- the zero address, the pool itself and the accounts excluded at that previous snapshot take no part,
  and their TEP are not in the sum either;
- each share is rounded down. What is left over is carried to the next snapshot, and so is everything
  when nobody holds TEP;
- an exclusion works from the next snapshot on. What was accrued before it stays with the account.

[rewards-oracle.mjs](../test/helpers/rewards-oracle.mjs) is this rule as a program of its own. It
reads blocks and receipts from a TRON node, so the statements of an operator can be checked with it.

## Excluded accounts

`setExcluded(account, on)`, the operator's, announces that the TEP of an account earn nothing: those
of an exchange or a trading pool, for instance. The contract itself does nothing with the list.
`ExclusionSet` tells the count, and `excluded(account)` shows the present state. The exclusion concerns
these rewards alone; excluded TEP take part in the price as all others do.
