// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

// The rewards of TEP holders. TRX come in from the pool's paid delegations and
// from anyone; they go out only against a statement signed by the operator:
// "this much has been accrued to this holder in all". The contract keeps what
// each holder has taken and never pays past the statement, so a statement can
// be presented again and again. Who is owed what is counted off-chain from the
// chain's own history (docs/REWARDS.md); nothing here holds funds of the pool.
contract TepRewards {
    address public admin;
    address public pendingAdmin;
    // The signer of statements. One slot with the epoch: a claim reads both.
    address public operator;
    // Raised by the admin to void every statement signed before.
    uint64 public epoch;
    uint256 public takenByAll;
    mapping(address => uint256) public taken;
    // Whose TEP earn nothing. The contract does not use it: the event tells the
    // accounting, the mapping lets anyone read the list's present state.
    mapping(address => bool) public excluded;

    bytes32 private constant STATEMENT = keccak256("TEP rewards statement v1");

    event AdminTransferStarted(address indexed admin,address indexed proposed);
    event AdminTransferred(address indexed previous,address indexed current);
    event OperatorSet(address indexed previous,address indexed current,uint64 epoch);
    event StatementsVoided(uint64 epoch);
    event Funded(address indexed from,uint256 amount);
    event Claimed(address indexed holder,uint256 amount,uint256 taken);
    event ExclusionSet(address indexed account,bool excluded);

    error Invalid(); error Unauthorized(); error Expired(); error Overdrawn(); error Unbacked(); error Unavailable();
    modifier onlyAdmin() { if(msg.sender!=admin)revert Unauthorized(); _; }

    constructor(address initialAdmin,address initialOperator) {
        if(initialAdmin==address(0)||initialAdmin==address(this)||initialOperator==address(0)||initialOperator==address(this))revert Invalid();
        admin=initialAdmin;operator=initialOperator;epoch=1;
        emit AdminTransferred(address(0),initialAdmin);
        emit OperatorSet(address(0),initialOperator,1);
    }
    // The pool pays here in the same call as the delegation: nothing is done,
    // so that it costs the renter as little as a transfer to a wallet.
    receive() external payable {}
    // Anyone else adds rewards here, so that the accounting sees them.
    function fund() external payable {
        if(msg.value==0)revert Invalid();
        emit Funded(msg.sender,msg.value);
    }

    function proposeAdmin(address proposed) external onlyAdmin {
        if(proposed==address(this))revert Invalid();
        pendingAdmin=proposed;emit AdminTransferStarted(msg.sender,proposed);
    }
    function acceptAdmin() external {
        address proposed=pendingAdmin;
        if(proposed==address(0)||msg.sender!=proposed)revert Unauthorized();
        address previous=admin;admin=proposed;pendingAdmin=address(0);
        emit AdminTransferred(previous,proposed);
    }
    // A new signer; whatever the previous one signed is void from here on.
    function setOperator(address next) external onlyAdmin {
        if(next==address(0)||next==address(this))revert Invalid();
        address previous=operator;uint64 e=epoch+1;
        operator=next;epoch=e;
        emit OperatorSet(previous,next,e);
    }
    function voidStatements() external onlyAdmin {
        uint64 e=epoch+1;epoch=e;emit StatementsVoided(e);
    }
    function setExcluded(address account,bool on) external {
        if(msg.sender!=operator)revert Unauthorized();
        if(account==address(0)||excluded[account]==on)revert Invalid();
        excluded[account]=on;emit ExclusionSet(account,on);
    }

    function statementDigest(address holder,uint256 accrued,uint256 accruedAll,uint64 expiry) public view returns(bytes32) {
        return keccak256(abi.encodePacked("\x19TRON Signed Message:\n32",
            keccak256(abi.encode(STATEMENT,address(this),epoch,holder,accrued,accruedAll,expiry))));
    }
    // Anyone may bring a holder's statement; the TRX go to the holder only.
    function claim(address holder,uint256 accrued,uint256 accruedAll,uint256 amount,uint64 expiry,uint8 v,bytes32 r,bytes32 s) external {
        // Paid to itself the TRX would stay here and still count as taken.
        if(holder==address(0)||holder==address(this)||amount==0)revert Invalid();
        if(block.timestamp>expiry)revert Expired();
        address signer=ecrecover(statementDigest(holder,accrued,accruedAll,expiry),v,r,s);
        if(signer==address(0)||signer!=operator)revert Unauthorized();
        uint256 after_=taken[holder]+amount;
        if(after_>accrued)revert Overdrawn();
        uint256 all=takenByAll;
        // No more can have been accrued than has come in.
        if(accruedAll>address(this).balance+all)revert Unbacked();
        taken[holder]=after_;takenByAll=all+amount;
        emit Claimed(holder,amount,after_);
        (bool ok,)=payable(holder).call{value:amount}("");
        if(!ok)revert Unavailable();
    }
}
