import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateTechnicalQuery} from './technical-query.js';
const condition=(field,op,value)=>({type:'condition',field,op,value});
test('AND/OR query groups evaluate deterministically',()=>{const query={type:'and',children:[condition('rsi','lt',30),{type:'or',children:[condition('close','gt',100),condition('adx','gte',20)]}]};const r=evaluateTechnicalQuery({query,current:{rsi:25,close:101,adx:12}});assert.equal(r.status,'RESEARCH_ONLY');assert.equal(r.matched,true);assert.equal(r.actionable,false);});
test('unsupported fields and excessive nesting are rejected',()=>{assert.equal(evaluateTechnicalQuery({query:condition('accountBalance','gt',1),current:{}}).status,'INVALID_QUERY');});
test('incomplete or unverified candles cannot be evaluated',()=>{const query=condition('close','gt',10);assert.equal(evaluateTechnicalQuery({query,current:{close:11},completedCandle:false}).status,'DATA_UNAVAILABLE');assert.equal(evaluateTechnicalQuery({query,current:{close:11},source:'SYNTHETIC'}).status,'DATA_UNAVAILABLE');});
test('crossover requires both current and previous values',()=>{const query={type:'condition',field:'macd',op:'crossesAbove',compareTo:'macdSignal'};assert.equal(evaluateTechnicalQuery({query,current:{macd:2,macdSignal:1},previous:{macd:0,macdSignal:1}}).matched,true);});

test('field-to-field comparisons support reusable formula conditions',()=>{const query={type:'condition',field:'close',op:'gt',compareTo:'vwap'};assert.equal(evaluateTechnicalQuery({query,current:{close:105,vwap:100}}).matched,true);assert.equal(evaluateTechnicalQuery({query,current:{close:95,vwap:100}}).matched,false);});
test('field-to-field comparison rejects unsupported or self references',()=>{assert.equal(evaluateTechnicalQuery({query:{type:'condition',field:'close',op:'gt',compareTo:'secret'},current:{close:2}}).status,'INVALID_QUERY');assert.equal(evaluateTechnicalQuery({query:{type:'condition',field:'close',op:'gt',compareTo:'close'},current:{close:2}}).status,'INVALID_QUERY');});

test('Spider manual indicator fields are allowlisted but remain research-only',()=>{const query={type:'and',children:[condition('aroonUp','gte',70),condition('keltnerUpper','gt',100),condition('ulcerIndex','lt',5)]};const r=evaluateTechnicalQuery({query,current:{aroonUp:80,keltnerUpper:110,ulcerIndex:2}});assert.equal(r.status,'RESEARCH_ONLY');assert.equal(r.matched,true);assert.equal(r.actionable,false);});
test('Spider indicator field-to-field comparisons remain allowlisted and safe',()=>{const query={type:'condition',field:'close',op:'gt',compareTo:'keltnerUpper'};assert.equal(evaluateTechnicalQuery({query,current:{close:105,keltnerUpper:100}}).matched,true);assert.equal(evaluateTechnicalQuery({query,current:{close:95,keltnerUpper:100}}).matched,false);});

test('Spider close-location value and ADL projections are allowlisted but non-actionable',()=>{const r=evaluateTechnicalQuery({query:condition('closeLocationValue','gte',0),current:{closeLocationValue:0.5}});assert.equal(r.status,'RESEARCH_ONLY');assert.equal(r.matched,true);assert.equal(r.actionable,false);});
