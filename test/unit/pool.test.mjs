import test from 'node:test';
import assert from 'node:assert/strict';
import {unitPool,roles as r,SHARE,TRX,DAY,MAX,artifact} from '../helpers/unit-vm.mjs';
const ORDER='0x'+'a1'.repeat(32);

test('production ABI excludes all fixture hooks and holder enumeration',()=>{
 const names=artifact('TronEnergyPool').abi.map(x=>x.name||'');
 assert.ok(!names.some(n=>/^(seed|setClock|setNetwork|setVotingRewards|test|probe|holder|MAX_PAGE)/.test(n)));
 assert.equal(artifact('TronEnergyPoolProxy').storageLayout.storage.length,0);
});
// An implementation put behind a proxy in use reads what the one before it wrote.
// What is in a slot stays in it: a new variable goes after the last one.
test('pool storage begins with this layout and is only appended to: every variable keeps its slot',()=>{
 const kept=[['admin','0',0,'address'],['pendingAdmin','1',0,'address'],['totalSupply','2',0,'uint256'],
  ['accountedLiquid','3',0,'uint256'],['nonLiquid','4',0,'uint256'],['inFlight','5',0,'uint256'],['nextUnstakeAt','6',0,'uint256'],
  ['totalReserved','7',0,'uint256'],['readyLiabilities','8',0,'uint256'],['votingRewardLiquid','9',0,'uint256'],
  ['nextExitId','10',0,'uint256'],['openEpoch','11',0,'uint256'],['settleCursor','12',0,'uint256'],['balanceOf','13',0,'mapping(address => uint256)'],
  ['allowance','14',0,'mapping(address => mapping(address => uint256))'],
  ['exitTickets','15',0,'mapping(uint256 => struct TronEnergyPool.ExitTicket)'],['exitOutstanding','16',0,'mapping(uint256 => uint256)'],
  ['operator','17',0,'address'],['operatorEpoch','17',20,'uint64'],['operatorDepositKey','18',0,'bytes'],
  ['unused19','19',0,'bool'],['leaseWord','20',0,'mapping(bytes32 => uint256)'],['rewards','21',0,'address'],['exitWindows','22',0,'uint256']];
 const layout=artifact('TronEnergyPool').storageLayout;
 assert.deepEqual(layout.storage.map(x=>[x.label,x.slot,x.offset,layout.types[x.type].label]),kept);
 const exit=Object.values(layout.types).find(t=>t.label==='struct TronEnergyPool.ExitTicket');
 assert.deepEqual(exit.members.map(m=>[m.label,m.slot,m.offset]),[['owner','0',0],['assets','1',0],['epoch','1',16],['madeAt','1',24]]);
});
test('atomic proxy initialization and non-repeatable initializer',async()=>{
 const p=await unitPool();
 assert.equal((await p.read('admin')).toLowerCase(),r.admin);
 assert.equal((await p.read('operator')).toLowerCase(),r.operator);
 assert.equal(await p.read('openEpoch'),1n);
 await p.reverts('initialize',[r.bob,r.bob],'Invalid','bob');
});
test('pool admin proposal replacement/cancellation/acceptance and revocation',async()=>{
 const p=await unitPool();
 await p.reverts('proposeAdmin',[r.bob],'Unauthorized','operator');
 await p.call('proposeAdmin',[r.bob]);await p.call('proposeAdmin',[r.alice]);
 await p.reverts('acceptAdmin',[],'Unauthorized','bob');
 await p.call('proposeAdmin',['0x'+'0'.repeat(40)]);
 await p.reverts('acceptAdmin',[],'Unauthorized','alice');
 await p.call('proposeAdmin',[r.bob]);await p.call('acceptAdmin',[],'bob');
 await p.reverts('setOperator',[r.alice,'0x'],'Unauthorized');
 assert.equal((await p.read('admin')).toLowerCase(),r.bob);
});
test('finite allowance is specific to the spender and records the remaining amount',async()=>{
 const p=await unitPool();await p.call('seedShares',[r.alice,100n*SHARE,100n*TRX]);
 await p.call('approve',[r.keeper,30n*SHARE],'alice');
 await p.reverts('transferFrom',[r.alice,r.bob,10n*SHARE],'Unauthorized','operator');
 const x=await p.call('transferFrom',[r.alice,r.bob,10n*SHARE],'keeper');
 assert.equal(await p.read('allowance',r.alice,r.keeper),20n*SHARE);
 assert.equal(await p.read('balanceOf',r.bob),10n*SHARE);
 const approval=p.logs(x.result).find(e=>e.name==='Approval');assert.equal(approval.args.value,20n*SHARE);
 await p.call('approve',[r.keeper,0],'alice');
 await p.reverts('transferFrom',[r.alice,r.bob,SHARE],'Unauthorized','keeper');
});
test('infinite allowance is not consumed; ordinary/self/zero transfers preserve supply',async()=>{
 const p=await unitPool();await p.call('seedShares',[r.alice,100n*SHARE,100n*TRX]);
 await p.call('approve',[r.keeper,MAX],'alice');
 const x=await p.call('transferFrom',[r.alice,r.bob,10n*SHARE],'keeper');
 assert.equal(await p.read('allowance',r.alice,r.keeper),MAX);
 assert.ok(!p.logs(x.result).some(e=>e.name==='Approval'));
 await p.call('transfer',[r.alice,SHARE],'alice');await p.call('transfer',[r.bob,0],'alice');
 await p.call('transfer',[r.alice,10n*SHARE],'bob');
 assert.equal(await p.read('balanceOf',r.alice),100n*SHARE);assert.equal(await p.read('totalSupply'),100n*SHARE);
});
test('a failed transfer rolls back the already-decreased allowance and all logs',async()=>{
 const p=await unitPool();await p.call('seedShares',[r.alice,10n*SHARE,10n*TRX]);
 await p.call('approve',[r.keeper,20n*SHARE],'alice');
 await p.reverts('transferFrom',[r.alice,r.bob,11n*SHARE],'Invalid','keeper');
 assert.equal(await p.read('allowance',r.alice,r.keeper),20n*SHARE);
 assert.equal(await p.read('balanceOf',r.alice),10n*SHARE);
});
test('a mint issues its TEP in the call that pays for them, and nothing of a waiting mint is in the ABI',async()=>{
 const p=await unitPool();
 const abi=artifact('TronEnergyPool').abi,fn=name=>abi.find(x=>x.type==='function'&&x.name===name);
 // Each mint returns the TEP it issued.
 for(const name of ['mint','mintFor','mintSurplusFor'])assert.deepEqual(fn(name).outputs.map(x=>x.type),['uint256'],name);
 assert.equal(fn('cancelUnmint').outputs.length,0);
 assert.deepEqual(abi.find(x=>x.type==='event'&&x.name==='Minted').inputs.map(x=>[x.name,x.type,x.indexed]),
  [['owner','address',true],['assets','uint256',false],['shares','uint256',false]]);
 for(const gone of ['MINT_DELAY','claimMint','mintTickets','pendingSupply','nextMintId','totalShares','operators','MintRequested','MintClaimed'])
   assert.ok(!abi.some(x=>x.name===gone),gone);
 assert.deepEqual(abi.find(x=>x.type==='event'&&x.name==='ExitCancelled').inputs.map(x=>x.name),['id','owner','assets']);
 assert.ok(artifact('TronEnergyPool').evm.deployedBytecode.object.toLowerCase().includes(p.abi.getEvent('Minted').topicHash.slice(2)));
});
test('native reward input raises NAV; rounding never gives a profitable mint/unmint preview round trip',async()=>{
 const p=await unitPool();await p.call('seedShares',[r.alice,100n*SHARE,100n*TRX]);
 const before=await p.read('previewUnmint',SHARE);await p.call('setVotingRewards',[7n*TRX]);
 assert.ok(await p.read('previewUnmint',SHARE)>before);
 for(const assets of [1n,999n,TRX,10n*TRX,101n*TRX]){
  const shares=await p.read('previewMint',assets);assert.ok(await p.read('previewUnmint',shares)<=assets);
 }
});
test('unmint burns shares, reserves principal, enforces minAssets and fixes the liability',async()=>{
 const p=await unitPool();await p.call('seedShares',[r.alice,100n*SHARE,100n*TRX]);
 await p.reverts('unmint',[25n*SHARE,26n*TRX],'Slippage','alice');
 await p.call('unmint',[25n*SHARE,0],'alice');
 assert.equal(await p.read('balanceOf',r.alice),75n*SHARE);
 assert.equal(await p.read('totalReserved'),25n*TRX);assert.equal((await p.read('exitTickets',1)).assets,25n*TRX);
 await p.call('setVotingRewards',[50n*TRX]);assert.equal((await p.read('exitTickets',1)).assets,25n*TRX);
});
test('open cancellation mints at current NAV and the TEP are in the balance in the same transaction',async()=>{
 const p=await unitPool();await p.call('seedShares',[r.alice,100n*SHARE,100n*TRX]);
 await p.call('setClock',[1_000_000]);await p.call('unmint',[10n*SHARE,0],'alice');
 await p.call('setVotingRewards',[20n*TRX]);
 await p.reverts('cancelUnmint',[1,0],'Unauthorized','bob');
 await p.reverts('cancelUnmint',[1,10n*SHARE],'Slippage','alice');
 const quoted=await p.read('previewMint',10n*TRX),rate=await p.read('previewUnmint',SHARE),supply=await p.read('totalSupply');
 assert.ok(quoted>0n&&quoted<10n*SHARE,'the exit comes back at the present, higher price');
 const x=await p.call('cancelUnmint',[1,quoted],'alice');
 assert.equal(await p.read('balanceOf',r.alice),90n*SHARE+quoted,'issued at once');
 assert.equal(await p.read('totalSupply'),supply+quoted);
 assert.equal(await p.read('totalReserved'),0n);assert.equal((await p.read('exitTickets',1)).assets,0n);
 const events=p.logs(x.result);
 assert.deepEqual(events.map(e=>e.name),['Transfer','Minted','ExitCancelled']);
 assert.deepEqual([events[0].args.from,events[0].args.to.toLowerCase(),events[0].args.value],['0x'+'0'.repeat(40),r.alice,quoted]);
 assert.deepEqual([events[1].args.owner.toLowerCase(),events[1].args.assets,events[1].args.shares],[r.alice,10n*TRX,quoted]);
 assert.deepEqual([events[2].args.id,events[2].args.owner.toLowerCase(),events[2].args.assets],[1n,r.alice,10n*TRX]);
 // A mint is priced at the rate it finds and leaves it there (rounding is the pool's, below one sun a TEP).
 const after=await p.read('previewUnmint',SHARE);
 assert.ok(after>=rate&&after-rate<=1n,'rate unchanged by a mint: '+rate+' -> '+after);
 // The TEP can be used at once.
 await p.call('transfer',[r.bob,quoted],'alice');assert.equal(await p.read('balanceOf',r.bob),quoted);
});
test('the rewards contract is the admin\'s to name; the pool never pays itself',async()=>{
 const p=await unitPool(),zero='0x'+'0'.repeat(40);
 assert.equal(await p.read('rewards'),zero);
 for(const role of ['operator','alice'])await p.reverts('setRewards',[r.keeper],'Unauthorized',role);
 await p.reverts('setRewards',[p.pool],'Invalid');
 const first=await p.call('setRewards',[r.keeper]);
 assert.equal((await p.read('rewards')).toLowerCase(),r.keeper);
 let e=p.logs(first.result);assert.deepEqual(e.map(x=>x.name),['RewardsContractSet']);
 assert.deepEqual([e[0].args.previous,e[0].args.current.toLowerCase()],[zero,r.keeper]);
 // Zero takes it away again: from then on a payment can give nothing to rewards.
 e=p.logs((await p.call('setRewards',[zero])).result);
 assert.deepEqual([e[0].args.previous.toLowerCase(),e[0].args.current],[r.keeper,zero]);
 assert.equal(await p.read('rewards'),zero);
 // A new admin, not the old one.
 await p.call('proposeAdmin',[r.bob]);await p.call('acceptAdmin',[],'bob');
 await p.reverts('setRewards',[r.keeper],'Unauthorized');
 await p.call('setRewards',[r.keeper],'bob');
});
test('a payment cannot give rewards more than it is: refused before the lease or any transfer',async()=>{
 const key='0x0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',order=[r.bob,TRX,1_000_100,1,0,1_000_100,ORDER];
 async function funded(){
  const p=await unitPool();await p.call('setOperator',[r.operator,key]);await p.call('setRewards',[r.keeper]);
  const deposit=(await p.read('relatedDeposit',r.alice)).toLowerCase();await p.fund(deposit,100n*TRX);
  return {p,deposit};
 }
 const {p,deposit}=await funded();
 await p.reverts('setDelegationPaid',[order,r.alice,TRX+1n],'Invalid',deposit,{value:TRX});
 await p.reverts('setDelegationPaid',[order,r.alice,1n],'Invalid',deposit);
 await p.reverts('setDelegationPaid',[order,r.alice,TRX],'Unauthorized','alice',{value:TRX});
 // A part made for another state of the order — it holds nothing yet, the part says 5 — is refused too.
 await p.reverts('setDelegationPaid',[[r.bob,TRX,1_000_100,1,5,1_000_100,ORDER],r.alice,1n],'Invalid',deposit,{value:TRX});
 assert.equal(await p.balance(r.keeper),10n**30n);
 // With a part that fits, the same call goes on to the lease: refused while no stake is free,
 // and with stake free the payment is split as the call states ; the stake itself is mocked here.
 for(const part of [0n,1n,TRX]){
  const next=await funded();
  await next.p.reverts('setDelegationPaid',[order,r.alice,part],'Unavailable',next.deposit,{value:TRX});
  await next.p.call('setFreeStake',[1,10n*TRX]);
  const keeper=await next.p.balance(r.keeper),operator=await next.p.balance(r.operator);
  await next.p.call('setDelegationPaid',[order,r.alice,part],next.deposit,{value:TRX});
  assert.equal(await next.p.balance(r.keeper)-keeper,part);assert.equal(await next.p.balance(r.operator)-operator,TRX-part);
  assert.equal(await next.p.read('freeStake',1),9n*TRX);assert.equal(await next.p.read('paidParts',ORDER),1n);
 }
});
test('anyone may add TRX to the pool, but only the operator classifies TRX already lying on it',async()=>{
 const p=await unitPool();
 for(const role of ['alice','admin','keeper']){
  await p.reverts('addRewards',[1n,1],'Unauthorized',role);
  await p.reverts('addRewards',[TRX,1],'Unauthorized',role,{value:TRX});
 }
 // The operator passes that check (and then has no such surplus here).
 await p.reverts('addRewards',[TRX,1],'Invalid','operator');
 // Anyone's own TRX pass every check: too little and a wrong resource are told apart from the caller,
 await p.reverts('addRewards',[0,1],'Invalid','alice',{value:TRX-1n});
 await p.reverts('addRewards',[0,2],'Invalid','alice',{value:TRX});
 // and a proper amount reaches the native stake, which this VM does not have.
 await assert.rejects(()=>p.call('addRewards',[0,1],'alice',{value:TRX}),/Unsupported TRON native/);
});
test('an exit whose group is sealed cannot be turned back: it is paid out, there is no deferred cancellation',async()=>{
 const p=await unitPool();await p.call('seedShares',[r.alice,100n*SHARE,100n*TRX]);
 await p.call('unmint',[10n*SHARE,0],'alice');
 await p.call('setNetwork',[14,32]);await p.call('setClock',[1_000_000]);
 await p.call('setFreeStake',[1,100n*TRX]);await p.call('setBlock',[1040]);await p.call('unstake',[],'keeper');
 assert.equal((await p.read('exitEpochs',1)).isSealed,true);assert.equal((await p.read('exitEpochs',1)).ready,false);
 await p.reverts('cancelUnmint',[1,0],'Unavailable','alice');
 await p.fundCash(10n*TRX);await p.call('settleEpochs',[32],'keeper');
 await p.reverts('cancelUnmint',[1,0],'Unavailable','alice');
 await p.call('withdraw',[1,10n*TRX],'keeper');
 const names=artifact('TronEnergyPool').abi.map(x=>x.name||'');
 for(const gone of ['finishCancel','ExitCancelSet'])assert.ok(!names.includes(gone),gone);
 assert.deepEqual(artifact('TronEnergyPool').abi.find(x=>x.name==='exitTickets').outputs.map(x=>x.name),['owner','assets','epoch','madeAt']);
});
// Anyone may call settleEpochs. It must not take from an owner the right to turn an exit
// back while the pool has nothing for it.
test('settleEpochs leaves the open group open until the TRX for every exit are there, then seals and funds it',async()=>{
 const p=await unitPool();await p.call('seedShares',[r.alice,100n*SHARE,100n*TRX]);
 const group=async id=>{const e=await p.read('exitEpochs',id);return [e.outstanding,e.isSealed,e.ready];};
 await p.call('unmint',[10n*SHARE,0],'alice');await p.call('unmint',[5n*SHARE,0],'alice');
 for(const cash of [0n,15n*TRX-1n]){
  if(cash)await p.fundCash(cash);
  const {result,value}=await p.call('settleEpochs',[32],'bob');
  assert.equal(value,0n);assert.deepEqual(p.logs(result),[]);
  assert.deepEqual(await group(1),[15n*TRX,false,false]);assert.equal(await p.read('openEpoch'),1n);
 }
 // What was left open can still be turned back, and what remains is covered now.
 await p.call('cancelUnmint',[2,0],'alice');
 const {result,value}=await p.call('settleEpochs',[32],'bob');
 assert.equal(value,1n);assert.deepEqual(p.logs(result).map(e=>e.name),['EpochSealed','EpochReady']);
 assert.deepEqual(await group(1),[10n*TRX,true,true]);assert.equal(await p.read('openEpoch'),2n);
 // An empty group is never sealed, however much there is.
 await p.call('settleEpochs',[32],'bob');assert.equal(await p.read('openEpoch'),2n);
 // An older group that waits comes first: the cash is its, not the open group's.
 await p.call('unmint',[20n*SHARE,0],'alice');
 await p.call('setNetwork',[14,32]);await p.call('setClock',[1_000_000]);
 await p.call('setFreeStake',[1,100n*TRX]);await p.call('setBlock',[1040]);await p.call('unstake',[],'keeper');
 const older=(await group(2))[0];assert.deepEqual(await group(2),[older,true,false]);
 const lacking=await p.read('totalReserved')-await p.read('accountedLiquid');
 await p.call('unmint',[SHARE,0],'alice');
 const later=(await group(3))[0];
 await p.fundCash(lacking+later-1n);await p.call('settleEpochs',[32],'bob');
 assert.deepEqual(await group(2),[older,true,true]);assert.deepEqual(await group(3),[later,false,false]);
 await p.fundCash(1n);await p.call('settleEpochs',[32],'bob');
 assert.deepEqual(await group(3),[later,true,true]);
 // The first is paid only now: a group ready and not taken counts in what is owed.
 await p.call('withdraw',[1,10n*TRX],'keeper');assert.equal(await p.read('accountedLiquid'),await p.read('totalReserved'));
});
test('one call funds 32 groups at most; the next goes on where it stopped',async()=>{
 const p=await unitPool();await p.call('seedShares',[r.alice,100n*SHARE,100n*TRX]);await p.call('setFreeStake',[1,100n*TRX]);
 await p.call('setNetwork',[14,32]);
 for(let i=1n;i<=33n;i++){
  await p.call('unmint',[SHARE,0],'alice');
  await p.call('setBlock',[1000n+40n*i]);await p.call('setClock',[1_000_000n+DAY*i]);await p.call('unstake',[],'keeper');
 }
 assert.equal(await p.read('openEpoch'),34n);assert.equal(await p.read('settleCursor'),1n);
 await p.fundCash(33n*TRX);
 assert.equal((await p.call('settleEpochs',[32],'bob')).value,32n);
 assert.equal(await p.read('settleCursor'),33n);assert.equal(await p.read('readyLiabilities'),32n*TRX);
 await p.reverts('withdraw',[33,TRX],'Unavailable','bob');
 assert.equal((await p.call('settleEpochs',[32],'bob')).value,1n);
 await p.call('withdraw',[33,TRX],'bob');
});
// The use case: the operator signs deliveries on block N; an exit lands in block N+1 before
// them. It must not fail them: a fresh exit is left out of what a delegation leaves free.
test('an exit bounds delegation only one to two windows after it was asked for',async()=>{
 const p=await unitPool();await p.call('seedShares',[r.alice,1000n*SHARE,1000n*TRX]);
 assert.equal(await p.read('exitWindow'),20n);
 await p.call('setBlock',[1005]);await p.call('unmint',[100n*SHARE,0],'alice');
 assert.equal((await p.read('exitTickets',1)).madeAt,1005n);
 // The whole need is there at once (the operator plans by it); the delegation's reserve is not.
 assert.equal(await p.read('unstakeNeeded'),100n*TRX);
 assert.equal(await p.read('freshExits'),100n*TRX);assert.equal(await p.read('exitReserve'),0n);
 // Still fresh through the rest of its window and the whole next one.
 await p.call('setBlock',[1019]);assert.equal(await p.read('exitReserve'),0n);
 await p.call('setBlock',[1020]);await p.call('unmint',[50n*SHARE,0],'alice');
 assert.equal(await p.read('freshExits'),150n*TRX);assert.equal(await p.read('exitReserve'),0n);
 await p.call('setBlock',[1039]);assert.equal(await p.read('exitReserve'),0n);
 // The first exit's two windows are over: it bounds delegation, the second does not yet.
 await p.call('setBlock',[1040]);
 assert.equal(await p.read('freshExits'),50n*TRX);assert.equal(await p.read('exitReserve'),100n*TRX);
 await p.call('setBlock',[1060]);
 assert.equal(await p.read('freshExits'),0n);assert.equal(await p.read('exitReserve'),150n*TRX);
 assert.equal(await p.read('unstakeNeeded'),150n*TRX);
 // After a long quiet time nothing old comes back as fresh.
 await p.call('setBlock',[5000]);await p.call('unmint',[10n*SHARE,0],'alice');
 assert.equal(await p.read('freshExits'),10n*TRX);assert.equal(await p.read('exitReserve'),150n*TRX);
});
// The same use case with an unstake in between: 1000 free, a delivery of 800 signed, an exit
// of 600 lands first, and somebody — anybody — calls unstake() before the delivery arrives.
test('a delivery signed before an exit finds its stake free whoever calls unstake in between',async()=>{
 const p=await unitPool();await p.call('seedShares',[r.alice,1000n*SHARE,1000n*TRX]);
 await p.call('setFreeStake',[1,1000n*TRX]);await p.call('setNetwork',[14,32]);await p.call('setClock',[1_000_000]);
 await p.call('setBlock',[1005]);await p.call('unmint',[600n*SHARE,0],'alice');
 assert.equal(await p.read('unstakeNeeded'),600n*TRX);assert.equal(await p.read('exitReserve'),0n);
 // A stranger's call takes nothing for the fresh exit, seals nothing and does not start the cycle.
 for(const caller of ['bob','keeper','operator']){
  const x=await p.call('unstake',[],caller);
  assert.equal(x.value,0n);assert.deepEqual(p.logs(x.result).map(e=>e.name),[]);
 }
 assert.equal(await p.read('freeStake',1),1000n*TRX);assert.equal(await p.read('inFlight'),0n);
 assert.equal(await p.read('nextUnstakeAt'),0n);assert.equal((await p.read('exitEpochs',1)).isSealed,false);
 // The delivery arrives and passes.
 await p.call('testSetLease',[ORDER,r.bob,800n*TRX,1_000_100,1],'operator');
 assert.equal(await p.read('freeStake',1),200n*TRX);
 // Two windows later the exit bounds both: no further delivery, and the unstake takes what is left free.
 await p.call('setBlock',[1040]);assert.equal(await p.read('exitReserve'),600n*TRX);
 await p.reverts('testSetLease',['0x'+'a2'.repeat(32),r.bob,TRX,1_000_100,1],'Unavailable','operator');
 const taken=await p.call('unstake',[],'bob');
 assert.equal(taken.value,200n*TRX);assert.equal(await p.read('inFlight'),200n*TRX);
 assert.equal(await p.read('freeStake',1),0n);assert.equal(await p.read('nextUnstakeAt'),1_000_000n+DAY);
 assert.deepEqual(p.logs(taken.result).map(e=>e.name),['EpochSealed','UnstakeStarted']);
});
test('an unstake takes for the exits that are fresh no more; a fresh one beside them waits for the next cycle',async()=>{
 const p=await unitPool();await p.call('seedShares',[r.alice,1000n*SHARE,1000n*TRX]);
 await p.call('setFreeStake',[1,400n*TRX]);await p.call('setFreeStake',[0,600n*TRX]);
 await p.call('setNetwork',[14,32]);await p.call('setClock',[1_000_000]);
 await p.call('setBlock',[1005]);await p.call('unmint',[100n*SHARE,0],'alice');
 await p.call('setBlock',[1045]);await p.call('unmint',[50n*SHARE,0],'alice');
 assert.equal(await p.read('exitReserve'),100n*TRX);assert.equal(await p.read('freshExits'),50n*TRX);
 const first=await p.call('unstake',[],'keeper');
 assert.equal(first.value,100n*TRX);assert.equal(await p.read('inFlight'),100n*TRX);
 assert.equal(await p.read('freeStake',1),300n*TRX);assert.equal(await p.read('freeStake',0),600n*TRX);
 // The group is sealed with both exits in it; what was not taken for the fresh one is still needed.
 const sealed=p.logs(first.result).find(e=>e.name==='EpochSealed');
 assert.equal(sealed.args[1],150n*TRX);
 assert.equal(await p.read('unstakeNeeded'),50n*TRX);
 // Fresh no more, but the cycle has begun: nothing until its time.
 await p.call('setBlock',[1100]);assert.equal(await p.read('exitReserve'),50n*TRX);
 assert.equal((await p.call('unstake',[],'keeper')).value,0n);
 await p.call('setClock',[1_000_000n+DAY]);
 assert.equal((await p.call('unstake',[],'bob')).value,50n*TRX);
 assert.equal(await p.read('inFlight'),150n*TRX);assert.equal(await p.read('unstakeNeeded'),0n);
 assert.equal(await p.read('nextUnstakeAt'),1_000_000n+2n*DAY);
});
// The operator plans deliveries by the need and both free stakes; one call reads them of one state.
test('stakeState answers the need, both free stakes and the fresh exits as their own getters do, at every step',async()=>{
 const p=await unitPool();await p.call('seedShares',[r.alice,1000n*SHARE,1000n*TRX]);
 await p.call('setFreeStake',[1,400n*TRX]);await p.call('setFreeStake',[0,600n*TRX]);
 await p.call('setNetwork',[14,32]);await p.call('setClock',[1_000_000]);
 const same=async(needed,energy,bandwidth,fresh)=>{
  const s=await p.read('stakeState');
  assert.deepEqual([s.needed,s.energy,s.bandwidth,s.fresh],[needed,energy,bandwidth,fresh]);
  assert.deepEqual([s.needed,s.energy,s.bandwidth,s.fresh],
   [await p.read('unstakeNeeded'),await p.read('freeStake',1),await p.read('freeStake',0),await p.read('freshExits')]);
 };
 await same(0n,400n*TRX,600n*TRX,0n);
 await p.call('setBlock',[1005]);await p.call('unmint',[100n*SHARE,0],'alice');
 await same(100n*TRX,400n*TRX,600n*TRX,100n*TRX);
 await p.call('testSetLease',[ORDER,r.bob,150n*TRX,1_000_100,1],'operator');
 await same(100n*TRX,250n*TRX,600n*TRX,100n*TRX);
 await p.call('setBlock',[1045]);await p.call('unstake',[],'keeper');
 await same(0n,150n*TRX,600n*TRX,0n);
 assert.ok(artifact('TronEnergyPool').abi.some(x=>x.name==='stakeState'&&x.stateMutability==='view'&&x.outputs.length===4));
});
test('an exit cancelled or paid while fresh leaves its window; cash covers the reserve as before',async()=>{
 const p=await unitPool();await p.call('seedShares',[r.alice,1000n*SHARE,1000n*TRX]);
 await p.call('setBlock',[1005]);await p.call('unmint',[100n*SHARE,0],'alice');
 await p.call('setBlock',[1025]);await p.call('unmint',[40n*SHARE,0],'alice');
 assert.equal(await p.read('freshExits'),140n*TRX);
 // The cancelled one is of the window before: only its sum goes.
 await p.call('cancelUnmint',[1,0],'alice');
 assert.equal(await p.read('freshExits'),40n*TRX);assert.equal(await p.read('totalReserved'),40n*TRX);
 // Paid in part while fresh: what is paid is no longer anybody's need.
 await p.fundCash(40n*TRX);await p.call('settleEpochs',[32],'keeper');
 await p.call('withdraw',[2,15n*TRX],'keeper');
 assert.equal(await p.read('freshExits'),25n*TRX);assert.equal(await p.read('exitReserve'),0n);
 // Once it is fresh no more, paying it changes no window and is never refused.
 await p.call('setBlock',[1100]);assert.equal(await p.read('freshExits'),0n);
 await p.call('withdraw',[2,25n*TRX],'keeper');
 assert.equal(await p.read('freshExits'),0n);assert.equal(await p.read('totalReserved'),0n);
});
test('the window length is the admin\'s within fixed bounds; changing it makes every exit count at once',async()=>{
 const p=await unitPool();await p.call('seedShares',[r.alice,1000n*SHARE,1000n*TRX]);
 await p.reverts('setExitWindow',[60],'Unauthorized','alice');
 await p.reverts('setExitWindow',[19],'Invalid');await p.reverts('setExitWindow',[121],'Invalid');
 await p.call('setBlock',[2405]);await p.call('unmint',[100n*SHARE,0],'alice');
 assert.equal(await p.read('exitReserve'),0n);
 await p.call('setBlock',[2406]);
 // One event, naming the new length: the indexer follows every event of the pool.
 const x=await p.call('setExitWindow',[120]);
 assert.deepEqual(p.logs(x.result).map(e=>[e.name,e.args.blocks]),[['ExitWindowSet',120n]]);
 assert.equal(await p.read('exitWindow'),120n);
 assert.equal(await p.read('freshExits'),0n);assert.equal(await p.read('exitReserve'),100n*TRX);
 // An exit of before the change is in no window of the new length, whatever its number says:
 // cancelling it takes nothing from the exits asked for since.
 await p.call('setBlock',[2410]);await p.call('unmint',[30n*SHARE,0],'alice');
 assert.equal(await p.read('freshExits'),30n*TRX);
 await p.call('cancelUnmint',[1,0],'alice');
 assert.equal(await p.read('freshExits'),30n*TRX);assert.equal(await p.read('exitReserve'),0n);
 // The new length holds: fresh through the next whole window of 120 blocks.
 await p.call('setBlock',[2639]);assert.equal(await p.read('freshExits'),30n*TRX);
 await p.call('setBlock',[2640]);assert.equal(await p.read('freshExits'),0n);
});
test('a group must be fully funded; any caller pays only the fixed owner, including partial payouts',async()=>{
 const p=await unitPool();await p.call('seedShares',[r.alice,100n*SHARE,100n*TRX]);
 await p.call('unmint',[25n*SHARE,0],'alice');await p.fundCash(12n*TRX);
 await p.call('settleEpochs',[32],'keeper');
 await p.reverts('withdraw',[1,TRX],'Unavailable','keeper');
 await p.fundCash(13n*TRX);await p.call('settleEpochs',[32],'keeper');
 const alice=await p.balance(r.alice),keeper=await p.balance(r.keeper);
 await p.call('withdraw',[1,5n*TRX],'keeper');
 assert.equal(await p.balance(r.alice)-alice,5n*TRX);assert.equal(await p.balance(r.keeper),keeper);
 assert.equal((await p.read('exitTickets',1)).assets,20n*TRX);
 await p.call('withdraw',[1,20n*TRX],'keeper');
 assert.equal(await p.read('totalReserved'),0n);assert.equal((await p.read('exitTickets',1)).assets,0n);
 assert.deepEqual([...await p.read('exitTickets',1)],['0x'+'0'.repeat(40),0n,0n,0n],'an exit paid whole leaves nothing');
});
test('a contract that keeps books of what it is paid gets its exit; asking for more within the payment gets it what is its own and no more',async()=>{
 const p=await unitPool(),holder=await p.deploy('ContractHolder',[]),h=p.at('ContractHolder',holder);
 await p.call('seedShares',[holder,30n*SHARE,30n*TRX]);await p.call('seedShares',[r.alice,70n*SHARE,70n*TRX]);
 await h.call('leave',[p.pool,30n*SHARE]);await p.call('unmint',[40n*SHARE,0],'alice');
 await p.fundCash(70n*TRX);await p.call('settleEpochs',[32],'keeper');
 const {result}=await p.call('withdraw',[1,10n*TRX],'keeper');
 assert.deepEqual(result.execResult.logs.map(([,topics,data])=>p.abi.parseLog({topics:topics.map(x=>'0x'+Buffer.from(x).toString('hex')),data:'0x'+Buffer.from(data).toString('hex')})).map(e=>[e.name,e.args.assets]),[['PrincipalWithdrawn',10n*TRX]]);
 assert.deepEqual([await h.read('received'),await h.read('payments')],[10n*TRX,1n]);
 // More than is left, more of somebody else's: refused, and the payment itself stands.
 await h.call('askWithin',[1,15n*TRX+1n]);await p.call('withdraw',[1,5n*TRX],'keeper');
 assert.equal(await h.read('refused'),true);assert.equal(await h.read('received'),15n*TRX);
 // The rest of its own, within the payment: paid, once.
 await h.call('askWithin',[1,9n*TRX]);await p.call('withdraw',[1,6n*TRX],'keeper');
 assert.deepEqual([await h.read('received'),await h.read('payments')],[30n*TRX,4n]);
 assert.equal((await p.read('exitTickets',1)).assets,0n);
 for(const [name,left]of [['totalReserved',40n*TRX],['readyLiabilities',40n*TRX],['accountedLiquid',40n*TRX]])assert.equal(await p.read(name),left,name);
 assert.equal(await p.balance(p.pool),40n*TRX);assert.equal(await p.balance(holder),30n*TRX);
 await p.reverts('withdraw',[1,1n],'Invalid','keeper');
 await p.call('withdraw',[2,40n*TRX],'keeper');assert.equal(await p.balance(p.pool),0n);
});
test('a contract that takes no TRX is not paid, and its exit stays as it was',async()=>{
 const p=await unitPool(),refusing=await p.deploy('RefusingReceiver',[]);
 await p.call('seedShares',[refusing,10n*SHARE,10n*TRX]);await p.call('unmint',[10n*SHARE,0],refusing);
 await p.fundCash(10n*TRX);await p.call('settleEpochs',[32],'keeper');
 await p.reverts('withdraw',[1,10n*TRX],'Unavailable','keeper');
 assert.equal((await p.read('exitTickets',1)).assets,10n*TRX);assert.equal(await p.read('totalReserved'),10n*TRX);assert.equal(await p.balance(p.pool),10n*TRX);
});
test('cadence rounding, zero/overflow fallback and native slot cap',async()=>{
 const p=await unitPool(),maxDays=MAX/DAY;
 for(const [days,expected]of [[0n,DAY],[1n,DAY],[14n,DAY],[16n,DAY],[17n,2n*DAY],[30n,2n*DAY],[33n,3n*DAY],[365n,23n*DAY],[maxDays,((maxDays+15n)/16n)*DAY],[maxDays+1n,DAY],[MAX,DAY]])
  assert.equal(await p.read('intervalFor',days),expected);
 for(const s of [0n,1n,28n,32n,33n,MAX]){await p.call('setNetwork',[14,s]);assert.equal(await p.read('boundedSlots'),s>32n?32n:s);}
});
test('fixture operator guard rejects a delegation before any native operation',async()=>{
 const p=await unitPool();
 await p.reverts('testSetLease',[ORDER,r.bob,TRX,1_000_100,1],'Unauthorized','alice');
 await p.reverts('testSetLease',[ORDER,r.bob,TRX,1_000_100,2],'Invalid','operator');
 // A lease has a name, an amount the record can hold, and an end within the longest lease.
 await p.reverts('testSetLease',['0x'+'00'.repeat(32),r.bob,TRX,1_000_100,1],'Invalid','operator');
 await p.reverts('testSetLease',[ORDER,r.bob,1n<<63n,1_000_100,1],'Invalid','operator');
 await p.reverts('testSetLease',[ORDER,r.bob,TRX-1n,1_000_100,1],'Invalid','operator');
 await p.reverts('testSetLease',[ORDER,r.bob,TRX,1_000_000,1],'Invalid','operator');
});
// A lease by its name, on the deposit of `owner`: what the operator sends.
const KEY='0x0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',name=n=>'0x'+n.toString(16).padStart(64,'0');
async function leasing(free=1000n*TRX){
 const p=await unitPool();await p.call('setOperator',[r.operator,KEY]);await p.call('setRewards',[r.keeper]);await p.call('setFreeStake',[1,free]);
 const deposits={};
 for(const who of ['alice','bob']){deposits[who]=(await p.read('relatedDeposit',r[who])).toLowerCase();await p.fund(deposits[who],1000n*TRX);}
 const terms=(amount,end,part,order=ORDER,receiver=r.keeper)=>[receiver,amount,end,1,part,end-1n,order];
 const lease=async n=>{const l=await p.read('leases',n);return [l.receiver.toLowerCase(),l.amount,l.expiry];};
 // The end the lease has now, unless the test names another.
 const runs=async n=>{const [,amount,end]=await lease(n);return amount>0n?end:0n;};
 const pay=async(who,id,order,end)=>id===undefined?p.call('setDelegationPaid',[order,r[who],1n],deposits[who],{value:TRX}):p.call('setLeasePaid',[order,id,end??await runs(id),r[who],1n],deposits[who],{value:TRX});
 const refused=async(who,id,order,error,end)=>p.reverts('setLeasePaid',[order,id,end??await runs(id),r[who],1n],error,deposits[who],{value:TRX});
 return {p,deposits,terms,pay,refused,lease};
}
const NOW=1_000_000n;
test('a new lease ends within 30 days, one that is held may be moved on to 31 from now, until it is taken back',async()=>{
 const {p,terms,pay,refused,lease}=await leasing(),id=name(1);
 assert.deepEqual([await p.read('MAX_LEASE'),await p.read('MAX_RUNNING_LEASE')],[30n*DAY,31n*DAY]);
 await refused('alice',id,terms(100n*TRX,NOW+30n*DAY+1n,0n),'Invalid');
 await pay('alice',id,terms(100n*TRX,NOW+30n*DAY,0n));
 // Taken for 30 days, it may be a day longer at once and no more; that costs no stake.
 await refused('alice',id,terms(100n*TRX,NOW+31n*DAY+1n,1n),'Invalid');
 const x=await pay('alice',id,terms(100n*TRX,NOW+31n*DAY,1n));
 assert.deepEqual(await lease(id),[r.keeper,100n*TRX,NOW+31n*DAY]);assert.equal(await p.read('freeStake',1),900n*TRX);
 assert.deepEqual(p.logs(x.result).map(e=>e.name),['LeaseSet','DelegationPaid','RewardsPaid']);
 // The limit goes with the time: ten days later, ten days more. Neither back nor less.
 p.setTimestamp(NOW+10n*DAY);
 await refused('alice',id,terms(100n*TRX,NOW+41n*DAY+1n,2n),'Invalid');
 await pay('alice',id,terms(150n*TRX,NOW+41n*DAY,2n));
 await refused('alice',id,terms(150n*TRX,NOW+41n*DAY-1n,3n),'Locked');await refused('alice',id,terms(149n*TRX,NOW+41n*DAY,3n),'Locked');
 // Its end alone changes nothing: until somebody takes it back it is moved on as before, and costs no stake.
 p.setTimestamp(NOW+41n*DAY-1n);await pay('alice',id,terms(150n*TRX,NOW+42n*DAY,3n));
 p.setTimestamp(NOW+42n*DAY);const free=await p.read('freeStake',1);
 // Only by the payment that names the end: the other call says nothing of it.
 await p.reverts('setDelegationPaid',[terms(150n*TRX,NOW+43n*DAY,4n,id),r.alice,1n],'Locked',(await p.read('relatedDeposit',r.alice)).toLowerCase(),{value:TRX});
 await refused('alice',id,terms(100n*TRX,NOW+50n*DAY,4n),'Locked');await refused('alice',id,terms(150n*TRX,NOW+73n*DAY+1n,4n),'Invalid');
 const late=await pay('alice',id,terms(150n*TRX,NOW+43n*DAY,4n));
 assert.deepEqual(p.logs(late.result).map(e=>e.name),['LeaseSet','DelegationPaid','RewardsPaid']);
 assert.deepEqual(await lease(id),[r.keeper,150n*TRX,NOW+43n*DAY]);assert.equal(await p.read('freeStake',1),free);
 // It runs again: nobody ends it before the new end. One moved to a time that is past would be over at once, and is refused.
 await p.reverts('endLease',[id],'Locked','bob');
 p.setTimestamp(NOW+45n*DAY);
 for(const end of [NOW+44n*DAY,NOW+45n*DAY])await refused('alice',id,terms(150n*TRX,end,5n),'Invalid');
 await pay('alice',id,terms(160n*TRX,NOW+46n*DAY,5n));assert.equal(await p.read('freeStake',1),free-10n*TRX);
 p.setTimestamp(NOW+46n*DAY);await p.call('endLease',[id],'bob');
 // Taken back it is moved no more. What follows is a new lease, with a new one's limit, and what was signed for the
 // one before it does not go to it.
 await refused('alice',id,terms(160n*TRX,NOW+47n*DAY,6n),'Locked',NOW+46n*DAY);
 await refused('alice',id,terms(150n*TRX,NOW+76n*DAY+1n,6n),'Invalid');await pay('alice',id,terms(150n*TRX,NOW+76n*DAY,6n));
 for(const part of [6n,7n])await refused('alice',id,terms(160n*TRX,NOW+77n*DAY,part),'Locked',NOW+46n*DAY);
});
test('a lease is not moved on over exits that wait for stake; an exit asked for a moment ago does not refuse it',async()=>{
 const {p,terms,pay,refused,lease}=await leasing(100n*TRX),id=name(1);await p.call('seedShares',[r.alice,100n*SHARE,100n*TRX]);
 await pay('alice',id,terms(95n*TRX,NOW+DAY,0n));
 await p.call('setBlock',[1005]);await p.call('unmint',[10n*SHARE,0],'alice');
 // 5 TRX are free and 10 owed: the exit is fresh, then it is not.
 await pay('alice',id,terms(95n*TRX,NOW+2n*DAY,1n));
 await p.call('setBlock',[1040]);
 await refused('alice',id,terms(95n*TRX,NOW+3n*DAY,2n),'Unavailable');
 assert.deepEqual(await lease(id),[r.keeper,95n*TRX,NOW+2n*DAY]);
 // Nor when it is over and still held: its stake is what the exits wait for.
 p.setTimestamp(NOW+2n*DAY);await refused('alice',id,terms(95n*TRX,NOW+3n*DAY,2n),'Unavailable');
 // Free Bandwidth stake covers the exit as well.
 await p.call('setFreeStake',[0,5n*TRX]);await pay('alice',id,terms(95n*TRX,NOW+3n*DAY,2n));
});
test('a lease may have another name than its order: whoever comes after one that was taken back uses its word again',async()=>{
 const {p,deposits,terms,pay,refused,lease}=await leasing(),slot=name(7),second='0x'+'b2'.repeat(32);
 // By the order's own name both calls do the same.
 const own=await pay('alice',undefined,terms(100n*TRX,NOW+DAY,0n));
 assert.deepEqual(p.logs(own.result).map(e=>[e.name,e.args.order]),[['LeaseSet',ORDER],['DelegationPaid',ORDER],['RewardsPaid',ORDER]]);
 await pay('alice',ORDER,terms(100n*TRX,NOW+2n*DAY,1n));assert.equal(await p.read('paidParts',ORDER),2n);
 // The lease's events name the lease, the payment's name what was signed.
 const first=await pay('alice',slot,terms(50n*TRX,NOW+DAY,0n));
 assert.deepEqual(p.logs(first.result).map(e=>[e.name,e.args.order]),[['LeaseSet',slot],['DelegationPaid',ORDER],['RewardsPaid',ORDER]]);
 // While it is held nobody else gets in: another receiver is refused, and so is every number but the next.
 await refused('bob',slot,terms(60n*TRX,NOW+DAY,1n,second,r.bob),'Invalid');
 await refused('alice',slot,terms(50n*TRX,NOW+DAY,0n),'Invalid');
 p.setTimestamp(NOW+DAY);
 await refused('bob',slot,terms(60n*TRX,NOW+2n*DAY,1n,second,r.bob),'Invalid');
 await p.call('endLease',[slot],'keeper');
 // Then another customer, receiver and amount, with the count going on. A payment of the one before is refused by its number.
 const next=await pay('bob',slot,terms(60n*TRX,NOW+2n*DAY,1n,second,r.bob));
 assert.deepEqual(await lease(slot),[r.bob,60n*TRX,NOW+2n*DAY]);assert.equal(await p.read('paidParts',slot),2n);
 const paid=p.logs(next.result).find(e=>e.name==='DelegationPaid').args;
 assert.deepEqual([paid.deposit.toLowerCase(),paid.nonce,paid.order],[deposits.bob,1n,second]);
 await refused('alice',slot,terms(50n*TRX,NOW+2n*DAY,1n),'Invalid');
 // The deposit pays for its own customer only; both names must be given.
 await p.reverts('setLeasePaid',[terms(60n*TRX,NOW+2n*DAY,2n,second,r.bob),slot,NOW+2n*DAY,r.bob,1n],'Unauthorized',deposits.alice,{value:TRX});
 await refused('alice',name(0),terms(50n*TRX,NOW+2n*DAY,0n),'Invalid');await refused('alice',name(8),terms(50n*TRX,NOW+2n*DAY,0n,name(0)),'Invalid');
});
test('a payment names the end the lease has: for more time it never makes a new lease, for a new one it never goes to one that is held',async()=>{
 const {p,terms,pay,refused,lease}=await leasing(),id=name(1);
 // Nothing is held: a renewal has nothing to go to, whatever end it names.
 for(const end of [1n,NOW,NOW+DAY])await refused('alice',id,terms(100n*TRX,NOW+2n*DAY,0n),'Locked',end);
 await pay('alice',id,terms(100n*TRX,NOW+DAY,0n),0n);
 for(const end of [0n,NOW+DAY-1n,NOW+DAY+1n])await refused('alice',id,terms(100n*TRX,NOW+2n*DAY,1n),'Locked',end);
 // Over and held, it goes to no new lease, nor to one of another end.
 p.setTimestamp(NOW+DAY);for(const end of [0n,NOW+DAY+1n])await refused('alice',id,terms(100n*TRX,NOW+2n*DAY,1n),'Locked',end);
 // The lease ran out and was taken back before the renewal came. Its number is still the next one and its time within
 // a new lease's limit: only the end it names keeps a renewal's price from buying the whole Energy anew.
 await p.call('endLease',[id],'bob');
 await refused('alice',id,terms(100n*TRX,NOW+2n*DAY,1n),'Locked',NOW+DAY);assert.equal((await lease(id))[1],0n);
 await pay('alice',id,terms(100n*TRX,NOW+2n*DAY,1n),0n);
 // And a payment that would change nothing is not taken.
 await refused('alice',id,terms(100n*TRX,NOW+2n*DAY,2n),'Invalid');
 await p.reverts('setDelegationPaid',[terms(100n*TRX,NOW+2n*DAY,2n,id),r.alice,1n],'Invalid',(await p.read('relatedDeposit',r.alice)).toLowerCase(),{value:TRX});
 await pay('alice',id,terms(101n*TRX,NOW+2n*DAY,2n));
});
test('255 payments go under one name, and no more',async()=>{
 const {p,terms,pay,refused}=await leasing(),id=name(1);
 for(let part=0n;part<255n;part++)await pay('alice',id,terms(TRX,NOW+1000n+part,part));
 assert.equal(await p.read('paidParts',id),255n);await refused('alice',id,terms(TRX,NOW+2000n,255n),'Invalid');
 p.setTimestamp(NOW+5000n);await p.call('endLease',[id],'bob');assert.equal(await p.read('paidParts',id),255n);
 await refused('alice',id,terms(TRX,NOW+9000n,255n),'Invalid');await refused('alice',id,terms(TRX,NOW+9000n,0n),'Invalid');
});
test('leases of one receiver side by side are taken back by one native operation; one that is over is passed over, one that runs refuses all',async()=>{
 const {p,terms,pay,lease}=await leasing(),ids=[1,2,3,4,5,6].map(name);
 const receivers=[r.keeper,r.keeper,r.bob,r.keeper,r.keeper,r.keeper];
 for(const [i,id]of ids.entries())await pay('alice',id,terms(BigInt(10*(i+1))*TRX,NOW+DAY+(i===5?DAY:0n),0n,ORDER,receivers[i]));
 // One of Bandwidth beside those of Energy, for the same receiver.
 await p.call('setFreeStake',[0,70n*TRX]);const band=name(7);
 await p.call('testSetLease',[band,r.keeper,70n*TRX,NOW+DAY,0],'operator');
 const back=x=>p.logs(x.result).filter(e=>e.name==='TestUndelegated').map(e=>[e.args.receiver.toLowerCase(),e.args.amount,e.args.resource]);
 const ended=x=>p.logs(x.result).filter(e=>e.name==='LeaseEnded').map(e=>[e.args.order,e.args.amount]);
 const early=await p.reverts('endLease',[ids[0]],'Locked','bob');assert.ok(early);
 p.setTimestamp(NOW+DAY);
 await p.reverts('endLeases',[ids],'Locked','bob');await p.reverts('endLeases',[[]],'Invalid','bob');
 assert.equal((await lease(ids[0]))[1],10n*TRX,'one whose end has not come leaves all of them as they were');
 const x=await p.call('endLeases',[[ids[0],ids[1],ids[1],ids[2],name(99),ids[3],band,ids[4]]],'bob');
 // Every lease has its own event; the native operations are as few as the list allows.
 assert.deepEqual(ended(x),[[ids[0],10n*TRX],[ids[1],20n*TRX],[ids[2],30n*TRX],[ids[3],40n*TRX],[band,70n*TRX],[ids[4],50n*TRX]]);
 assert.deepEqual(back(x),[[r.keeper,30n*TRX,1n],[r.bob,30n*TRX,1n],[r.keeper,40n*TRX,1n],[r.keeper,70n*TRX,0n],[r.keeper,50n*TRX,1n]]);
 assert.equal(await p.read('freeStake',1),940n*TRX);assert.equal(await p.read('freeStake',0),70n*TRX);
 // Whoever comes second: no failure, no event, nothing taken back twice.
 for(const again of [await p.call('endLease',[ids[0]],'alice'),await p.call('endLeases',[ids.slice(0,5)],'alice'),await p.call('endLease',[name(99)],'alice')]){
  assert.deepEqual(p.logs(again.result),[]);assert.deepEqual(again.result.vain,[]);
 }
 assert.equal(await p.read('freeStake',1),940n*TRX);
});
test('an exit group is said to be sealed and ready by its place among the others',async()=>{
 const p=await unitPool();await p.call('seedShares',[r.alice,100n*SHARE,100n*TRX]);
 const group=async id=>{const e=await p.read('exitEpochs',id);return [e.outstanding,e.isSealed,e.ready];};
 await p.call('unmint',[10n*SHARE,0],'alice');assert.deepEqual(await group(1),[10n*TRX,false,false]);assert.deepEqual(await group(2),[0n,false,false]);
 await p.fundCash(10n*TRX);await p.call('settleEpochs',[32],'bob');assert.deepEqual(await group(1),[10n*TRX,true,true]);
 assert.deepEqual(artifact('TronEnergyPool').abi.find(x=>x.name==='exitEpochs').outputs.map(x=>[x.name,x.type]),[['outstanding','uint256'],['isSealed','bool'],['ready','bool']]);
 // Paid out it is as if it had never been.
 await p.call('withdraw',[1,10n*TRX],'bob');assert.deepEqual(await group(1),[0n,false,false]);assert.deepEqual(await group(0),[0n,false,false]);
});
test('no call writes what it leaves as it was',async()=>{
 const {p,terms,pay}=await leasing();await p.call('seedShares',[r.alice,500n*SHARE,500n*TRX]);await p.call('setNetwork',[14,32]);await p.call('setClock',[1_000_000]);
 await p.call('setFreeStake',[0,20n*TRX]);
 const clean=async(what,call)=>{const x=await call;assert.deepEqual(x.result.vain,[],what);return x;};
 await clean('first lease',pay('alice',name(1),terms(100n*TRX,NOW+DAY,0n)));
 await clean('larger',pay('alice',name(1),terms(200n*TRX,NOW+DAY,1n)));
 await clean('later end',pay('alice',name(1),terms(200n*TRX,NOW+2n*DAY,2n)));
 await clean('settle, nothing there',p.call('settleEpochs',[32],'bob'));
 await clean('exit',p.call('unmint',[30n*SHARE,0],'alice'));await clean('exit',p.call('unmint',[5n*SHARE,0],'alice'));
 await clean('turned back',p.call('cancelUnmint',[2,0],'alice'));
 await p.call('setFreeStake',[1,10n*TRX]);await p.call('setBlock',[1100]);
 const cycle=await clean('unstake of both',p.call('unstake',[],'bob'));
 assert.deepEqual(p.logs(cycle.result).filter(e=>e.name==='UnstakeStarted').map(e=>e.args.assets),[10n*TRX,20n*TRX]);assert.equal(await p.read('inFlight'),30n*TRX);
 await clean('unstake, nothing to do',p.call('unstake',[],'bob'));
 await p.fundCash(30n*TRX);await clean('funded',p.call('settleEpochs',[32],'bob'));
 await clean('a part paid',p.call('withdraw',[1,10n*TRX],'bob'));await clean('the rest paid',p.call('withdraw',[1,20n*TRX],'bob'));
 // The rewards of voting, taken while the exits need all of the cash: in the books. Nothing to take: nothing written.
 await clean('no rewards',p.call('claimVotingRewards',[1],'operator'));await clean('no rewards',p.call('collectVotingRewards',[],'bob'));
 p.setTimestamp(NOW+2n*DAY);await clean('ended',p.call('endLeases',[[name(1)]],'bob'));
 await clean('its word again',pay('bob',name(1),terms(100n*TRX,NOW+3n*DAY,3n)));
});
test('the surplus goes to a contract as to anyone; one that takes none refuses it',async()=>{
 const p=await unitPool(),holder=await p.deploy('ContractHolder',[]),refusing=await p.deploy('RefusingReceiver',[]);await p.fund(p.pool,10n*TRX);
 const x=await p.call('withdrawSurplus',[holder,4n*TRX],'operator');assert.deepEqual(p.logs(x.result).map(e=>[e.name,e.args.assets]),[['SurplusWithdrawn',4n*TRX]]);
 assert.equal(await p.balance(holder),4n*TRX);
 await p.reverts('withdrawSurplus',[refusing,TRX],'Unavailable','operator');await p.reverts('withdrawSurplus',[holder,7n*TRX],'Unavailable','operator');
 await p.reverts('withdrawSurplus',[holder,TRX],'Unauthorized','alice');assert.equal(await p.balance(p.pool),6n*TRX);
});
test('populated proxy storage survives an implementation update and old admin loses authority',async()=>{
 const p=await unitPool();await p.call('seedShares',[r.alice,100n*SHARE,100n*TRX]);
 await p.call('approve',[r.keeper,20n*SHARE],'alice');await p.call('unmint',[10n*SHARE,0],'alice');
 const next=await p.deploy('UnitPoolHarness',[r.admin,r.operator]);
 await p.call('proposeProxyAdmin',[r.bob]);await p.call('acceptProxyAdmin',[],'bob');
 await p.reverts('setImplementation',[next],'ProxyUnauthorized');
 await p.call('setImplementation',[next],'bob');
 assert.equal(await p.read('balanceOf',r.alice),90n*SHARE);
 assert.equal(await p.read('allowance',r.alice,r.keeper),20n*SHARE);
 assert.equal((await p.read('exitTickets',1)).assets,10n*TRX);
 await p.call('transferFrom',[r.alice,r.bob,SHARE],'keeper');
 assert.equal(await p.read('balanceOf',r.bob),SHARE);
});
test('offline VM deliberately does not emulate native staking',async()=>{
 const p=await unitPool();
 // A mint stakes what it takes in the same call; which needs a real TVM.
 await assert.rejects(()=>p.call('mint',[0,1],'alice',{value:TRX}),/Unsupported TRON native/);
 await assert.rejects(()=>p.call('mintFor',[r.bob,0,1],'alice',{value:TRX}),/Unsupported TRON native/);
 assert.equal(await p.read('balanceOf',r.alice),0n);assert.equal(await p.read('totalSupply'),0n);
});

