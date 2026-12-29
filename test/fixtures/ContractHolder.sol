// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;
interface IExits {
function unmint(uint128 shares,uint128 minAssets) external returns(uint256);
function withdraw(uint256 id,uint128 assets) external;
}
// TEST ONLY: a contract that holds TEP and keeps its own books of the TRX it is
// paid, which takes far more than 2,300 Energy. Told to, it asks the pool for more
// from within the payment.
contract ContractHolder {
uint256 public received;
uint256 public payments;
bool public refused;
uint256 private exit_;
uint128 private more_;
function leave(address pool,uint128 shares) external returns(uint256) { return IExits(pool).unmint(shares,0); }
function askWithin(uint256 id,uint128 assets) external { exit_=id;more_=assets; }
receive() external payable {
    received+=msg.value;++payments;
    uint128 more=more_;
    if(more==0)return;
    more_=0;
    try IExits(msg.sender).withdraw(exit_,more) {} catch { refused=true; }
}
}
