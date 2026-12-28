// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

// UNIT TEST ONLY. No production storage or business rules; never installed.
contract ProxyTokenForwardingProbe {
    function initialize(address,address) external {}
    fallback() external payable {
        bytes memory data=abi.encode(msg.sender,address(this),msg.value,msg.data);
        // A valid token selector with a trailing ff exercises exact revert bubbling.
        bool fail=msg.data.length>0&&msg.data[msg.data.length-1]==bytes1(0xff);
        assembly {
            switch fail
            case 1 { revert(add(data,32),mload(data)) }
            default { return(add(data,32),mload(data)) }
        }
    }
}
