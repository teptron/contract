// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

// Experimental admin-upgradeable entry point. Governance is intentionally absent.
// All pool state and native Stake 2.0 positions belong to this address.
contract TronEnergyPoolProxy {
    bytes32 private constant IMPLEMENTATION_SLOT =
        bytes32(uint256(keccak256("eip1967.proxy.implementation")) - 1);
    bytes32 private constant ADMIN_SLOT =
        bytes32(uint256(keccak256("eip1967.proxy.admin")) - 1);
    bytes32 private constant PENDING_ADMIN_SLOT =
        bytes32(uint256(keccak256("tep.proxy.pendingAdmin")) - 1);

    event ImplementationUpdated(address indexed implementation);
    event ProxyAdminTransferStarted(address indexed current,address indexed proposed);
    event ProxyAdminTransferred(address indexed previous,address indexed current);
    error ProxyUnauthorized();
    error InvalidImplementation();
    error InvalidProxyAdmin();

    modifier onlyProxyAdmin() {
        if(msg.sender!=proxyAdmin())revert ProxyUnauthorized();
        _;
    }

    constructor(address initialImplementation,address initialAdmin,address initialOperator) {
        if(initialAdmin==address(0)||initialAdmin==address(this))revert InvalidProxyAdmin();
        _writeAddress(ADMIN_SLOT,initialAdmin);
        emit ProxyAdminTransferred(address(0),initialAdmin);
        _setImplementation(initialImplementation);
        (bool ok,bytes memory result)=initialImplementation.delegatecall(
            abi.encodeWithSignature("initialize(address,address)",initialAdmin,initialOperator)
        );
        if(!ok)assembly { revert(add(result,32),mload(result)) }
    }

    function implementation() public view returns(address) { return _readAddress(IMPLEMENTATION_SLOT); }
    function proxyAdmin() public view returns(address) { return _readAddress(ADMIN_SLOT); }
    function pendingProxyAdmin() public view returns(address) { return _readAddress(PENDING_ADMIN_SLOT); }

    // Zero cancels; another address replaces an unclaimed proposal.
    // The existing administrator retains authority until the nominee accepts.
    function proposeProxyAdmin(address proposed) external onlyProxyAdmin {
        if(proposed==address(this))revert InvalidProxyAdmin();
        _writeAddress(PENDING_ADMIN_SLOT,proposed);
        emit ProxyAdminTransferStarted(msg.sender,proposed);
    }

    function acceptProxyAdmin() external {
        address proposed=pendingProxyAdmin();
        if(proposed==address(0)||msg.sender!=proposed)revert ProxyUnauthorized();
        address previous=proxyAdmin();
        _writeAddress(ADMIN_SLOT,proposed);
        _writeAddress(PENDING_ADMIN_SLOT,address(0));
        emit ProxyAdminTransferred(previous,proposed);
    }

    function setImplementation(address next) external onlyProxyAdmin { _setImplementation(next); }

    // Explicit TRC-20 selectors let bytecode-based wallets recognize this entry point.
    // Each wrapper terminates in the same delegatecall as fallback: no balances,
    // allowances or token business rules are copied into the proxy.
    //
    // Solidity forbids delegatecall in a view function. These proxy-ABI wrappers are
    // therefore nonpayable/non-view; use the implementation's canonical token ABI
    // for read-only calls. STATICCALL still propagates through delegatecall, allowing
    // getters while preventing writes in the implementation.
    function name() external returns(string memory) { _forward(); }
    function symbol() external returns(string memory) { _forward(); }
    function decimals() external returns(uint8) { _forward(); }
    function totalSupply() external returns(uint256) { _forward(); }
    function balanceOf(address) external returns(uint256) { _forward(); }
    function allowance(address,address) external returns(uint256) { _forward(); }
    function approve(address,uint256) external returns(bool) { _forward(); }
    function transfer(address,uint256) external returns(bool) { _forward(); }
    function transferFrom(address,address,uint256) external returns(bool) { _forward(); }

    // Truthful event metadata for bytecode-based token discovery and log consumers.
    // This live getter embeds the same topic that delegated ERC-20 transfers emit;
    // an event declaration alone has no runtime topic and emitting here would double it.
    function transferEventTopic() external pure returns(bytes32) {
        return keccak256("Transfer(address,address,uint256)");
    }

    function _setImplementation(address next) private {
        if(next==address(this)||next.code.length==0)revert InvalidImplementation();
        _writeAddress(IMPLEMENTATION_SLOT,next);
        emit ImplementationUpdated(next);
    }

    function _readAddress(bytes32 slot) private view returns(address value) {
        assembly { value := sload(slot) }
    }
    function _writeAddress(bytes32 slot,address value) private {
        assembly { sstore(slot,value) }
    }

    fallback() external payable { _forward(); }
    receive() external payable { _forward(); }

    function _forward() private {
        address target=implementation();
        assembly {
            calldatacopy(0,0,calldatasize())
            let ok := delegatecall(gas(),target,0,calldatasize(),0,0)
            returndatacopy(0,0,returndatasize())
            switch ok
            case 0 { revert(0,returndatasize()) }
            default { return(0,returndatasize()) }
        }
    }
}
