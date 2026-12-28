// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;
// UNIT TEST ONLY: a contract that takes no TRX.
contract RefusingReceiver {
    receive() external payable { revert("refused"); }
}
