// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

// Experimental TRON Stake 2.0 vault and TRC-20 shares; direct or via proxy.
// Rent pricing and distribution of rent income are deliberately off-chain.
contract TronEnergyPool {
    string public constant name = "Tron Energy Pool";
    string public constant symbol = "TEP";
    uint8 public constant decimals = 18;
    // The latest end of a new lease and of one that runs, each from the call.
    uint256 public constant MAX_LEASE = 30 days;
    uint256 public constant MAX_RUNNING_LEASE = 31 days;
    uint256 public constant MAX_EXIT_GROUPS = 32;
    uint256 private constant VS = 1e12;
    uint256 private constant MIN_STAKE = 1e6;
    // The protocol allows 32 native unstakes; one cycle can use both resources.
    uint256 private constant NATIVE_UNSTAKE_LIMIT = 32;
    uint256 private constant UNSTAKE_CYCLES = NATIVE_UNSTAKE_LIMIT / 2;
    uint256 private constant FALLBACK_UNSTAKE_DAYS = 14;

    address public admin;
    address public pendingAdmin;
    uint256 public totalSupply;
    // Recognized cash excludes every unassigned direct transfer.
    uint256 public accountedLiquid;
    // Own staked, delegated and not-yet-returned unfreezing principal.
    uint256 public nonLiquid;
    uint256 public inFlight;
    uint256 public nextUnstakeAt;
    uint256 public totalReserved;
    uint256 public readyLiabilities;
    uint256 public votingRewardLiquid;
    uint256 public nextExitId;
    uint256 public openEpoch;
    uint256 public settleCursor;

    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    // `madeAt` is the block the exit was asked for in: while that block is in the
    // current or the previous exit window, the exit does not yet bound delegation.
    struct ExitTicket { address owner; uint128 assets; uint64 epoch; uint64 madeAt; }
    mapping(uint256 => ExitTicket) public exitTickets;
    // What is still owed to each epoch. A sealed epoch is funded in full before any of
    // its tickets can withdraw. No holder/ticket scan is needed to service a global
    // native unstake. Epochs are sealed and funded in their order, so openEpoch and
    // settleCursor say which are (exitEpochs); nothing is written for it per epoch.
    mapping(uint256 => uint256) private exitOutstanding;

    address public operator;
    uint64 public operatorEpoch;
    bytes public operatorDepositKey; // compressed secp256k1 deposit root (33); prototype relation v1
    // Not used any more; the slot stays, for the variables after it keep theirs.
    bool private unused19;
    // `order` names what the payer signed (the hash of the standing grant or of the
    // single request). The contract does not interpret it: it only carries the name
    // into the payment record, so every fill of one order can be found by it.
    struct PaidOrder { address receiver; uint128 amount; uint64 expiry; uint8 resource; uint256 nonce; uint256 deadline; bytes32 order; }
    // What one lease holds delegated to its receiver, under the lease's name: the
    // order's own, or another the payment gives (setLeasePaid). The native ledger
    // keeps one sum per receiver and cannot tell leases apart, so a receiver with
    // several of them needs each recorded: its own amount and its own end. One
    // word, so that a lease costs one storage slot:
    // receiver (160 bits) | amount in sun (55) | paid parts (8) | resource (1) |
    // expiry in seconds (32).
    // Ending a lease clears the amount only; the word stays, and a later lease under
    // the same name, of whichever order and receiver, is written over it for less than
    // a new word costs. The count of paid parts belongs to the name: it only grows, a
    // payment names the count it follows, and so the payments of one name go in their
    // order while names — those of one deposit too — are not linked to one another.
    // No amount reaches past its 55 bits: 2^55 sun is 36 thousand million TRX.
    mapping(bytes32 => uint256) private leaseWord;
    // Where the holders' part of a paid delegation goes (docs/REWARDS.md). How
    // much of a payment that is, the operator states in each call.
    address public rewards;
    // An exit asked for a moment ago must not fail a delegation the operator
    // signed before it could see that exit. Blocks are counted in windows; the
    // exits asked for in the current window and in the one before it are "fresh"
    // and are left out of what a delegation must leave free. So an exit starts to
    // bound delegation one to two windows after it was asked for, and the operator,
    // who plans by the whole need (unstakeNeeded), has long seen it by then.
    // The unstake leaves them out as well: the free stake a delegation on its way
    // counted on is not taken from under it by anyone's call of unstake().
    // One word: window length in blocks (8 bits; 0 means the shortest) | block the
    // length was set at (56) | number of the window the sums are of (64) | exits
    // of that window in sun (64) | exits of the window before it (64).
    uint256 private exitWindows;
    uint256 public constant EXIT_WINDOW_MIN = 20;
    uint256 public constant EXIT_WINDOW_MAX = 120;
    uint256 private constant WORD64 = (1 << 64) - 1;
    uint256 private constant LEASE_AMOUNT = (1 << 55) - 1;
    uint256 private constant LEASE_PARTS = 255;
    uint256 private constant LEASE_PARTS_AT = 215;
    uint256 private constant KEY_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141;
    bytes32 private constant KEY_DOMAIN = keccak256("TEP deposit relation prototype v1");

    event OperatorChanged(address indexed previous,address indexed current,uint64 epoch,bytes depositKey);
    event AdminTransferStarted(address indexed admin,address indexed proposed);
    event AdminTransferred(address indexed previous,address indexed current);
    event Transfer(address indexed from,address indexed to,uint256 value);
    event Approval(address indexed owner,address indexed spender,uint256 value);
    event Minted(address indexed owner,uint256 assets,uint256 shares);
    event RewardsContractSet(address indexed previous,address indexed current);
    event RewardsPaid(bytes32 indexed order,address indexed rewards,uint256 amount);
    event RewardsAdded(uint256 assets,uint8 resource);
    event SurplusWithdrawn(address indexed recipient,uint256 assets);
    event VotingRewardsCollected(uint256 assets);
    event Staked(uint8 resource,uint256 assets);
    event VotesSet(address[] srs,uint256[] counts);
    event Unminted(uint256 indexed id,address indexed owner,uint256 shares,uint256 assets,uint256 epoch);
    event ExitCancelled(uint256 indexed id,address indexed owner,uint256 assets);
    event ExitWindowSet(uint256 blocks);
    event EpochSealed(uint256 indexed epoch,uint256 assets);
    event EpochReady(uint256 indexed epoch,uint256 assets);
    event UnstakeStarted(uint8 resource,uint256 assets,uint256 nextUnstakeAt);
    event NativeReturned(uint256 assets);
    event PrincipalWithdrawn(uint256 indexed id,address indexed owner,uint256 assets);
    // `order` of these two is the lease's name: the order's own, unless setLeasePaid gave another.
    event LeaseSet(bytes32 indexed order,address indexed receiver,uint8 resource,uint128 amount,uint64 expiry);
    event LeaseEnded(bytes32 indexed order,address indexed receiver,uint8 resource,uint128 amount);
    event DelegationPaid(address indexed deposit,address indexed operator,uint256 nonce,uint256 fee,bytes32 indexed order);

    error Invalid(); error Unauthorized(); error Unavailable(); error Slippage(); error Locked();
    modifier onlyOperator() { if(msg.sender!=operator)revert Unauthorized(); _; }
    modifier onlyAdmin() { if(msg.sender!=admin)revert Unauthorized(); _; }

    constructor(address initialAdmin,address initialOperator) { _initialize(initialAdmin,initialOperator); }
    // Proxy construction calls this atomically. A nonzero admin is permanent,
    // so initialized direct deployments and proxies cannot be initialized again.
    function initialize(address initialAdmin,address initialOperator) external {
        if(admin!=address(0))revert Invalid();
        _initialize(initialAdmin,initialOperator);
    }
    function _initialize(address initialAdmin,address initialOperator) private {
        if(initialAdmin==address(0)||initialAdmin==address(this)||initialOperator==address(0)||initialOperator==address(this))revert Invalid();
        admin=initialAdmin;operator=initialOperator;operatorEpoch=1;
        openEpoch=1;settleCursor=1;
        emit AdminTransferred(address(0),initialAdmin);
        emit OperatorChanged(address(0),initialOperator,1,operatorDepositKey);
    }
    receive() external payable {}

    function setOperator(address account,bytes calldata depositKey) external onlyAdmin {
        if(account==address(0)||account==address(this))revert Invalid();
        if(depositKey.length!=0){
            if(depositKey.length!=33||(uint8(depositKey[0])!=2&&uint8(depositKey[0])!=3))revert Invalid();
            bytes32 x; assembly { x:=calldataload(add(depositKey.offset,1)) }
            if(uint256(x)==0||uint256(x)>=KEY_N||ecrecover(bytes32(0),uint8(depositKey[0])+25,x,x)==address(0))revert Invalid();
        }
        address previous=operator;
        operator=account;operatorDepositKey=depositKey;++operatorEpoch;
        emit OperatorChanged(previous,account,operatorEpoch,depositKey);
    }
    // Zero: paid delegations give nothing to holders' rewards until it is set again.
    function setRewards(address next) external onlyAdmin {
        if(next==address(this))revert Invalid();
        address previous=rewards;rewards=next;
        emit RewardsContractSet(previous,next);
    }
    // Passing zero cancels a pending transfer. Existing operators do not change.
    function proposeAdmin(address proposed) external onlyAdmin {
        if(proposed==address(this))revert Invalid();
        pendingAdmin=proposed;emit AdminTransferStarted(admin,proposed);
    }
    function acceptAdmin() external {
        if(msg.sender!=pendingAdmin)revert Unauthorized();
        address previous=admin;admin=msg.sender;pendingAdmin=address(0);
        emit AdminTransferred(previous,msg.sender);
    }

    function unclaimedVotingRewards() public view returns(uint256) { return _votingRewards(); }
    function grossAssets() public view returns(uint256) { return accountedLiquid+nonLiquid+_votingRewards(); }
    function totalAssets() public view returns(uint256) { return grossAssets()-totalReserved; }
    function surplusBalance() public view virtual returns(uint256) { return address(this).balance-accountedLiquid; }
    function previewMint(uint256 assets) public view returns(uint256) { return assets*(totalSupply+VS)/(totalAssets()+1); }
    function previewUnmint(uint256 shares) public view returns(uint256) { return shares*(totalAssets()+1)/(totalSupply+VS); }
    function unstakeNeeded() public view returns(uint256) {
        uint256 covered=accountedLiquid+inFlight;
        return totalReserved>covered?totalReserved-covered:0;
    }
    function exitWindow() public view returns(uint256 blocks) {
        blocks=exitWindows&0xff;
        if(blocks==0)blocks=EXIT_WINDOW_MIN;
    }
    // The exits counted as fresh under the old length bound delegation at once:
    // a change of the length can only make the pool more careful. It moves no
    // funds and no record of anyone's. The new length is said by an event, for
    // the indexer, which follows the pool's events; until the first one the
    // length is the shortest.
    function setExitWindow(uint256 blocks) external onlyAdmin {
        if(blocks<EXIT_WINDOW_MIN||blocks>EXIT_WINDOW_MAX)revert Invalid();
        uint256 height=_blockNumber();
        exitWindows=blocks|(height<<8)|((height/blocks)<<64);
        emit ExitWindowSet(blocks);
    }
    function _blockNumber() internal view virtual returns(uint256) { return block.number; }
    // The window this block is in, with the fresh exits of it and of the one before.
    function _freshExits() private view returns(uint256 number,uint256 current,uint256 previous) {
        uint256 word=exitWindows;
        number=_blockNumber()/exitWindow();
        uint256 stored=(word>>64)&WORD64;
        if(number==stored){current=(word>>128)&WORD64;previous=word>>192;}
        else if(number==stored+1)previous=(word>>128)&WORD64;
    }
    function _saveFreshExits(uint256 number,uint256 current,uint256 previous) private {
        exitWindows=(exitWindows&WORD64)|(number<<64)|(current<<128)|(previous<<192);
    }
    // A sum that would not fit counts as less fresh, never as more.
    function _addFreshExit(uint256 assets) private {
        (uint256 number,uint256 current,uint256 previous)=_freshExits();
        current+=assets;
        _saveFreshExits(number,current>WORD64?WORD64:current,previous);
    }
    // An exit that is cancelled or paid while fresh leaves its window's sum. This
    // never refuses: it must not be able to hold up a payout.
    function _removeFreshExit(uint256 madeAt,uint256 assets) private {
        if(madeAt<((exitWindows>>8)&((1<<56)-1)))return;
        (uint256 number,uint256 current,uint256 previous)=_freshExits();
        uint256 window=madeAt/exitWindow();
        if(window==number)current=current>assets?current-assets:0;
        else if(window+1==number)previous=previous>assets?previous-assets:0;
        else return;
        _saveFreshExits(number,current,previous);
    }
    function freshExits() public view returns(uint256) {
        (,uint256 current,uint256 previous)=_freshExits();
        return current+previous;
    }
    // What a delegation must leave free for the exits, and what an unstake takes
    // for them: the whole need less the fresh exits.
    function exitReserve() public view returns(uint256) {
        uint256 covered=accountedLiquid+inFlight+freshExits();
        return totalReserved>covered?totalReserved-covered:0;
    }
    function freeStake(uint8 r) public view virtual returns(uint256) {
        if(r>1)revert Invalid();
        return payable(address(this)).unfreezableBalanceV2(r);
    }
    // The need, the free stake of both resources and the fresh exits read in one
    // call, so of one state: whoever plans deliveries and unstakes by them reads
    // them together.
    function stakeState() external view returns(uint256 needed,uint256 energy,uint256 bandwidth,uint256 fresh) {
        needed=unstakeNeeded();energy=freeStake(1);bandwidth=freeStake(0);fresh=freshExits();
    }
    // An exit group: what it is still owed, whether it takes no more exits, and
    // whether its exits can be paid. All three are nothing for a group owed nothing.
    function exitEpochs(uint256 epoch) external view returns(uint256 outstanding,bool isSealed,bool ready) {
        outstanding=exitOutstanding[epoch];
        if(outstanding>0){isSealed=epoch<openEpoch;ready=epoch<settleCursor;}
    }
    // The network's own operations on the stake, each in one place.
    function _unfreeze(uint256 amount,uint8 r) internal virtual { unfreezebalancev2(amount,r); }
    function _delegate(address receiver,uint256 amount,uint8 r) internal virtual { payable(receiver).delegateResource(amount,r); }
    function _undelegate(address receiver,uint256 amount,uint8 r) internal virtual { payable(receiver).unDelegateResource(amount,r); }

    function mint(uint256 minShares,uint8 r) external payable returns(uint256) { return _deposit(msg.sender,msg.value,minShares,r); }
    function mintFor(address owner,uint256 minShares,uint8 r) external payable returns(uint256) { return _deposit(owner,msg.value,minShares,r); }
    function mintSurplusFor(address owner,uint128 assets,uint256 minShares,uint8 r) external onlyOperator returns(uint256) {
        if(assets>surplusBalance())revert Unavailable();
        return _deposit(owner,assets,minShares,r);
    }
    // Returns the TEP issued.
    function _deposit(address owner,uint256 assets,uint256 minShares,uint8 r) private returns(uint256 shares) {
        if(owner==address(0)||owner==address(this)||r>1||assets<MIN_STAKE)revert Invalid();
        // Incoming TRX is not recognized until after pricing against old NAV.
        shares=previewMint(assets);
        if(shares==0||shares<minShares||shares>type(uint128).max)revert Slippage();
        _mint(owner,shares);emit Minted(owner,assets,shares);
        // Only this operation's new/classified funds are frozen. Old cash stays.
        nonLiquid+=assets;freezebalancev2(assets,r);emit Staked(r,assets);
    }
    // Anyone may add TRX to the pool: it is staked and no shares are issued.
    // Only the operator classifies an unassigned transfer as pool income.
    function addRewards(uint128 surplusAssets,uint8 r) external payable {
        if(surplusAssets>0&&msg.sender!=operator)revert Unauthorized();
        if(r>1||surplusAssets>surplusBalance()-msg.value)revert Invalid();
        uint256 assets=msg.value+surplusAssets;
        if(assets<MIN_STAKE)revert Invalid();
        nonLiquid+=assets;freezebalancev2(assets,r);
        emit RewardsAdded(assets,r);emit Staked(r,assets);
    }
    function withdrawSurplus(address recipient,uint128 assets) external onlyOperator {
        if(recipient==address(0)||recipient==address(this)||assets==0)revert Invalid();
        if(assets>surplusBalance())revert Unavailable();
        emit SurplusWithdrawn(recipient,assets);
        (bool ok,)=payable(recipient).call{value:assets}("");
        if(!ok)revert Unavailable();
    }

    // Anyone can move earned native rewards into recognized pool cash.
    // There is no recipient parameter or operator reward withdrawal.
    function collectVotingRewards() external returns(uint256) { return _collectVotingRewards(); }
    function claimVotingRewards(uint8 r) external onlyOperator returns(uint256 collected,uint256 staked) {
        if(r>1)revert Invalid();
        collected=_receiveVotingRewards();
        uint256 liquid=accountedLiquid+collected;uint256 tracked=votingRewardLiquid+collected;
        // Every exit has priority over compounding. Sub-1-TRX dust stays liquid.
        uint256 free=liquid>totalReserved?liquid-totalReserved:0;
        staked=free<tracked?free:tracked;
        if(staked<MIN_STAKE)staked=0;
        // What is staked at once never lay in the books: they are written for the difference.
        if(staked!=collected){accountedLiquid=liquid-staked;votingRewardLiquid=tracked-staked;}
        if(staked==0)return(collected,0);
        nonLiquid+=staked;freezebalancev2(staked,r);emit Staked(r,staked);
    }
    function voteForSrs(address[] calldata srs,uint256[] calldata counts) external onlyOperator {
        if(srs.length!=counts.length||srs.length>30)revert Invalid();
        vote(srs,counts);emit VotesSet(srs,counts);
    }

    function unmint(uint128 shares,uint128 minAssets) external returns(uint256 id) {
        if(shares==0||shares>balanceOf[msg.sender])revert Invalid();
        uint256 assets=previewUnmint(shares);
        if(assets==0||assets<minAssets||assets>type(uint128).max||openEpoch>type(uint64).max)revert Slippage();
        _burn(msg.sender,shares);totalReserved+=assets;
        exitOutstanding[openEpoch]+=assets;
        id=++nextExitId;
        exitTickets[id]=ExitTicket(msg.sender,uint128(assets),uint64(openEpoch),uint64(_blockNumber()));
        _addFreshExit(assets);
        emit Unminted(id,msg.sender,shares,assets,openEpoch);
    }
    // An exit can be turned back only while nothing has been unstaked for it:
    // its group is still open. It becomes a mint at the current price, in the
    // same transaction. Once the group is sealed the exit runs
    // to its payout; there is no deferred cancellation.
    function cancelUnmint(uint256 id,uint256 minShares) external {
        ExitTicket memory t=exitTickets[id];
        if(t.owner!=msg.sender||t.assets==0)revert Unauthorized();
        if(t.epoch<openEpoch)revert Unavailable();
        uint256 shares=previewMint(t.assets);
        if(shares==0||shares<minShares||shares>type(uint128).max)revert Slippage();
        exitOutstanding[t.epoch]-=t.assets;
        totalReserved-=t.assets;delete exitTickets[id];
        _removeFreshExit(t.madeAt,t.assets);
        _mint(t.owner,shares);emit Minted(t.owner,t.assets,shares);
        emit ExitCancelled(id,t.owner,t.assets);
    }
    // Whole-day cadence: ceil(network delay / 16 cycles), never zero.
    function unstakeInterval() public view virtual returns(uint256) {
        return _unstakeInterval(_unfreezeDelayDays());
    }
    function _unstakeInterval(uint256 days_) internal pure returns(uint256) {
        // A zero or unrepresentable native response must not disable exits.
        if(days_==0||days_>type(uint256).max/1 days)days_=FALLBACK_UNSTAKE_DAYS;
        uint256 periods=days_/UNSTAKE_CYCLES;
        if(days_%UNSTAKE_CYCLES!=0)++periods;
        return periods*1 days;
    }
    // Global, maximal and permissionless. A cycle services both resources.
    // Early/empty/full-slot calls can collect principal but never move the timer.
    function unstake() external returns(uint256 amount) {
        _collectUnfrozen();
        amount=_unstakeAvailable();
        _settleEpochs(MAX_EXIT_GROUPS);
    }
    // An exit still fresh is not unstaked for: a delegation signed before the
    // operator could see it passes the reserve check (exitReserve) and must find
    // its stake free. With nothing but fresh exits the call takes nothing and
    // the timer stands. A group sealed here with a fresh exit in it is funded for
    // that exit by the next cycle; the keeper therefore waits, for two windows at
    // most, until none is fresh.
    function _unstakeAvailable() private returns(uint256 amount) {
        uint256 needed=exitReserve();uint256 clock=_unstakeClock();
        if(needed==0||clock<nextUnstakeAt)return 0;
        uint256 slots=_boundedUnfreezeSlots();
        if(slots==0)return 0;
        uint256 energy=freeStake(1);uint256 bandwidth=freeStake(0);
        // With one slot, recover the largest possible amount in one operation.
        if(slots==1){if(bandwidth>energy)energy=0;else bandwidth=0;}
        if(energy>needed)energy=needed;
        if(bandwidth>needed-energy)bandwidth=needed-energy;
        amount=energy+bandwidth;
        if(amount==0)return 0;
        _sealOpenEpoch();
        nextUnstakeAt=clock+unstakeInterval();inFlight+=amount;
        if(energy>0)_startUnstake(energy,1);
        if(bandwidth>0)_startUnstake(bandwidth,0);
    }
    function _startUnstake(uint256 amount,uint8 r) private {
        uint256 beforeBalance=address(this).balance;
        _unfreeze(amount,r);
        _creditReturn(address(this).balance-beforeBalance);
        emit UnstakeStarted(r,amount,nextUnstakeAt);
    }
    function _unstakeClock() internal view virtual returns(uint256) { return block.timestamp; }
    function _unfreezeDelayDays() internal view virtual returns(uint256) { return chain.unfreezeDelayDays; }
    function _availableUnfreezeSlots() internal view virtual returns(uint256) {
        return payable(address(this)).availableUnfreezeV2Size();
    }
    function _boundedUnfreezeSlots() internal view returns(uint256) {
        uint256 slots=_availableUnfreezeSlots();
        return slots>NATIVE_UNSTAKE_LIMIT?NATIVE_UNSTAKE_LIMIT:slots;
    }
    function collectUnfrozen() external returns(uint256 amount) {
        amount=_collectUnfrozen();
        _settleEpochs(MAX_EXIT_GROUPS);
    }
    // Anyone may call this, so it seals the open group only once the cash covers every
    // exit there is: nothing has to be unstaked for the group then. Sealed sooner, its
    // owners would lose the right to turn back and get nothing for it.
    function settleEpochs(uint8 maxEpochs) external returns(uint256 processed) {
        if(maxEpochs==0||maxEpochs>MAX_EXIT_GROUPS)revert Invalid();
        _collectUnfrozen();
        if(accountedLiquid>=totalReserved)_sealOpenEpoch();
        return _settleEpochs(maxEpochs);
    }
    // Advance only through unfunded groups; fully funded sleeping owners are skipped.
    function _settleEpochs(uint256 maxEpochs) private returns(uint256 processed) {
        uint256 ready=readyLiabilities;
        uint256 cash=accountedLiquid-ready;
        uint256 cursor=settleCursor;
        while(processed<maxEpochs&&cursor<openEpoch){
            uint256 due=exitOutstanding[cursor];
            if(due>cash)break;
            cash-=due;ready+=due;
            emit EpochReady(cursor,due);++cursor;++processed;
        }
        if(processed>0){readyLiabilities=ready;settleCursor=cursor;}
    }
    // Any caller can pay a funded ticket, always to its recorded owner. An owner that is
    // a contract runs its own code when it is paid, on the caller's Energy and without a
    // bound of ours; by then everything is written, so a call from there finds the exit
    // as it is after this payment.
    function withdraw(uint256 id,uint128 assets) external {
        ExitTicket storage t=exitTickets[id];
        if(t.owner==address(0)||assets==0||assets>t.assets)revert Invalid();
        if(t.epoch>=settleCursor)revert Unavailable();
        address owner=t.owner;
        _removeFreshExit(t.madeAt,assets);
        exitOutstanding[t.epoch]-=assets;
        readyLiabilities-=assets;totalReserved-=assets;accountedLiquid-=assets;
        // Cash is fungible: spending it consumes tracked reward cash first.
        uint256 tracked=votingRewardLiquid;
        if(tracked>0)votingRewardLiquid=tracked>assets?tracked-assets:0;
        if(assets==t.assets)delete exitTickets[id];else t.assets-=assets;
        emit PrincipalWithdrawn(id,owner,assets);
        (bool ok,)=payable(owner).call{value:assets}("");
        if(!ok)revert Unavailable();
    }
    function _sealOpenEpoch() private {
        uint256 epoch=openEpoch;uint256 due=exitOutstanding[epoch];
        if(due==0)return;
        emit EpochSealed(epoch,due);openEpoch=epoch+1;
    }

    // Prototype public derivation: D = root + hash(domain, pool, owner) * G.
    // Owner is a public derivation label; the indexer establishes first-funding
    // ownership. This check authorizes the deposit EOA, not the customer's request.
    function relatedDeposit(address owner) public view returns(address) {
        if(owner==address(0)||operatorDepositKey.length!=33)revert Invalid();
        bytes memory key=operatorDepositKey;
        bytes32 x; assembly { x:=mload(add(key,33)) }
        uint256 t=uint256(keccak256(abi.encode(KEY_DOMAIN,address(this),owner)))%KEY_N;
        if(t==0)revert Invalid();
        uint256 z=mulmod(t,uint256(x),KEY_N);
        address child=ecrecover(bytes32(z==0?0:KEY_N-z),uint8(key[0])+25,x,x);
        if(child==address(0))revert Invalid();
        return child;
    }
    // The production delegation entry points: related deposit EOA + value.
    // A revert undoes payment, lease and native delegation together.
    // `toRewards` of the payment goes to the rewards contract, the rest to the operator.
    // The payments of one lease go in their order: `order.nonce` is the number of
    // payments made under its name before, and one that names another number is refused.
    // The number lives in the lease's own word, which this call reads and
    // writes anyway, so it costs no slot. Leases are not linked to one another,
    // those of one deposit neither: any number of them may be paid in one block.
    // No guard against a call from within: the caller must be a deposit account, which
    // has a key and no code, and the lease stands written before anything is sent.
    function setDelegationPaid(PaidOrder calldata order,address owner,uint256 toRewards) external payable {
        _payLease(order,order.order,owner,toRewards,false);
    }
    // The same for a lease under another name than the order's. `runsTo` is the end the
    // caller takes the lease to have now, 0 where it holds nothing. So a payment for
    // more time never makes a new lease of one that was taken back, and a payment for a new
    // lease never goes to one that is held.
    // The logs of either call are LeaseSet (the lease), DelegationPaid (the order) and,
    // if rewards get a part, RewardsPaid (the order), with nothing between them.
    function setLeasePaid(PaidOrder calldata order,bytes32 lease,uint64 runsTo,address owner,uint256 toRewards) external payable {
        if(order.order==bytes32(0))revert Invalid();
        (,,uint128 held,uint64 end)=leases(lease);
        if(runsTo!=(held>0?end:0))revert Locked();
        _payLease(order,lease,owner,toRewards,runsTo>0);
    }
    function _payLease(PaidOrder calldata order,bytes32 lease,address owner,uint256 toRewards,bool endNamed) private {
        if(msg.value==0||toRewards>msg.value||block.timestamp>order.deadline)revert Invalid();
        if(msg.sender!=relatedDeposit(owner))revert Unauthorized();
        _setLease(lease,order.receiver,order.amount,order.expiry,order.resource,order.nonce,endNamed);
        address recipient=operator;
        // Record against the authorizing operator before its receiver callback can
        // rotate admin/operator state. Any failed transfer still reverts this log.
        emit DelegationPaid(msg.sender,recipient,order.nonce,msg.value,order.order);
        if(toRewards>0){
            address holders=rewards;
            if(holders==address(0))revert Invalid();
            emit RewardsPaid(order.order,holders,toRewards);
            (bool paid,)=payable(holders).call{value:toRewards}("");
            if(!paid)revert Unavailable();
        }
        (bool ok,)=payable(recipient).call{value:msg.value-toRewards}("");
        if(!ok)revert Unavailable();
    }
    function leases(bytes32 lease) public view returns(address receiver,uint8 resource,uint128 amount,uint64 expiry) {
        uint256 word=leaseWord[lease];
        return (address(uint160(word)),uint8((word>>223)&1),uint128((word>>160)&LEASE_AMOUNT),uint64(word>>224));
    }
    // How many payments were made under the lease's name: the number the next must name.
    function paidParts(bytes32 lease) public view returns(uint256) {
        return (leaseWord[lease]>>LEASE_PARTS_AT)&LEASE_PARTS;
    }
    // Bring the lease to the target: a further fill raises the amount, a renewal
    // moves the end. A lease is never reduced or shortened. One whose end has come is
    // changed by a payment that named that very end (`endNamed`, setLeasePaid) and by no
    // other, for as long as nobody has taken it back (endLease): its stake is with the
    // receiver all that time. What follows the taking back is a new lease.
    // Other leases of the same receiver are not touched. `part` is the
    // number of payments before this one; the word keeps one more.
    // Every payment, a renewal that adds no stake too, needs the exits' stake to be
    // free: so no lease is moved on over exits that wait for its stake.
    function _setLease(bytes32 id,address receiver,uint128 targetAmount,uint64 targetExpiry,uint8 r,uint256 part,bool endNamed) internal {
        if(id==bytes32(0)||r>1||receiver==address(0)||receiver==address(this)||targetAmount<MIN_STAKE||targetAmount>LEASE_AMOUNT||targetExpiry<=block.timestamp)revert Invalid();
        if(part!=paidParts(id)||part==LEASE_PARTS)revert Invalid();
        (address oldReceiver,uint8 oldResource,uint128 oldAmount,uint64 oldExpiry)=leases(id);
        if(oldAmount>0){
            // What the lease still holds is with one receiver; it cannot be moved to another under the same name.
            if(oldReceiver!=receiver||oldResource!=r)revert Invalid();
            if((block.timestamp>=oldExpiry&&!endNamed)||targetAmount<oldAmount||targetExpiry<oldExpiry)revert Locked();
            // A payment that changes nothing is refused rather than taken.
            if(targetAmount==oldAmount&&targetExpiry==oldExpiry)revert Invalid();
        }
        if(targetExpiry>block.timestamp+(oldAmount>0?MAX_RUNNING_LEASE:MAX_LEASE))revert Invalid();
        uint256 free=freeStake(r);
        // Reserve enough free native stake for all uncovered exits but the fresh
        // ones (see exitWindows). No liquid funds are ever auto-staked by a delegate call.
        if(free+freeStake(1-r)+oldAmount<exitReserve()+targetAmount)revert Unavailable();
        if(targetAmount>oldAmount&&targetAmount-oldAmount>free)revert Unavailable();
        leaseWord[id]=uint256(uint160(receiver))|(uint256(targetAmount)<<160)|((part+1)<<LEASE_PARTS_AT)|(uint256(r)<<223)|(uint256(targetExpiry)<<224);
        if(targetAmount>oldAmount)_delegate(receiver,targetAmount-oldAmount,r);
        emit LeaseSet(id,receiver,r,targetAmount,targetExpiry);
    }
    // Anyone may take back what a lease held once its end has passed: its name is in
    // the events, so this does not depend on the operator. One that holds nothing any
    // more is passed over, so whoever comes second pays for no failure; one whose end
    // has not come is refused.
    function endLease(bytes32 lease) external {
        (address receiver,uint8 r,uint128 amount)=_endLease(lease);
        if(amount>0)_undelegate(receiver,amount,r);
    }
    // Leases of one receiver and resource that stand side by side in the list are
    // taken back by one native operation: whoever sorts them pays less.
    function endLeases(bytes32[] calldata names) external {
        // How many at once is the caller's to choose: every lease is checked by
        // itself, and a call too large for one transaction costs only its sender.
        if(names.length==0)revert Invalid();
        address last;uint8 kind;uint256 sum;
        for(uint256 i;i<names.length;++i){
            (address receiver,uint8 r,uint128 amount)=_endLease(names[i]);
            if(amount==0)continue;
            if(sum>0&&(receiver!=last||r!=kind)){_undelegate(last,sum,kind);sum=0;}
            last=receiver;kind=r;sum+=amount;
        }
        if(sum>0)_undelegate(last,sum,kind);
    }
    // The record alone; the caller takes back the stake of what is returned.
    function _endLease(bytes32 lease) private returns(address receiver,uint8 r,uint128 amount) {
        uint64 expiry;
        (receiver,r,amount,expiry)=leases(lease);
        if(amount==0)return(receiver,r,0);
        if(block.timestamp<expiry)revert Locked();
        leaseWord[lease]&=~(LEASE_AMOUNT<<160);
        emit LeaseEnded(lease,receiver,r,amount);
    }

    function approve(address spender,uint256 value) external returns(bool) {
        allowance[msg.sender][spender]=value;emit Approval(msg.sender,spender,value);return true;
    }
    function transfer(address to,uint256 value) external returns(bool) { _transfer(msg.sender,to,value);return true; }
    function transferFrom(address from,address to,uint256 value) external returns(bool) {
        uint256 allowed=allowance[from][msg.sender];
        if(allowed!=type(uint256).max){if(value>allowed)revert Unauthorized();allowance[from][msg.sender]=allowed-value;emit Approval(from,msg.sender,allowed-value);}
        _transfer(from,to,value);return true;
    }
    function _collectUnfrozen() internal virtual returns(uint256 amount) {
        if(payable(address(this)).expireUnfreezeBalanceV2(block.timestamp)==0)return 0;
        uint256 beforeBalance=address(this).balance;withdrawexpireunfreeze();
        amount=address(this).balance-beforeBalance;_creditReturn(amount);
    }
    function _creditReturn(uint256 amount) private {
        if(amount==0)return;
        nonLiquid-=amount;inFlight-=amount;accountedLiquid+=amount;emit NativeReturned(amount);
    }
    function _votingRewards() internal view virtual returns(uint256) { return rewardBalance(); }
    function _takeVotingRewards() internal virtual returns(uint256) { return withdrawreward(); }
    function _collectVotingRewards() private returns(uint256 amount) {
        amount=_receiveVotingRewards();
        if(amount>0){accountedLiquid+=amount;votingRewardLiquid+=amount;}
    }
    // Takes them from the network; the caller writes them in the books.
    function _receiveVotingRewards() private returns(uint256 amount) {
        if(_votingRewards()==0)return 0;
        amount=_takeVotingRewards();emit VotingRewardsCollected(amount);
    }
    function _mint(address owner,uint256 value) private {
        balanceOf[owner]+=value;totalSupply+=value;emit Transfer(address(0),owner,value);
    }
    function _burn(address owner,uint256 value) private {
        balanceOf[owner]-=value;totalSupply-=value;
        emit Transfer(owner,address(0),value);
    }
    function _transfer(address from,address to,uint256 value) private {
        if(from==address(0)||to==address(0)||to==address(this)||value>balanceOf[from])revert Invalid();
        if(from!=to&&value>0){
            balanceOf[from]-=value;balanceOf[to]+=value;
        }
        emit Transfer(from,to,value);
    }
}
