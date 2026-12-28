// TepRewards in the in-process EVM: the statement, what a claim pays and what it
// refuses. ecrecover and plain value transfers are ordinary EVM here.
import test from 'node:test';
import assert from 'node:assert/strict';
import {SigningKey,computeAddress,keccak256,AbiCoder,toUtf8Bytes,concat} from 'ethers';
import {unitPool,roles as r,TRX,compiled} from '../helpers/unit-vm.mjs';

// Keys of this file only: the signer of statements, and one that is not.
const signerKey=new SigningKey('0x'+'5a'.repeat(32)),signer=computeAddress(signerKey).toLowerCase();
const strangerKey=new SigningKey('0x'+'6b'.repeat(32)),stranger=computeAddress(strangerKey).toLowerCase();
const ZERO='0x'+'0'.repeat(40),TAG=keccak256(toUtf8Bytes('TEP rewards statement v1'));
// docs/REWARDS.md, computed without the contract.
function digest(contract,epoch,holder,accrued,accruedAll,expiry){
 const inner=keccak256(AbiCoder.defaultAbiCoder().encode(['bytes32','address','uint64','address','uint256','uint256','uint64'],
  [TAG,contract,epoch,holder,accrued,accruedAll,expiry]));
 return keccak256(concat([toUtf8Bytes('\x19TRON Signed Message:\n32'),inner]));
}
async function setup(){
 const p=await unitPool(),address=await p.deploy('TepRewards',[r.admin,signer]),c=p.at('TepRewards',address);
 await p.fund(signer,100n*TRX);await p.fund(stranger,100n*TRX);
 // Signed for the contract's present epoch unless another is asked for.
 async function statement(holder,accrued,accruedAll,{expiry=2_000_000n,key=signerKey,epoch,contract=address}={}){
  const s=key.sign(digest(contract,epoch??await c.read('epoch'),holder,accrued,accruedAll,expiry));
  return {holder,accrued,accruedAll,expiry,v:s.v,r:s.r,s:s.s};
 }
 const args=(st,amount,change={})=>{const x={...st,...change};return [x.holder,x.accrued,x.accruedAll,amount,x.expiry,x.v,x.r,x.s];};
 const fund=amount=>c.call('fund',[],'bob',{value:amount});
 return {p,c,address,statement,args,fund};
}
const lower=x=>String(x).toLowerCase();

