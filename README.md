# Teptron contracts

The smart contracts of Teptron, an Energy pool on the TRON network. Holders put
TRX into the pool and get TEP, a TRC-20 token that is a share of it. The pool stakes the TRX (Stake
2.0), votes with the stake and leases the Energy it gives. Voting rewards raise the price of TEP; a part
of each rental payment goes to a rewards contract, from which holders take it in TRX.

| Contract | What it is |
| --- | --- |
| [TronEnergyPoolProxy](src/TronEnergyPoolProxy.sol) | The address of the pool: its TRX, its stake and all of its state |
| [TronEnergyPool](src/TronEnergyPool.sol) | The code behind the proxy: deposits, TEP, exits, staking, votes, leases |
| [TepRewards](src/TepRewards.sol) | The rewards of holders, paid out against statements signed by the operator |

## Before you rely on it

- **There has been no external audit.**
- The administrator of the proxy can replace the pool's code at once, and with it every rule described
  here. [Roles](docs/ROLES.md) says exactly who can do what.
- Prices of rentals, the division of each payment and the count of holders' rewards are decided off the
  chain by the operator. The contracts bound them, but do not prove them right.
- An exit takes time, with no upper bound in the contract: stake has to come back from its leases and
  then from the network. [How an exit goes](docs/ARCHITECTURE.md#exit).

## Documentation

| | |
| --- | --- |
| [Architecture and money flow](docs/ARCHITECTURE.md) | What the pool counts, the price of TEP, deposits, exits, leases, votes |
| [Roles](docs/ROLES.md) | What administrators, operators and everybody else can and cannot do |
| [Proxy, storage and token](docs/PROXY.md) | Upgrades, the storage layout, TEP as a TRC-20 token |
| [Rewards of holders](docs/REWARDS.md) | The rewards contract, its statements and the rule of the count |
| [Energy costs](docs/ENERGY.md) | What each call costs, as measured |

## Build

Node.js 20 or newer is needed.

```sh
npm ci
npm run build
```

The compiler is TRON's Solidity 0.8.20 with the optimizer at 200 runs, for the `paris` EVM version. The
first build downloads it to `~/.tronbox`. The result is `build/contracts.json`: the compiler's input and
output, with the ABI, bytecode and storage layout of each contract.

## Tests

```sh
npm test
```

builds the contracts and runs the unit tests, some seconds in all. They need no node, no network and no
keys. The compiled bytecode runs in an EVM in memory (EthereumJS), the pool behind its proxy.

That EVM has none of TRON's own operations: staking, delegation, votes, unstaking. For the pool's tests a
[harness](test/fixtures/UnitPoolHarness.sol) stands in for some of them, and one that is not replaced
fails the test. So these tests cover the pool's own rules, not the network's, and their gas is not
TRON's Energy. To run the contracts with real staking there is
[memnode](https://github.com/teptron/node/tree/main/memnode), a TRON chain in memory.

| Test | What it is about |
| --- | --- |
| [pool](test/unit/pool.test.mjs) | Roles, token, price, exits, the exit window, unstaking, payments, storage layout |
| [proxy-token](test/unit/proxy-token.test.mjs) | The token functions of the proxy |
| [rewards](test/unit/rewards.test.mjs) | Statements, claims and refusals of `TepRewards` |
| [event-state](test/unit/event-state.test.mjs) | The state of a pool restored from its events |
| [rewards-oracle](test/unit/rewards-oracle.test.mjs) | The rule by which holders' rewards are counted |

## Deployment

There is no deployment script here; any tool that deploys TRON contracts will do. The order is:

1. `TronEnergyPool(admin, operator)`, the implementation. Its constructor closes its own storage, so
   nobody can initialize it later.
2. `TronEnergyPoolProxy(implementation, admin, operator)`. It initializes the pool in the same
   transaction. **This address is the pool and the token.** `admin` becomes the administrator of both the
   proxy and the pool; the two roles are handed over separately.
3. `TepRewards(admin, operator)`. Here `operator` is the account that signs statements.
4. `setRewards(address)` on the pool, by the administrator, with the address of `TepRewards`.
5. `setOperator(operator, depositKey)` on the pool, by the administrator. The key is the compressed public
   key (33 bytes) from which the [deposit accounts](docs/ARCHITECTURE.md#deposit-accounts) follow. Until it
   is set no lease can be paid.
6. If 20 blocks are not the right length, `setExitWindow(blocks)`.

Call the pool at the proxy's address with the ABI of `TronEnergyPool`. An address must not be the
contract's own or zero in any of the constructors. The share of Energy that callers pay is a setting of
the deployment, not of the contracts.

## License

[MIT](LICENSE)
