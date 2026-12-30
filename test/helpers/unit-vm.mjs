// In-process EVM for the compatible Solidity logic only. No RPC, accounts file or keys.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createVM} from '@ethereumjs/vm';
import {Common,Mainnet,Hardfork} from '@ethereumjs/common';
import {createBlock} from '@ethereumjs/block';
import {createAccount,createAddressFromString,hexToBytes,bytesToHex} from '@ethereumjs/util';
import {Interface} from 'ethers';
import {buildFile} from '../../scripts/paths.mjs';
export const compiled=JSON.parse(await readFile(buildFile,'utf8'));
export const SHARE=10n**18n,TRX=1_000_000n,DAY=86400n,MAX=(1n<<256n)-1n;
export const roles=Object.fromEntries(['admin','operator','alice','bob','keeper'].map((r,i)=>[r,'0x'+String(i+1).repeat(40)]));
export const artifact=name=>compiled.output.contracts[name+'.sol'][name];
// `build`: the compiled contracts to deploy from, those of this component unless others are given.
export async function unitPool(build=compiled){
 const artifact=name=>build.output.contracts[name+'.sol'][name];
 const common=new Common({chain:Mainnet,hardfork:Hardfork.Paris});
 // TRON compiler prologues inspect attached TRC10 values; this unit context has none.
 const vm=await createVM({common,evmOpts:{customOpcodes:[0xd2,0xd3].map(opcode=>({
  opcode,opcodeName:opcode===0xd2?'CALLTOKENVALUE':'CALLTOKENID',baseFee:2,
  logicFunction:state=>state.stack.push(0n)
 }))}});
 let nativeFailure;
 vm.evm.events.on('step',step=>{if(step.opcode.name==='INVALID')nativeFailure='Unsupported TRON native opcode in offline unit VM';});
 // Every slot written, as it is after the last call that stood. `vain` names what a call
 // wrote and left as it was before: on TRON each such write is paid for, none is refunded.
 const kept=new Map();let written=new Map();
 vm.evm.events.on('step',step=>{
  if(step.opcode.name!=='SSTORE')return;
  const [value,key]=step.stack.slice(-2);
  const slot=step.address.toString()+':'+key.toString(16),before=written.get(slot)??[];
  written.set(slot,[...before,value]);
 });
 function writes(stood){
  const vain=[...written].filter(([slot,values])=>values.at(-1)===(kept.get(slot)??0n)).map(([slot])=>slot);
  if(stood)for(const [slot,values]of written)kept.set(slot,values.at(-1));
  return vain;
 }
 for(const addr of Object.values(roles))await vm.stateManager.putAccount(createAddressFromString(addr),createAccount({balance:10n**30n}));
 vm.evm.events.on('beforeMessage',message=>{
  const n=message.to?BigInt(message.to.toString()):0n;
  if(n>=0x1000000n&&n<=0x10000ffn){nativeFailure='Unsupported TRON native precompile in offline unit VM';throw Error(nativeFailure);}
 });
 let block=createBlock({header:{number:1n,timestamp:1_000_000n,gasLimit:30_000_000n,baseFeePerGas:0n}},{common,skipConsensusFormatValidation:true});
 function setTimestamp(timestamp){
  assert.ok(BigInt(timestamp)>=block.header.timestamp,'unit block time must not go backwards');
  block=createBlock({header:{number:block.header.number+1n,timestamp:BigInt(timestamp),gasLimit:30_000_000n,baseFeePerGas:0n}},{common,skipConsensusFormatValidation:true});
 }
 async function raw(data,to,role='admin',value=0n){
  const sender=createAddressFromString(roles[role]||role);
  nativeFailure=undefined;written=new Map();
  const result=await vm.evm.runCall({caller:sender,origin:sender,to:to?createAddressFromString(to):undefined,data:hexToBytes(data),value,gasLimit:25_000_000n,block});
  if(nativeFailure)throw Error(nativeFailure);
  result.vain=writes(!result.execResult.exceptionError);
  return result;
 }
 async function deploy(name,params){
  const a=artifact(name),abi=new Interface(a.abi);
  const result=await raw('0x'+a.evm.bytecode.object+abi.encodeDeploy(params).slice(2));
  assert.ok(!result.execResult.exceptionError,'deploy '+name+': '+result.execResult.exceptionError?.error);
  assert.ok(result.createdAddress);return result.createdAddress.toString();
 }
 const implementation=await deploy('UnitPoolHarness',[roles.admin,roles.operator]);
 const pool=await deploy('TronEnergyPoolProxy',[implementation,roles.admin,roles.operator]);
 const abi=new Interface([...artifact('UnitPoolHarness').abi,...artifact('TronEnergyPoolProxy').abi].filter(x=>x.type!=='constructor'));
 async function call(name,args=[],role='admin',{value=0n,to=pool}={}){
  const result=await raw(abi.encodeFunctionData(name,args),to,role,value);
  if(result.execResult.exceptionError?.error==='invalid opcode')throw Error('Unsupported TRON native opcode in offline unit VM');
  assert.ok(!result.execResult.exceptionError,name+' reverted: '+bytesToHex(result.execResult.returnValue));
  const values=abi.decodeFunctionResult(name,bytesToHex(result.execResult.returnValue));
  return {result,values,value:values.length===1?values[0]:values};
 }
 async function reverts(name,args,error,role='admin',{value=0n}={}){
  const result=await raw(abi.encodeFunctionData(name,args),pool,role,value);
  assert.ok(result.execResult.exceptionError,name+' must revert');
  assert.ok(bytesToHex(result.execResult.returnValue).startsWith(abi.getError(error).selector),name+' must revert with '+error+', not a VM/native error');
  assert.equal(result.execResult.logs?.length||0,0,'revert discards logs');
  return result;
 }
 // Another contract of the build at its own address (the rewards contract, a probe).
 function at(name,address){
  const own=new Interface(artifact(name).abi.filter(x=>x.type!=='constructor'));
  async function call(fn,args=[],role='admin',{value=0n}={}){
   const result=await raw(own.encodeFunctionData(fn,args),address,role,value);
   assert.ok(!result.execResult.exceptionError,name+'.'+fn+' reverted: '+bytesToHex(result.execResult.returnValue));
   const values=own.decodeFunctionResult(fn,bytesToHex(result.execResult.returnValue));
   return {result,values,value:values.length===1?values[0]:values};
  }
  async function reverts(fn,args,error,role='admin',{value=0n}={}){
   const result=await raw(own.encodeFunctionData(fn,args),address,role,value);
   assert.ok(result.execResult.exceptionError,name+'.'+fn+' must revert');
   assert.ok(bytesToHex(result.execResult.returnValue).startsWith(own.getError(error).selector),name+'.'+fn+' must revert with '+error);
   assert.equal(result.execResult.logs?.length||0,0,'revert discards logs');
   return result;
  }
  const read=async(fn,...args)=>(await call(fn,args)).value;
  // Only this contract's own logs, in order.
  const logs=result=>(result.execResult.logs||[]).filter(([emitter])=>bytesToHex(emitter).toLowerCase()===address.toLowerCase())
   .map(([,topics,data])=>own.parseLog({topics:topics.map(bytesToHex),data:bytesToHex(data)}));
  return {address,abi:own,call,reverts,read,logs};
 }
 async function fund(address,amount){
  const key=createAddressFromString(address),account=await vm.stateManager.getAccount(key)||createAccount({});
  account.balance+=amount;await vm.stateManager.putAccount(key,account);
 }
 async function read(name,...args){return (await call(name,args)).value;}
 async function fundCash(amount){
  const account=await vm.stateManager.getAccount(createAddressFromString(pool));account.balance+=amount;
  await vm.stateManager.putAccount(createAddressFromString(pool),account);
  await call('seedCash',[amount]);
 }
 const balance=async addr=>(await vm.stateManager.getAccount(createAddressFromString(addr)))?.balance||0n;
 const logs=result=>(result.execResult.logs||[]).map(([address,topics,data])=>abi.parseLog({topics:topics.map(bytesToHex),data:bytesToHex(data)}));
 return {vm,pool,implementation,abi,call,read,reverts,deploy,fundCash,balance,logs,setTimestamp,raw,at,fund};
}
