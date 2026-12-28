// The count of what TEP holders are owed (test/helpers/rewards-oracle.mjs) on
// blocks made here: no chain. Blocks are 3 s apart, a period is 15 s, so
// blocks 5, 10, 15… are snapshots.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Interface} from 'ethers';
import {accrue} from '../helpers/rewards-oracle.mjs';

const json=lines=>new Interface(lines).fragments.map(f=>JSON.parse(f.format('json')));
const poolAbi=json(['event Transfer(address indexed from,address indexed to,uint256 value)',
 'event RewardsContractSet(address indexed previous,address indexed current)',
 'event RewardsPaid(bytes32 indexed order,address indexed rewards,uint256 amount)',
 'event LeaseSet(bytes32 indexed order,address indexed receiver,uint8 resource,uint128 amount,uint64 expiry)',
 'event DelegationPaid(address indexed deposit,address indexed operator,uint256 nonce,uint256 fee,bytes32 indexed order)',
 'event Staked(uint256 epoch,uint256 amount)']);
const rewardsAbi=json(['event Funded(address indexed from,uint256 amount)','event Claimed(address indexed holder,uint256 amount,uint256 taken)']);
const pools=new Interface(poolAbi),rewardsOf=new Interface(rewardsAbi);
const evm=byte=>'0x'+byte.repeat(20),key=byte=>'41'+byte.repeat(20);
const POOL='aa',REWARDS='bb',A='11',B='22',ZERO='00',ORDER='0x'+'0d'.repeat(32),OTHER='0x'+'0e'.repeat(32);
const log=(from,iface,name,args)=>{const made=iface.encodeEventLog(name,args);return {address:from.repeat(20),topics:made.topics.map(t=>t.slice(2)),data:made.data.slice(2)};};
const pool=(name,...args)=>log(POOL,pools,name,args),funded=amount=>log(REWARDS,rewardsOf,'Funded',[evm(A),amount]);
const lease=(expiry,order=ORDER)=>pool('LeaseSet',order,evm(B),1,5,expiry);
const payment=(order=ORDER)=>pool('DelegationPaid',evm(B),evm(B),1,300,order);
const part=(amount=100n,order=ORDER)=>pool('RewardsPaid',order,evm(REWARDS),amount);
const moved=(from,to,value)=>pool('Transfer',evm(from),evm(to),value);
// `txs`: block number -> its transactions, each a list of logs.
function chain(txs){
 return {fullNode:{request:async(path,{num})=>{
  const mine=(txs[num]||[]).map((logs,i)=>({id:'tx'+num+'-'+i,receipt:{result:'SUCCESS'},log:logs}));
  if(path==='wallet/gettransactioninfobyblocknum')return mine;
  return {blockID:'block'+num,block_header:{raw_data:{number:num,timestamp:num*3000}},transactions:mine.map(info=>({txID:info.id}))};
 }}};
}
const begun=[[moved(ZERO,A,1n),pool('RewardsContractSet',evm(ZERO),evm(REWARDS))]];
const count=(txs,toBlock)=>accrue({node:chain({1:begun,...txs}),pool:key(POOL),rewards:key(REWARDS),fromBlock:1,toBlock,period:15,poolAbi,rewardsAbi});
const of=(counted,who)=>counted.accrued.get(key(who))||0n;

test('a rental\'s part is of the periods its lease has left, of who holds in each',async()=>{
 // Paid at second 21 of a lease ending at 61: three periods, 34, 33 and 33.
 const txs={7:[[lease(61),payment(),part()]],11:[[moved(A,B,1n)]]};
 let c=await count(txs,9);
 assert.deepEqual([of(c,A),c.scheduled,c.unshared,c.income],[0n,100n,0n,100n]);
 c=await count(txs,10);assert.deepEqual([of(c,A),c.scheduled],[34n,66n]);
 c=await count(txs,15);assert.deepEqual([of(c,A),of(c,B),c.scheduled],[67n,0n,33n]);
 c=await count(txs,20);assert.deepEqual([of(c,A),of(c,B),c.scheduled,c.carried],[67n,33n,0n,0n]);
 // A part paid in a snapshot's own block begins with its period; what is funded beside it is of this snapshot.
 c=await count({10:[[lease(60),payment(),part(21n)],[funded(7n)]]},10);
 assert.deepEqual([of(c,A),c.scheduled,c.unshared],[7n,21n,0n]);
 c=await count({10:[[lease(60),payment(),part(21n)],[funded(7n)]]},15);
 assert.deepEqual([of(c,A),c.scheduled],[18n,10n]);
});

test('the rule holds from the first period: a part paid before any snapshot waits for the first to share it',async()=>{
 // Paid at second 6 of a lease ending at 36: periods 0 and 1, 11 and 10.
 const txs={2:[[lease(36),payment(),part(21n)]]};
 let c=await count(txs,5);
 assert.deepEqual([of(c,A),c.scheduled,c.carried,c.accruedAll],[0n,10n,11n,0n]);
 c=await count(txs,10);
 assert.deepEqual([of(c,A),c.scheduled,c.carried,c.accruedAll,c.income],[21n,0n,0n,21n,21n]);
});

test('two whole chains of one order have each its own end, in one transaction or in two',async()=>{
 for(const at7 of [[[lease(30),payment(),part(),lease(61),payment(),part()]],[[lease(30),payment(),part()],[lease(61),payment(),part()]]]){
  const c=await count({7:at7},10);
  assert.deepEqual([of(c,A),c.scheduled,c.paid],[134n,66n,200n]);
 }
});

test('a part without the lease and the payment of its order right before it in its own transaction is refused',async()=>{
 const whole=[lease(61),payment(),part()];
 const wrong={
  'the pair again without its lease':[[...whole,payment(),part()]],
  'the part again':[[...whole,part()]],
  'the lease in the transaction before':[[lease(61)],[payment(),part()]],
  'the payment in the transaction before':[[lease(61),payment()],[part()]],
  'no payment':[[lease(61),part()]],
  'no lease':[[payment(),part()]],
  'an event of the pool between the lease and the payment':[[lease(61),moved(A,A,0n),payment(),part()]],
  'an event of the pool between the payment and the part':[[lease(61),payment(),pool('Staked',1n,1n),part()]],
  'the lease of another order':[[lease(61,OTHER),payment(),part()]],
  'the payment of another order':[[lease(61),payment(OTHER),part()]],
  'the part of another order':[[lease(61),payment(),part(100n,OTHER)]],
  'a lease that has ended':[[lease(21),payment(),part()]],
 };
 for(const [name,at7] of Object.entries(wrong))await assert.rejects(count({7:at7},10),/rewards part|lease that has ended/,name);
 // What another contract emits between them is no event of the pool.
 const c=await count({7:[[lease(61),funded(1n),payment(),part()]]},10);
 assert.deepEqual([of(c,A),c.scheduled],[35n,66n]);
});

test('a payment without a part is no income, and what is funded is of the next snapshot whole',async()=>{
 const c=await count({7:[[lease(61),payment()],[funded(9n)]]},10);
 assert.deepEqual([of(c,A),c.scheduled,c.income,c.paid,c.funded],[9n,0n,9n,0n,9n]);
});
