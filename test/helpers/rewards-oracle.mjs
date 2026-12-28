// What TEP holders are owed, counted from the chain's own blocks and receipts
// by the rule of docs/REWARDS.md ("What the indexer accrues"). It needs only a
// node, so anybody can count with it and compare with what an indexer says.
import {Interface} from 'ethers';
import assert from 'node:assert/strict';
const ZERO='41'+'0'.repeat(40);
const canonical=value=>'41'+String(value).replace(/^0x/,'').slice(-40).toLowerCase();
// `node`: a TronWeb client. `pool`, `rewards`: addresses as 41 + 20 bytes of hex.
// `fromBlock`: the first block counted; the block before it is
// where its count of periods begins. Counts up to and including `toBlock`.
export async function accrue({node,pool,rewards,fromBlock,toBlock,period,poolAbi,rewardsAbi}){
 const poolEvents=new Interface(poolAbi.filter(x=>x.type==='event')),rewardsEvents=new Interface(rewardsAbi.filter(x=>x.type==='event'));
 const request=(method,body)=>node.fullNode.request('wallet/'+method,body,'post');
 const parse=(iface,log)=>iface.parseLog({topics:log.topics.map(t=>'0x'+t.replace(/^0x/,'')),data:'0x'+(log.data||'').replace(/^0x/,'')});
 const span=BigInt(period)*1000n,index=time=>BigInt(time)/span;
 const anchor=await request('getblockbynum',{num:fromBlock-1});
 let periodIndex=index(anchor.block_header.raw_data.timestamp||0);
 const balances=new Map(),excluded=new Set(),accrued=new Map(),taken=new Map();
 let named=false,current=ZERO,income=0n,paid=0n,funded=0n,takenAll=0n,epoch=1n,operator=null;
 // As of the last snapshot.
 let snapshot=null,held=new Map(),heldExcluded=new Set(),incomeThen=0n,carried=0n,accruedAll=0n;
 const snapshots=[];
 // The rentals' parts on their periods: what is on periods not over yet, the
 // part of it paid since the last snapshot's block (that block's own too),
 // and each part as {first,periods,each,rest,given}.
 let scheduled=0n,pending=0n,parts=[];
 const schedule=(amount,until,time,first)=>{
  const left=BigInt(until)*1000n-BigInt(time);assert.ok(left>0n,'a part of a lease that has ended');
  const periods=(left+span-1n)/span,each=amount/periods;
  parts.push(each>0n?{first,periods,each,rest:amount-each*periods,given:0n}:{first,periods:1n,each:0n,rest:amount,given:0n});
  scheduled+=amount;pending+=amount;
 };
 const release=bound=>{
  let out=0n;
  for(const part of parts){
   let over=bound-part.first;if(over<0n)over=0n;if(over>part.periods)over=part.periods;
   if(over>part.given){out+=part.each*(over-part.given)+(part.given===0n?part.rest:0n);part.given=over;}
  }
  parts=parts.filter(part=>part.given<part.periods);scheduled-=out;return out;
 };
 const move=(who,delta)=>{const next=(balances.get(who)||0n)+delta;assert.ok(next>=0n,'TEP balance of '+who);balances.set(who,next);};
 for(let num=fromBlock;num<=toBlock;num++){
  const block=await request('getblockbynum',{num});
  assert.equal(Number(block.block_header?.raw_data?.number),num,'block '+num);
  const rentals=[];
  if(block.transactions?.length){
   const infos=new Map((await request('gettransactioninfobyblocknum',{num})).map(info=>[info.id,info]));
   for(const tx of block.transactions){
    const info=infos.get(tx.txID);assert.ok(info,'receipt of '+tx.txID);
    if(info.receipt?.result&&info.receipt.result!=='SUCCESS')continue;
    // The pool's own events of this transaction, one after another: the
    // lease set, the payment of the same order right after it, the rewards
    // part right after that. Each event says its step anew or not at all,
    // and a step is used once.
    let lease=null,paying=null,previous=null;
    for(const log of info.log||[]){
     const from=canonical(log.address);
     if(from===pool){
      const event=parse(poolEvents,log);
      const [hadLease,hadPaying,before]=[lease,paying,previous];
      lease=null;paying=null;previous=event?.name??null;
      if(event?.name==='DelegationPaid'&&before==='LeaseSet'&&hadLease?.order===event.args.order)paying=hadLease;
      if(event?.name==='Transfer'){
       const [source,target,value]=[canonical(event.args.from),canonical(event.args.to),event.args.value];
       if(source!==ZERO)move(source,-value);
       if(target!==ZERO)move(target,value);
      }else if(event?.name==='RewardsContractSet'){
       current=canonical(event.args.current);if(current===rewards)named=true;
      }else if(event?.name==='LeaseSet'){
       lease={order:event.args.order,expiry:event.args.expiry};
      }else if(event?.name==='RewardsPaid'&&canonical(event.args.rewards)===rewards){
       assert.equal(current,rewards,'paid to the contract the pool names');
       assert.equal(before,'DelegationPaid','a rewards part follows its payment');
       income+=event.args.amount;paid+=event.args.amount;
       assert.ok(hadPaying&&hadPaying.order===event.args.order,'the lease and the payment of the order a rewards part is of, just before it');
       rentals.push([event.args.amount,hadPaying.expiry]);
      }
     }else if(from===rewards&&named){
      // Followed from the log in which the pool first names it.
      const event=parse(rewardsEvents,log);
      if(event?.name==='Funded'){income+=event.args.amount;funded+=event.args.amount;}
      else if(event?.name==='Claimed'){taken.set(canonical(event.args.holder),event.args.taken);takenAll+=event.args.amount;}
      else if(event?.name==='ExclusionSet'){const who=canonical(event.args.account);if(event.args.excluded)excluded.add(who);else excluded.delete(who);}
      else if(event?.name==='OperatorSet'){operator=canonical(event.args.current);epoch=event.args.epoch;}
      else if(event?.name==='StatementsVoided')epoch=event.args.epoch;
     }
    }
   }
  }
  const time=Number(block.block_header.raw_data.timestamp),now=index(time);
  if(now<=periodIndex){for(const [amount,until] of rentals)schedule(amount,until,time,periodIndex);continue;}
  // The first block at or after a boundary, however many boundaries passed.
  periodIndex=now;
  // The periods before this one are over: their parts of the rentals, and the
  // income that is no rental's up to and with this block. The rentals' parts
  // of this very block begin with its period.
  const counted=income-rentals.reduce((sum,[amount])=>sum+amount,0n);
  const pot=counted-incomeThen-pending+carried+release(now);let shared=0n;
  if(snapshot&&pot>0n){
   const eligible=[...held].filter(([who,value])=>who!==ZERO&&who!==pool&&!heldExcluded.has(who)&&value>0n);
   const total=eligible.reduce((sum,[,value])=>sum+value,0n);
   if(total>0n)for(const [who,value] of eligible){
    const share=pot*value/total;
    if(share>0n){accrued.set(who,(accrued.get(who)||0n)+share);shared+=share;}
   }
  }
  carried=pot-shared;accruedAll+=shared;incomeThen=counted;pending=0n;
  for(const [amount,until] of rentals)schedule(amount,until,time,now);
  heldExcluded=new Set(excluded);held=new Map([...balances].filter(([,value])=>value>0n));
  snapshot={number:num,hash:block.blockID,time};
  snapshots.push({number:num,time,named,pot,shared,carried,scheduled,holders:held.size,excluded:[...heldExcluded]});
 }
 assert.equal([...accrued.values()].reduce((sum,value)=>sum+value,0n)+carried+scheduled,incomeThen+pending,'the oracle adds up to its own income');
 return {snapshot,snapshots,income,paid,funded,unshared:income-incomeThen-pending,scheduled,carried,accruedAll,accrued,taken,takenAll,
  excluded:[...excluded].sort(),epoch,operator,current,balances};
}