test('a single admin-set operator immediately revokes the previous operator and versions its public descriptor',async()=>{
 const p=await unitPool(),key='0x0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
 assert.equal((await p.read('operator')).toLowerCase(),r.operator);assert.equal(await p.read('operatorEpoch'),1n);
 await p.reverts('setOperator',[r.keeper,key],'Unauthorized','alice');
 for(const [who,k]of [['0x'+'0'.repeat(40),'0x'],[r.keeper,'0x01'],[r.keeper,'0x04'+'11'.repeat(64)],[r.keeper,'0x02'+'00'.repeat(32)],[r.keeper,'0x02fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141']])
  await p.reverts('setOperator',[who,k],'Invalid');
 const e=await p.call('setOperator',[r.keeper,key]);
 assert.equal((await p.read('operator')).toLowerCase(),r.keeper);
 assert.equal(await p.read('operatorEpoch'),2n);assert.equal(await p.read('operatorDepositKey'),key);
 await p.reverts('testSetLease',[ORDER,r.bob,TRX,1_000_100,1],'Unauthorized','operator');
 assert.equal(p.logs(e.result).find(x=>x.name==='OperatorChanged').args.epoch,2n);
 await p.call('setOperator',[r.operator,'0x']);
 assert.equal((await p.read('operator')).toLowerCase(),r.operator);assert.equal(await p.read('operatorEpoch'),3n);
});
