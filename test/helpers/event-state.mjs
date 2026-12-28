// The state of a pool restored from its events alone. A verifier for tests, not an indexer:
// a gap or a fork stops it.
import {TronWeb} from 'tronweb';
import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {buildFile} from '../../scripts/paths.mjs';
const compiled=JSON.parse(await readFile(buildFile,'utf8'));
export const canonical=a=>'41'+String(String(a).startsWith('T')?TronWeb.address.toHex(a):a).replace(/^0x/,'').toLowerCase().slice(-40);
const ZERO=canonical('0'.repeat(40));
const schemas=new Map();
for(const name of ['TronEnergyPool','TronEnergyPoolProxy'])
 for(const e of compiled.output.contracts[name+'.sol'][name].abi.filter(x=>x.type==='event')){
  // The verifier models scalar token/ticket/lease/role events; SR vote arrays are outside its scope.
  if(e.inputs.some(x=>! /^(address|bool|uint[0-9]*|bytes32)$/.test(x.type)))continue;
  schemas.set(TronWeb.sha3(e.name+'('+e.inputs.map(x=>x.type).join(',')+')').slice(2).toLowerCase(),e);
 }
function decoded(log){
 const e=schemas.get(log.topics?.[0]?.replace(/^0x/,'').toLowerCase());if(!e)return null;
 const args={};let topic=1,word=0;const data=(log.data||'').replace(/^0x/,'');
 for(const p of e.inputs){
  const hex=(p.indexed?log.topics[topic++]:data.slice(64*word++,64*word))?.replace(/^0x/,'');
  assert.equal(hex?.replace(/^0x/,'').length,64,e.name+' event word');
  args[p.name]=p.type==='address'?canonical(hex):p.type==='bytes32'?hex.toLowerCase():p.type==='bool'?BigInt('0x'+hex)!==0n:BigInt('0x'+hex);
 }
 return {name:e.name,args};
}
const epoch=(s,id)=>s.epochs[id]??=( {outstanding:0n,isSealed:false,ready:false,deleted:false} );
function reduce(s,{name,args:x}){
 switch(name){
 case 'Transfer':
  if(x.from===ZERO)s.supply+=x.value;
  else {s.balances[x.from]=(s.balances[x.from]||0n)-x.value;assert.ok(s.balances[x.from]>=0n,'event balance nonnegative');}
  if(x.to===ZERO)s.supply-=x.value;
  else s.balances[x.to]=(s.balances[x.to]||0n)+x.value;
  break;
 case 'Approval':s.allowances[x.owner+'/'+x.spender]=x.value;break;
 // A mint issues its TEP in the same transaction: the Transfer before it carries
 // the balance, this is the record of what was paid for them.
 case 'Minted':
  s.minted??={count:0,assets:0n,shares:0n};s.minted.count++;s.minted.assets+=x.assets;s.minted.shares+=x.shares;break;
 case 'RewardsContractSet':
  if(s.rewards!==undefined)assert.equal(x.previous,s.rewards,'previous rewards contract');
  s.rewards=x.current;break;
 // The holders' part of a paid delegation, by the contract it went to.
 case 'RewardsPaid':
  assert.equal(x.rewards,s.rewards??ZERO,'rewards are paid to the contract the pool names');assert.ok(x.amount>0n);
  s.rewardsPaid??={};s.rewardsPaid[x.rewards]=(s.rewardsPaid[x.rewards]||0n)+x.amount;
  s.rewardsByOrder??={};s.rewardsByOrder[x.order]=(s.rewardsByOrder[x.order]||0n)+x.amount;break;
 case 'Unminted':
  s.exits[x.id]={owner:x.owner,assets:x.assets,originalAssets:x.assets,epoch:x.epoch,closed:null};
  epoch(s,x.epoch).outstanding+=x.assets;s.nextExitId=x.id;break;
 case 'ExitCancelled':{
  // Only an exit of a group still open can be cancelled.
  const t=s.exits[x.id],e=epoch(s,t.epoch);assert.ok(!e.isSealed);e.outstanding-=x.assets;
  t.assets=0n;t.closed='cancelled';break;
 }
 case 'PrincipalWithdrawn':{
  const t=s.exits[x.id],e=epoch(s,t.epoch);t.assets-=x.assets;e.outstanding-=x.assets;
  if(t.assets===0n)t.closed='paid';
  if(e.outstanding===0n)e.deleted=true;break;
 }
 case 'EpochSealed':{const e=epoch(s,x.epoch);assert.equal(e.outstanding,x.assets);e.isSealed=true;s.openEpoch=x.epoch+1n;break;}
 case 'EpochReady':{const e=epoch(s,x.epoch);assert.equal(e.outstanding,x.assets);e.ready=true;e.deleted=false;break;}
 // A lease is the order's: ending it clears the amount and keeps the rest of the record.
 case 'LeaseSet':s.leases[x.order]={receiver:x.receiver,resource:x.resource,amount:x.amount,expiry:x.expiry};break;
 case 'LeaseEnded':assert.equal(s.leases[x.order].amount,x.amount,'ended lease amount');s.leases[x.order].amount=0n;break;
 case 'DelegationPaid':
   // The number counts the paid parts of its own order, each in its turn.
   s.paidParts??={};assert.equal(x.nonce,s.paidParts[x.order]||0n,'paid part in its turn');s.paidParts[x.order]=x.nonce+1n;
   // `fee` is the whole payment, whatever part of it then goes to rewards.
   s.paid??={};s.paid[x.order]=(s.paid[x.order]||0n)+x.fee;break;
  case 'OperatorChanged':s.operator=x.current;s.operatorEpoch=x.epoch;s.operatorKeysets??={};s.operatorKeysets[x.epoch]={operator:x.current,depositKey:x.depositKey};break;
 case 'AdminTransferStarted':s.pendingAdmin=x.proposed;break;
 case 'AdminTransferred':s.admin=x.current;s.pendingAdmin=ZERO;break;
 case 'ProxyAdminTransferStarted':s.pendingProxyAdmin=x.proposed;break;
 case 'ProxyAdminTransferred':s.proxyAdmin=x.current;s.pendingProxyAdmin=ZERO;break;
 case 'ImplementationUpdated':s.implementation=x.implementation;break;
 }
}
export class EventIndex {
 constructor(pool,fromBlock,checkpoint){
  this.pool=canonical(pool);
  this.state=checkpoint?JSON.parse(checkpoint,(_,v)=>v&&typeof v==='object'&&'$bigint'in v?BigInt(v.$bigint):v):
   {pool:this.pool,lastBlock:fromBlock-1,lastHash:null,hashes:{},balances:{},allowances:{},supply:0n,exits:{},epochs:{},
    leases:{},nextExitId:0n,openEpoch:1n,admin:ZERO,pendingAdmin:ZERO,proxyAdmin:ZERO,pendingProxyAdmin:ZERO,implementation:ZERO,eventCount:0};
  assert.equal(this.state.pool,this.pool,'checkpoint emitter');
 }
 checkpoint(){return JSON.stringify(this.state,(_,v)=>typeof v==='bigint'?{$bigint:String(v)}:v);}
 applyBlock(block,infos){
  const num=Number(block.block_header.raw_data.number),hash=block.blockID;
  if(num<=this.state.lastBlock){assert.equal(this.state.hashes[num],hash,'changed historical block');return;}
  assert.equal(num,this.state.lastBlock+1,'missing block');
  if(this.state.lastHash)assert.equal(block.block_header.raw_data.parentHash,this.state.lastHash,'fork at cursor');
  const next=structuredClone(this.state),byId=new Map(infos.map(i=>[i.id,i]));
  for(const tx of block.transactions||[]){
   const info=byId.get(tx.txID);assert.ok(info,'missing transaction receipt '+tx.txID);
   if(info.receipt?.result&&info.receipt.result!=='SUCCESS')continue;
   for(const log of info.log||[])if(canonical(log.address)===this.pool){
    const event=decoded(log);if(event){reduce(next,event);next.eventCount++;}
   }
  }
  next.lastBlock=num;next.lastHash=hash;next.hashes[num]=hash;this.state=next;
 }
}
export const activeHolders=index=>Object.entries(index.state.balances).filter(([,v])=>v>0n).sort(([a],[b])=>a.localeCompare(b));
