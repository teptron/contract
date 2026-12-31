// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;
import "TronEnergyPool.sol";

// UNIT TEST ONLY. Seeds fixtures and mocks native reads; never deployed as production.
// Real stake/delegate/vote opcodes must still be tested on the private TVM node.
contract UnitPoolHarness is TronEnergyPool {
    uint256 private clock = 1_000_000;
    uint256 private days_ = 14;
    uint256 private slots_ = 32;
    uint256 private rewards_;
    // Fixture-only native lease tests. This selector is absent from production ABI.
    function testSetLease(bytes32 order,address receiver,uint128 amount,uint64 expiry,uint8 resource) external onlyOperator {
        _setLease(order,receiver,amount,expiry,resource,paidParts(order),false);
    }
    constructor(address a,address op) TronEnergyPool(a,op) {}
    function seedShares(address owner,uint256 shares,uint256 backing) external {
        balanceOf[owner]+=shares;totalSupply+=shares;nonLiquid+=backing;
        emit Transfer(address(0),owner,shares);
    }
    uint256 private height_ = 1_000;
    function setBlock(uint256 n) external { height_=n; }
    function _blockNumber() internal view override returns(uint256) { return height_; }
    function setClock(uint256 t) external { clock=t; }
    function setNetwork(uint256 d,uint256 s) external { days_=d;slots_=s; }
    function setVotingRewards(uint256 r) external { rewards_=r; }
    function seedCash(uint256 assets) external { accountedLiquid+=assets; }
    function intervalFor(uint256 d) external pure returns(uint256) { return _unstakeInterval(d); }
    function boundedSlots() external view returns(uint256) { return _boundedUnfreezeSlots(); }
    function _unstakeClock() internal view override returns(uint256) { return clock; }
    function _unfreezeDelayDays() internal view override returns(uint256) { return days_; }
    function _availableUnfreezeSlots() internal view override returns(uint256) { return slots_; }
    function _votingRewards() internal view override returns(uint256) { return rewards_; }
    function _collectUnfrozen() internal pure override returns(uint256) { return 0; }
    // The pool's stake as the network would keep it, per resource: what is free.
    // Delegating takes from it, taking a delegation back returns to it, an
    // unfreeze takes from it for good (the return is not played here).
    uint256[2] private free_;
    function setFreeStake(uint8 r,uint256 amount) external { free_[r]=amount; }
    function freeStake(uint8 r) public view override returns(uint256) {
        if(r>1)revert Invalid();
        return free_[r];
    }
    function _unfreeze(uint256 amount,uint8 r) internal override { free_[r]-=amount; }
    function _delegate(address,uint256 amount,uint8 r) internal override { free_[r]-=amount; }
    event TestUndelegated(address receiver,uint256 amount,uint8 resource);
    function _undelegate(address receiver,uint256 amount,uint8 r) internal override { free_[r]+=amount;emit TestUndelegated(receiver,amount,r); }
}
