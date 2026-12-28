import test from 'node:test';
import assert from 'node:assert/strict';
import {Interface,AbiCoder,id} from 'ethers';
import {createAddressFromString,hexToBytes,bytesToHex} from '@ethereumjs/util';
import {unitPool,roles as r,SHARE,TRX,artifact} from '../helpers/unit-vm.mjs';

const topic=id('Transfer(address,address,uint256)');
const calls=[
 ['name',[]],['symbol',[]],['decimals',[]],['totalSupply',[]],
 ['balanceOf',[r.alice]],['allowance',[r.alice,r.keeper]],
 ['approve',[r.keeper,1n]],['transfer',[r.bob,1n]],
 ['transferFrom',[r.alice,r.bob,1n]]
];
const tokenAbi=new Interface(artifact('TronEnergyPool').abi);
const proxyAbi=new Interface(artifact('TronEnergyPoolProxy').abi);
async function raw(p,data,{role='alice',to=p.pool,isStatic=false}={}){
 const caller=createAddressFromString(r[role]||role);
 return p.vm.evm.runCall({caller,origin:caller,to:createAddressFromString(to),
  data:hexToBytes(data),value:0n,isStatic,gasLimit:25_000_000n});
}

test('the proxy has executable standard selectors and truthful static event metadata without storage',async()=>{
 const compiled=artifact('TronEnergyPoolProxy'),runtime=compiled.evm.deployedBytecode.object.toLowerCase();
 assert.equal(compiled.storageLayout.storage.length,0);
 for(const [name]of calls){
  const fn=proxyAbi.getFunction(name);
  assert.equal(fn.stateMutability,'nonpayable','delegatecall wrapper ABI is explicitly non-view');
  assert.ok(runtime.includes(fn.selector.slice(2)),name+' has a runtime dispatcher selector');
  assert.equal(fn.selector,tokenAbi.getFunction(name).selector);
 }
 const topicSelector=proxyAbi.getFunction('transferEventTopic').selector;
 assert.ok(!artifact('TronEnergyPool').abi.filter(x=>x.type==='function')
  .some(x=>tokenAbi.getFunction(x.name).selector===topicSelector),'the metadata selector cannot shadow pool logic');
 assert.ok(runtime.includes(topic.slice(2)));
 const p=await unitPool(),result=await raw(p,proxyAbi.encodeFunctionData('transferEventTopic'),{isStatic:true});
 assert.ok(!result.execResult.exceptionError);
 assert.equal(proxyAbi.decodeFunctionResult('transferEventTopic',bytesToHex(result.execResult.returnValue))[0],topic);
 assert.equal(result.execResult.logs?.length||0,0,'topic metadata emits no Transfer');
});

test('proxy token reads use only delegated state and work under genuine STATICCALL',async()=>{
 const p=await unitPool();
 await p.call('seedShares',[r.alice,20n*SHARE,20n*TRX]);
 await p.call('approve',[r.keeper,7n*SHARE],'alice');
 const expected={name:'Tron Energy Pool',symbol:'TEP',decimals:18n,
  totalSupply:20n*SHARE,balanceOf:20n*SHARE,allowance:7n*SHARE};
 for(const [name,args]of calls.slice(0,6)){
  const result=await raw(p,tokenAbi.encodeFunctionData(name,args),{isStatic:true});
  assert.ok(!result.execResult.exceptionError,name+' must remain a genuine static read');
  assert.equal(tokenAbi.decodeFunctionResult(name,bytesToHex(result.execResult.returnValue))[0],expected[name]);
  assert.equal(result.execResult.logs?.length||0,0);
 }
 assert.equal((await p.call('balanceOf',[r.alice],'admin',{to:p.implementation})).value,0n);
 assert.equal((await p.call('allowance',[r.alice,r.keeper],'admin',{to:p.implementation})).value,0n);
 assert.equal((await p.call('totalSupply',[],'admin',{to:p.implementation})).value,0n);
 for(const [name,args]of calls.slice(6)){
  const result=await raw(p,tokenAbi.encodeFunctionData(name,args),{isStatic:true,
   role:name==='transferFrom'?'keeper':'alice'});
  assert.ok(result.execResult.exceptionError,name+' may not mutate through STATICCALL');
  assert.equal(result.execResult.logs?.length||0,0);
 }
 assert.equal(await p.read('balanceOf',r.alice),20n*SHARE);
 assert.equal(await p.read('balanceOf',r.bob),0n);
 assert.equal(await p.read('allowance',r.alice,r.keeper),7n*SHARE);
});

test('standard transfer and allowance forwarding preserve callers and emit exactly one implementation event',async()=>{
 const p=await unitPool();
 await p.call('seedShares',[r.alice,20n*SHARE,20n*TRX]);
 const admin=await p.read('proxyAdmin'),implementation=await p.read('implementation');
 for(const [to,value]of [[r.bob,3n*SHARE],[r.alice,SHARE],[r.bob,0n]]){
  const result=await p.call('transfer',[to,value],'alice');
  assert.equal(result.value,true);
  const logs=p.logs(result.result).filter(x=>x.name==='Transfer');
  assert.equal(logs.length,1);
  assert.equal(logs[0].args.from.toLowerCase(),r.alice);
  assert.equal(logs[0].args.to.toLowerCase(),to);
  assert.equal(logs[0].args.value,value);
  const entry=result.result.execResult.logs.find(([,topics])=>bytesToHex(topics[0])===topic);
  assert.equal(bytesToHex(entry[0]).toLowerCase(),p.pool.toLowerCase(),'event belongs to proxy');
 }
 const approved=await p.call('approve',[r.keeper,7n*SHARE],'alice');
 assert.equal(approved.value,true);
 assert.equal(p.logs(approved.result).filter(x=>x.name==='Approval').length,1);
 const moved=await p.call('transferFrom',[r.alice,r.bob,2n*SHARE],'keeper');
 assert.equal(moved.value,true);
 assert.equal(p.logs(moved.result).filter(x=>x.name==='Transfer').length,1);
 assert.equal(p.logs(moved.result).filter(x=>x.name==='Approval').length,1);
 assert.equal(await p.read('allowance',r.alice,r.keeper),5n*SHARE);
 assert.equal(await p.read('balanceOf',r.alice),15n*SHARE);
 assert.equal(await p.read('balanceOf',r.bob),5n*SHARE);
 assert.equal(await p.read('totalSupply'),20n*SHARE);
 assert.equal(await p.read('proxyAdmin'),admin);
 assert.equal(await p.read('implementation'),implementation);
 await p.reverts('setImplementation',[implementation],'ProxyUnauthorized','alice');
});

test('all token wrappers tail-forward exact calldata, sender, address, opaque return and revert bytes',async()=>{
 const p=await unitPool(),probe=await p.deploy('ProxyTokenForwardingProbe',[]);
 await p.call('setImplementation',[probe]);
 const coder=AbiCoder.defaultAbiCoder();
 for(const [name,args]of calls){
  const canonical=tokenAbi.encodeFunctionData(name,args);
  // Solc accepts trailing calldata; it must reach the implementation unchanged.
  for(const suffix of ['01020304','ff']){
   const data=canonical+suffix;
   const result=await raw(p,data);
   const expected=coder.encode(['address','address','uint256','bytes'],[r.alice,p.pool,0n,data]);
   assert.equal(bytesToHex(result.execResult.returnValue),expected,name+' must preserve opaque bytes');
   assert.equal(Boolean(result.execResult.exceptionError),suffix==='ff',name+' must preserve revert outcome');
   assert.equal(result.execResult.logs?.length||0,0);
  }
 }
});
