import test from 'node:test';
import assert from 'node:assert/strict';
import {Interface} from 'ethers';
import {EventIndex,canonical,activeHolders} from '../helpers/event-state.mjs';
import {compiled,roles as r} from '../helpers/unit-vm.mjs';
const pool='0x'+'a'.repeat(40),other='0x'+'b'.repeat(40),zero='0x'+'0'.repeat(40);
const abi=new Interface(compiled.output.contracts['TronEnergyPool.sol'].TronEnergyPool.abi);
function log(name,args,address=pool){
 const e=abi.encodeEventLog(abi.getEvent(name),args);
 return {address:address.slice(2),topics:e.topics,data:e.data};
}
function block(num,logs=[],result='SUCCESS'){
 return {block:{blockID:'block-'+num,block_header:{raw_data:{number:num,parentHash:'block-'+(num-1)}},transactions:[{txID:'tx-'+num}]},
 infos:[{id:'tx-'+num,receipt:{result},log:logs}]};
}
const apply=(index,b)=>index.applyBlock(b.block,b.infos);
test('event reducer restores balances and finite allowance in transaction/log order',()=>{
 const i=new EventIndex(pool,10);
 apply(i,block(10,[log('Transfer',[zero,r.alice,100]),log('Approval',[r.alice,r.keeper,30])]));
 apply(i,block(11,[log('Approval',[r.alice,r.keeper,20]),log('Transfer',[r.alice,r.bob,10]),log('Transfer',[r.alice,r.alice,3])]));
 assert.equal(i.state.supply,100n);assert.equal(i.state.balances[canonical(r.alice)],90n);
 assert.equal(i.state.balances[canonical(r.bob)],10n);
 assert.equal(i.state.allowances[canonical(r.alice)+'/'+canonical(r.keeper)],20n);
 assert.equal(activeHolders(i).length,2);
});
test('checkpoint restart equals replay; duplicate, gap and fork handling are explicit',()=>{
 const one=block(10,[log('Transfer',[zero,r.alice,100])]),two=block(11,[log('Transfer',[r.alice,r.bob,10])]);
 const i=new EventIndex(pool,10);apply(i,one);
 const resumed=new EventIndex(pool,10,i.checkpoint());apply(resumed,two);apply(i,two);assert.deepEqual(resumed.state,i.state);
 const saved=i.checkpoint();apply(i,two);assert.equal(i.checkpoint(),saved);
 assert.throws(()=>apply(i,block(13)),/missing block/);
 const fork=block(12);fork.block.block_header.raw_data.parentHash='wrong';assert.throws(()=>apply(i,fork),/fork/);
 const changed=structuredClone(one);changed.block.blockID='changed';assert.throws(()=>apply(i,changed),/changed historical block/);
});
test('failed and foreign receipts do not mutate state; an incomplete block commits nothing',()=>{
 const i=new EventIndex(pool,10);
 apply(i,block(10,[log('Transfer',[zero,r.alice,100])],'REVERT'));
 apply(i,block(11,[log('Transfer',[zero,r.alice,100],other)]));
 assert.equal(i.state.supply,0n);
 const before=i.checkpoint(),missing=block(12);
 assert.throws(()=>i.applyBlock(missing.block,[]),/missing transaction receipt/);assert.equal(i.checkpoint(),before);
 const malformed=block(12,[log('Transfer',[zero,r.alice,100]),log('LeaseEnded',['0x'+'a1'.repeat(32),r.alice,1,100])]);
 assert.throws(()=>apply(i,malformed));assert.equal(i.checkpoint(),before);
});
test('a mint is in the balance with its own event, and so is an exit turned back',()=>{
 const i=new EventIndex(pool,10),alice=canonical(r.alice);
 // Transfer and Minted in one transaction.
 apply(i,block(10,[log('Transfer',[zero,r.alice,100]),log('Minted',[r.alice,70,100]),log('Staked',[1,70])]));
 assert.equal(i.state.balances[alice],100n);assert.equal(i.state.supply,100n);
 assert.deepEqual(i.state.minted,{count:1,assets:70n,shares:100n});
 // An exit turned back is a mint too.
 apply(i,block(11,[log('Transfer',[r.alice,zero,40]),log('Unminted',[1,r.alice,40,28,1]),
  log('Transfer',[zero,r.alice,39]),log('Minted',[r.alice,28,39]),log('ExitCancelled',[1,r.alice,28])]));
 assert.equal(i.state.balances[alice],99n);assert.equal(i.state.exits[1].closed,'cancelled');
 assert.deepEqual(i.state.minted,{count:2,assets:98n,shares:139n});
 const before=i.checkpoint();
 // A checkpoint carries all of it across a restart.
 const resumed=new EventIndex(pool,10,before);assert.deepEqual(resumed.state,i.state);
});
test('the rewards contract and what each paid delegation gave it are restored from events',()=>{
 const i=new EventIndex(pool,10),rewards='0x'+'c'.repeat(40),next='0x'+'d'.repeat(40),order='0x'+'a1'.repeat(32),second='0x'+'b2'.repeat(32);
 const o=order.slice(2),where=canonical(rewards);
 apply(i,block(10,[log('RewardsContractSet',[zero,rewards])]));
 assert.equal(i.state.rewards,where);
 apply(i,block(11,[log('LeaseSet',[order,r.alice,1,10,100]),log('DelegationPaid',[r.bob,r.operator,0,1000,order]),log('RewardsPaid',[order,rewards,250])]));
 // A payment that gives nothing to rewards has no RewardsPaid.
 apply(i,block(12,[log('LeaseSet',[second,r.alice,1,10,100]),log('DelegationPaid',[r.bob,r.operator,0,400,second])]));
 apply(i,block(13,[log('LeaseSet',[order,r.alice,1,20,100]),log('DelegationPaid',[r.bob,r.operator,1,600,order]),log('RewardsPaid',[order,rewards,600])]));
 assert.equal(i.state.paid[o],1600n,'fee is the whole payment');assert.equal(i.state.paid[second.slice(2)],400n);
 assert.equal(i.state.rewardsByOrder[o],850n);assert.equal(i.state.rewardsByOrder[second.slice(2)],undefined);
 assert.equal(i.state.rewardsPaid[where],850n);
 // Two orders of one deposit: each counts its own paid parts.
 assert.equal(i.state.paidParts[o],2n);assert.equal(i.state.paidParts[second.slice(2)],1n);
 // The admin names another contract: later payments are counted to it, earlier ones stay.
 apply(i,block(14,[log('RewardsContractSet',[rewards,next])]));
 apply(i,block(15,[log('DelegationPaid',[r.bob,r.operator,2,100,order]),log('RewardsPaid',[order,next,40])]));
 assert.equal(i.state.rewardsPaid[where],850n);assert.equal(i.state.rewardsPaid[canonical(next)],40n);
 // A history that pays a contract the pool does not name, or names a wrong previous one, is broken.
 const before=i.checkpoint();
 assert.throws(()=>apply(i,block(16,[log('RewardsPaid',[order,rewards,1])])),/contract the pool names/);
 assert.throws(()=>apply(i,block(16,[log('RewardsContractSet',[rewards,zero])])),/previous rewards contract/);
 assert.equal(i.checkpoint(),before);
 apply(i,block(16,[log('RewardsContractSet',[next,zero])]));assert.equal(i.state.rewards,canonical(zero));
});

