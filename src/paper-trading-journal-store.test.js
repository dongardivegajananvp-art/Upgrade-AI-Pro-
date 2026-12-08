import test from 'node:test';
import assert from 'node:assert/strict';
import {createUpstashPaperJournalStore} from './paper-trading-journal-store.js';

const trade={id:'PAPER:s1',setupId:'s1',sessionDate:'2026-12-08',underlying:'NSE:ABC-EQ',contract:'NSE:ABC26DEC100CE',strategy:'EMA20_EMA50_TREND',entryPrice:100,stopLoss:90,target:120,status:'OPEN',broker:'NONE'};
test('Upstash paper store loads empty journal and uses a dedicated paper namespace',async()=>{
 const commands=[];
 const fetchImpl=async(url,init)=>{
  const cmd=JSON.parse(init.body);commands.push(cmd);
  const result=cmd[1].includes("redis.call('GET'")?{ok:true,revision:0,trades:[]}:{ok:true,revision:1,trades:[trade]};
  return {ok:true,status:200,async json(){return{result:JSON.stringify(result)}}};
 };
 const store=createUpstashPaperJournalStore({url:'https://paper.test',token:'test-token',fetchImpl});
 assert.deepEqual(await store.load(),{revision:0,trades:[]});
 const saved=await store.replace({expectedRevision:0,trades:[trade]});
 assert.equal(saved.ok,true);assert.equal(saved.revision,1);
 assert.match(commands[0][3],/upgrade-ai-pro:paper-journal:v1:nse/);
 assert.match(commands[1][1],/PAPER_JOURNAL_REVISION_CONFLICT/);
});
test('Upstash paper store rejects invalid or duplicate trade identities',async()=>{
 const store=createUpstashPaperJournalStore({url:'https://paper.test',token:'test-token',fetchImpl:async()=>{throw new Error('must not call storage')}});
 await assert.rejects(store.replace({expectedRevision:0,trades:[trade,{...trade,id:'PAPER:s2'}]}),/Duplicate or missing paper trade identity/);
 await assert.rejects(store.replace({expectedRevision:0,trades:[{...trade,entryPrice:0}]}),/Invalid paper trade entryPrice/);
});