test('the statement digest is the documented one, bound to the contract and its epoch',async()=>{
 const {p,c,address}=await setup(),fields=[r.alice,7n*TRX,10n*TRX,2_000_000n];
 assert.equal(await c.read('epoch'),1n);assert.equal(lower(await c.read('operator')),signer);
 const first=await c.read('statementDigest',...fields);
 assert.equal(first,digest(address,1n,...fields));
 // Every field is in it.
 for(const other of [[r.bob,7n*TRX,10n*TRX,2_000_000n],[r.alice,7n*TRX+1n,10n*TRX,2_000_000n],[r.alice,7n*TRX,10n*TRX+1n,2_000_000n],[r.alice,7n*TRX,10n*TRX,2_000_001n]]){
  const d=await c.read('statementDigest',...other);
  assert.notEqual(d,first);assert.equal(d,digest(address,1n,...other));
 }
 const twin=p.at('TepRewards',await p.deploy('TepRewards',[r.admin,signer]));
 assert.notEqual(await twin.read('statementDigest',...fields),first,'another contract, another digest');
 assert.equal(await twin.read('statementDigest',...fields),digest(twin.address,1n,...fields));
 await c.call('voidStatements');
 assert.equal(await c.read('statementDigest',...fields),digest(address,2n,...fields));
});
test('a claim pays the holder, whoever brings it, in any parts up to what the statement says',async()=>{
 const {p,c,address,statement,args,fund}=await setup();await fund(10n*TRX);
 const st=await statement(r.alice,6n*TRX,10n*TRX);
 const alice=await p.balance(r.alice),keeper=await p.balance(r.keeper);
 const x=await c.call('claim',args(st,2n*TRX),'keeper');
 assert.equal(await p.balance(r.alice)-alice,2n*TRX,'to the holder');
 assert.equal(await p.balance(r.keeper),keeper,'not to the caller');
 assert.equal(await p.balance(address),8n*TRX);
 const events=c.logs(x.result);assert.deepEqual(events.map(e=>e.name),['Claimed']);
 assert.deepEqual([lower(events[0].args.holder),events[0].args.amount,events[0].args.taken],[r.alice,2n*TRX,2n*TRX]);
 assert.equal(await c.read('taken',r.alice),2n*TRX);assert.equal(await c.read('takenByAll'),2n*TRX);
 // The same statement again, by the holder: a further part.
 const second=c.logs((await c.call('claim',args(st,3n*TRX),'alice')).result)[0];
 assert.deepEqual([second.args.amount,second.args.taken],[3n*TRX,5n*TRX]);
 assert.equal(await p.balance(r.alice)-alice,5n*TRX);
 // Never past what it says: one sun too many is refused whole, the exact rest is paid.
 await c.reverts('claim',args(st,TRX+1n),'Overdrawn','keeper');
 await c.call('claim',args(st,TRX),'keeper');
 assert.equal(await c.read('taken',r.alice),6n*TRX);assert.equal(await p.balance(r.alice)-alice,6n*TRX);
 for(const amount of [1n,TRX,6n*TRX])await c.reverts('claim',args(st,amount),'Overdrawn','keeper');
 assert.equal(await p.balance(address),4n*TRX);assert.equal(await c.read('takenByAll'),6n*TRX);
 assert.equal(await c.read('taken',r.keeper),0n);
});
test('an older statement after a newer one pays only what it still covers',async()=>{
 const {p,c,statement,args,fund}=await setup();await fund(10n*TRX);
 const old=await statement(r.alice,3n*TRX,3n*TRX),middle=await statement(r.alice,6n*TRX,7n*TRX),newer=await statement(r.alice,8n*TRX,9n*TRX);
 const alice=await p.balance(r.alice);
 await c.call('claim',args(newer,5n*TRX),'keeper');
 // 5 are taken: the one that said 3 pays nothing, the one that said 6 pays one more.
 await c.reverts('claim',args(old,1n),'Overdrawn','keeper');
 await c.reverts('claim',args(middle,TRX+1n),'Overdrawn','keeper');
 await c.call('claim',args(middle,TRX),'keeper');
 await c.reverts('claim',args(middle,1n),'Overdrawn','keeper');
 await c.call('claim',args(newer,2n*TRX),'keeper');
 await c.reverts('claim',args(newer,1n),'Overdrawn','keeper');
 assert.equal(await p.balance(r.alice)-alice,8n*TRX);assert.equal(await c.read('taken',r.alice),8n*TRX);
 // Another holder's statement is counted on its own.
 const bob=await p.balance(r.bob);
 await c.call('claim',args(await statement(r.bob,TRX,9n*TRX),TRX),'keeper');
 assert.equal(await p.balance(r.bob)-bob,TRX);assert.equal(await c.read('takenByAll'),9n*TRX);
});
test('a statement is valid through its expiry and not after',async()=>{
 const {p,c,statement,args,fund}=await setup();await fund(10n*TRX);
 const st=await statement(r.alice,5n*TRX,10n*TRX,{expiry:1_000_500n});
 p.setTimestamp(1_000_500);await c.call('claim',args(st,TRX),'keeper');
 p.setTimestamp(1_000_501);await c.reverts('claim',args(st,TRX),'Expired','keeper');
 // A longer expiry is another statement, not this one.
 await c.reverts('claim',args(st,TRX,{expiry:1_000_600n}),'Unauthorized','keeper');
 await c.call('claim',args(await statement(r.alice,5n*TRX,10n*TRX,{expiry:1_000_600n}),TRX),'keeper');
 assert.equal(await c.read('taken',r.alice),2n*TRX);
});
test('only the operator\'s signature over exactly these fields is a statement',async()=>{
 const {p,c,address,statement,args,fund}=await setup();await fund(10n*TRX);
 const st=await statement(r.alice,5n*TRX,10n*TRX);
 // Another signer, also when it is the admin of the contract or the holder's friend.
 await c.reverts('claim',args(await statement(r.alice,5n*TRX,10n*TRX,{key:strangerKey}),TRX),'Unauthorized','keeper');
 // The operator's statement for one holder is nobody else's,
 await c.reverts('claim',args(st,TRX,{holder:r.bob}),'Unauthorized','bob');
 // nor for more, for another total, or with a broken signature.
 await c.reverts('claim',args(st,TRX,{accrued:6n*TRX}),'Unauthorized','keeper');
 await c.reverts('claim',args(st,TRX,{accruedAll:9n*TRX}),'Unauthorized','keeper');
 for(const v of [0,1,26,29])await c.reverts('claim',args(st,TRX,{v}),'Unauthorized','keeper');
 await c.reverts('claim',args(st,TRX,{v:st.v===27?28:27}),'Unauthorized','keeper');
 await c.reverts('claim',args(st,TRX,{s:st.r}),'Unauthorized','keeper');
 // A statement of the same operator for another rewards contract.
 const twin=await p.deploy('TepRewards',[r.admin,signer]);
 await c.reverts('claim',args(await statement(r.alice,5n*TRX,10n*TRX,{contract:twin}),TRX),'Unauthorized','keeper');
 // Nothing to pay and nobody to pay are refused before the signature is looked at.
 await c.reverts('claim',args(st,0n),'Invalid','keeper');
 await c.reverts('claim',args(st,TRX,{holder:ZERO}),'Invalid','keeper');
 assert.equal(await c.read('takenByAll'),0n);assert.equal(await p.balance(address),10n*TRX);
 await c.call('claim',args(st,TRX),'keeper');
});
test('no more can be accrued than came in: an unbacked total stops the claim',async()=>{
 const {p,c,address,statement,args,fund}=await setup();await fund(10n*TRX);
 await c.reverts('claim',args(await statement(r.alice,5n*TRX,10n*TRX+1n),1n),'Unbacked','keeper');
 await c.call('claim',args(await statement(r.alice,5n*TRX,10n*TRX),5n*TRX),'keeper');
 // What was paid out still counts as having come in.
 assert.equal(await p.balance(address),5n*TRX);
 await c.reverts('claim',args(await statement(r.bob,5n*TRX,10n*TRX+1n),1n),'Unbacked','keeper');
 const over=await statement(r.bob,6n*TRX,10n*TRX);
 await c.call('claim',args(over,5n*TRX),'keeper');
 assert.equal(await p.balance(address),0n);assert.equal(await c.read('takenByAll'),10n*TRX);
 // Statements that together say more than their total: the contract pays only what it has.
 await c.reverts('claim',args(over,TRX),'Unavailable','keeper');
 assert.equal(await c.read('taken',r.bob),5n*TRX);assert.equal(await c.read('takenByAll'),10n*TRX);
 // New income backs a larger total again.
 await fund(2n*TRX);
 await c.reverts('claim',args(await statement(r.alice,7n*TRX,12n*TRX+1n),TRX),'Unbacked','keeper');
 await c.call('claim',args(await statement(r.alice,7n*TRX,12n*TRX),2n*TRX),'keeper');
 assert.equal(await c.read('taken',r.alice),7n*TRX);
});
test('the contract never pays itself: its own TRX cannot be turned into "taken" that never left',async()=>{
 const {p,c,address,statement,args,fund}=await setup();await fund(10n*TRX);
 // TEP sent to the rewards contract would earn it a statement like any holder's.
 const own=await statement(address,4n*TRX,10n*TRX);
 await c.reverts('claim',args(own,TRX),'Invalid','keeper');
 assert.equal(await c.read('taken',address),0n);assert.equal(await c.read('takenByAll'),0n);assert.equal(await p.balance(address),10n*TRX);
 // So what came in stays the bound: balance + taken is still exactly the income.
 await c.call('claim',args(await statement(r.alice,6n*TRX,10n*TRX),6n*TRX),'keeper');
 assert.equal(await p.balance(address)+await c.read('takenByAll'),10n*TRX);
 await c.reverts('claim',args(await statement(r.bob,TRX,10n*TRX+1n),TRX),'Unbacked','keeper');
});
test('voiding statements and changing the operator are the admin\'s, and both void what was signed before',async()=>{
 const {c,statement,args,fund}=await setup();await fund(10n*TRX);
 const first=await statement(r.alice,5n*TRX,10n*TRX);
 await c.call('claim',args(first,TRX),'keeper');
 for(const role of [signer,'alice','operator'])await c.reverts('voidStatements',[],'Unauthorized',role);
 let e=c.logs((await c.call('voidStatements')).result);
 assert.deepEqual([e.length,e[0].name,e[0].args.epoch],[1,'StatementsVoided',2n]);assert.equal(await c.read('epoch'),2n);
 await c.reverts('claim',args(first,TRX),'Unauthorized','keeper');
 // What was taken stays taken: a statement of the new epoch pays the rest only.
 const second=await statement(r.alice,5n*TRX,10n*TRX);
 await c.reverts('claim',args(second,4n*TRX+1n),'Overdrawn','keeper');
 await c.call('claim',args(second,TRX),'keeper');

 for(const role of [signer,'alice',stranger])await c.reverts('setOperator',[stranger],'Unauthorized',role);
 await c.reverts('setOperator',[ZERO],'Invalid');await c.reverts('setOperator',[c.address],'Invalid');
 e=c.logs((await c.call('setOperator',[stranger])).result);
 assert.deepEqual([e.length,e[0].name,lower(e[0].args.previous),lower(e[0].args.current),e[0].args.epoch],[1,'OperatorSet',signer,stranger,3n]);
 assert.equal(lower(await c.read('operator')),stranger);assert.equal(await c.read('epoch'),3n);
 // Nothing of the previous operator is valid, whichever epoch it names; nor the new one's for an epoch gone by.
 await c.reverts('claim',args(second,TRX),'Unauthorized','keeper');
 await c.reverts('claim',args(await statement(r.alice,5n*TRX,10n*TRX),TRX),'Unauthorized','keeper');
 await c.reverts('claim',args(await statement(r.alice,5n*TRX,10n*TRX,{key:strangerKey,epoch:2n}),TRX),'Unauthorized','keeper');
 await c.call('claim',args(await statement(r.alice,5n*TRX,10n*TRX,{key:strangerKey}),3n*TRX),'keeper');
 assert.equal(await c.read('taken',r.alice),5n*TRX);
 // The exclusion list went with the role.
 await c.reverts('setExcluded',[r.bob,true],'Unauthorized',signer);
 await c.call('setExcluded',[r.bob,true],stranger);
});
test('the exclusion list is the operator\'s and every change of it is an event',async()=>{
 const {c}=await setup();
 assert.equal(await c.read('excluded',r.bob),false);
 for(const role of ['admin','alice','bob'])await c.reverts('setExcluded',[r.bob,true],'Unauthorized',role);
 let e=c.logs((await c.call('setExcluded',[r.bob,true],signer)).result);
 assert.deepEqual([e.length,e[0].name,lower(e[0].args.account),e[0].args.excluded],[1,'ExclusionSet',r.bob,true]);
 assert.equal(await c.read('excluded',r.bob),true);assert.equal(await c.read('excluded',r.alice),false);
 // Only a change is recorded: the event stream is the list.
 await c.reverts('setExcluded',[r.bob,true],'Invalid',signer);
 await c.reverts('setExcluded',[r.alice,false],'Invalid',signer);
 await c.reverts('setExcluded',[ZERO,true],'Invalid',signer);
 e=c.logs((await c.call('setExcluded',[r.bob,false],signer)).result);
 assert.deepEqual([lower(e[0].args.account),e[0].args.excluded],[r.bob,false]);
 assert.equal(await c.read('excluded',r.bob),false);
});
test('an excluded holder still takes what was accrued to it',async()=>{
 const {p,c,statement,args,fund}=await setup();await fund(10n*TRX);
 await c.call('setExcluded',[r.alice,true],signer);
 const alice=await p.balance(r.alice);
 await c.call('claim',args(await statement(r.alice,2n*TRX,10n*TRX),2n*TRX),'keeper');
 assert.equal(await p.balance(r.alice)-alice,2n*TRX);
});
test('fund() records who added rewards; a bare transfer is taken without a record',async()=>{
 const {p,c,address}=await setup();
 await c.reverts('fund',[],'Invalid','bob');
 const x=await c.call('fund',[],'bob',{value:3n*TRX}),e=c.logs(x.result);
 assert.deepEqual([e.length,e[0].name,lower(e[0].args.from),e[0].args.amount],[1,'Funded',r.bob,3n*TRX]);
 assert.equal(await p.balance(address),3n*TRX);
 // The pool's way in: a plain transfer, no code run, nothing logged.
 const bare=await p.raw('0x',address,'alice',2n*TRX);
 assert.ok(!bare.execResult.exceptionError);assert.equal(bare.execResult.logs?.length||0,0);
 assert.equal(await p.balance(address),5n*TRX);
 // Neither changes what anyone has taken.
 assert.equal(await c.read('takenByAll'),0n);
});
test('a holder that refuses TRX gets nothing and loses nothing; the others are paid',async()=>{
 const {p,c,address,statement,args,fund}=await setup();await fund(10n*TRX);
 const code=compiled.output.contracts['RefusingReceiver.sol'].RefusingReceiver.evm.bytecode.object;
 const refusing=(await p.raw('0x'+code)).createdAddress.toString();
 const st=await statement(refusing,4n*TRX,10n*TRX);
 await c.reverts('claim',args(st,TRX),'Unavailable','keeper');
 assert.equal(await c.read('taken',refusing),0n);assert.equal(await c.read('takenByAll'),0n);
 assert.equal(await p.balance(address),10n*TRX);
 await c.call('claim',args(await statement(r.alice,6n*TRX,10n*TRX),6n*TRX),'keeper');
 assert.equal(await p.balance(address),4n*TRX);
});
test('the rewards admin is handed over in two steps; the roles at deployment must be real',async()=>{
 const {p,c}=await setup();
 assert.equal(lower(await c.read('admin')),r.admin);
 for(const role of [signer,'bob'])await c.reverts('proposeAdmin',[r.bob],'Unauthorized',role);
 await c.reverts('proposeAdmin',[c.address],'Invalid');
 await c.reverts('acceptAdmin',[],'Unauthorized','bob');
 let e=c.logs((await c.call('proposeAdmin',[r.bob])).result);
 assert.deepEqual([e[0].name,lower(e[0].args.admin),lower(e[0].args.proposed)],['AdminTransferStarted',r.admin,r.bob]);
 assert.equal(lower(await c.read('pendingAdmin')),r.bob);assert.equal(lower(await c.read('admin')),r.admin,'nothing changes until it is accepted');
 await c.reverts('acceptAdmin',[],'Unauthorized','alice');
 // Replaced, then cancelled: neither nominee can take it.
 await c.call('proposeAdmin',[r.alice]);await c.reverts('acceptAdmin',[],'Unauthorized','bob');
 await c.call('proposeAdmin',[ZERO]);
 for(const role of ['alice','bob','admin'])await c.reverts('acceptAdmin',[],'Unauthorized',role);
 await c.call('proposeAdmin',[r.bob]);
 e=c.logs((await c.call('acceptAdmin',[],'bob')).result);
 assert.deepEqual([e[0].name,lower(e[0].args.previous),lower(e[0].args.current)],['AdminTransferred',r.admin,r.bob]);
 assert.equal(lower(await c.read('admin')),r.bob);assert.equal(await c.read('pendingAdmin'),ZERO);
 await c.reverts('acceptAdmin',[],'Unauthorized','bob');
 // The old admin has no say any more; the new one has.
 await c.reverts('voidStatements',[],'Unauthorized');await c.reverts('setOperator',[stranger],'Unauthorized');
 await c.reverts('proposeAdmin',[r.admin],'Unauthorized');
 await c.call('voidStatements',[],'bob');
 // The admin does not sign statements and the operator does not administer.
 assert.equal(lower(await c.read('operator')),signer);
 for(const [admin,operator]of [[ZERO,signer],[r.admin,ZERO]])
  await assert.rejects(()=>p.deploy('TepRewards',[admin,operator]),/deploy TepRewards/);
});