test('lease replay keeps each order of one receiver apart and its record after it ends',()=>{
 const i=new EventIndex(pool,10),first='0x'+'a1'.repeat(32),second='0x'+'b2'.repeat(32),who=canonical(r.alice);
 const a=first.slice(2),b=second.slice(2);
 apply(i,block(10,[log('LeaseSet',[first,r.alice,1,10,100]),log('LeaseSet',[second,r.alice,1,7,150])]));
 assert.deepEqual(i.state.leases[a],{receiver:who,resource:1n,amount:10n,expiry:100n});
 apply(i,block(11,[log('LeaseEnded',[first,r.alice,1,10])]));
 assert.deepEqual(i.state.leases[a],{receiver:who,resource:1n,amount:0n,expiry:100n});
 assert.deepEqual(i.state.leases[b],{receiver:who,resource:1n,amount:7n,expiry:150n},'the other order is untouched');
 // A later fill of the ended order writes its record again.
 apply(i,block(12,[log('LeaseSet',[first,r.alice,1,20,200])]));
 assert.deepEqual(i.state.leases[a],{receiver:who,resource:1n,amount:20n,expiry:200n});
 // An end that does not match what the order held is a broken history.
 assert.throws(()=>apply(i,block(13,[log('LeaseEnded',[second,r.alice,1,8])])),/ended lease amount/);
});
