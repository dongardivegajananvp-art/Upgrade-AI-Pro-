import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizePushSubscription,
  createUpstashPushSubscriptionStore,
  createEntryPushNotificationService
} from './entry-push-notifications.js';
import {
  REPLACE_ACTIVE_SETUP_LEDGER_SCRIPT,
  UPDATE_ACTIVE_SETUP_NOTIFICATION_EVENT_SCRIPT
} from './active-setup-ledger-store.js';

const subscription={
  endpoint:'https://fcm.googleapis.com/fcm/send/test-endpoint',
  keys:{p256dh:'A'.repeat(43),auth:'B'.repeat(22)}
};
const entry={
  id:'NSE:ABC26DEC100CE|1790000000',
  setup:{id:'NSE:ABC26DEC100CE|1790000000',underlying:'NSE:ABC-EQ',contract:'NSE:ABC26DEC100CE',entry:100,stopLoss:90,target:120},
  status:'PENDING',attempts:0,nextAttemptAt:0,deliveredTo:{}
};
function fixture({sendNotification,initialSubscriptions=[]}={}) {
  let now=1_800_000_000_000;
  const events=[structuredClone(entry)];
  const subscriptions=initialSubscriptions.map(row=>({...row}));
  const sent=[];
  const ledgerStore={
    async listNotificationEvents(){return events.map(row=>structuredClone(row));},
    async updateNotificationEvent({id,patch}){
      const row=events.find(item=>item.id===id);
      if(!row)return {ok:false};
      Object.assign(row,structuredClone(patch));
      return {ok:true,event:structuredClone(row)};
    }
  };
  const subscriptionStore={
    async list(){return subscriptions.map(row=>({...row}));},
    async save(value){subscriptions.push({id:'device-1',subscription:value});return {id:'device-1'};},
    async remove(endpoint){const index=subscriptions.findIndex(row=>row.subscription.endpoint===endpoint);if(index>=0)subscriptions.splice(index,1);return {removed:true};}
  };
  const webPushImpl={
    setVapidDetails(subject,publicKey,privateKey){sent.push({configured:true,subject,publicKey,privateKey});},
    async sendNotification(value,payload,options){
      if(sendNotification) return sendNotification(value,payload,options);
      sent.push({value,payload:JSON.parse(payload),options});
    }
  };
  const service=createEntryPushNotificationService({
    ledgerStore,subscriptionStore,publicKey:'public-key',privateKey:'private-key',
    subject:'mailto:ops@example.com',webPushImpl,logger:{error(){}},now:()=>now,retryBaseMs:1000
  });
  return {service,events,subscriptions,sent,setNow(value){now=value;}};
}

test('push subscriptions accept only HTTPS browser push-service endpoints and valid encryption keys',()=>{
  assert.deepEqual(normalizePushSubscription(subscription),subscription);
  assert.throws(()=>normalizePushSubscription({...subscription,endpoint:'http://fcm.googleapis.com/send'}),/HTTPS/);
  assert.throws(()=>normalizePushSubscription({...subscription,endpoint:'https://127.0.0.1/internal'}),/approved browser push service/);
  assert.throws(()=>normalizePushSubscription({...subscription,keys:{p256dh:'bad',auth:'bad'}}),/encryption keys/);
});

test('Upstash push subscriptions are encrypted at rest and can be removed by endpoint',async()=>{
  const hash=new Map();
  const fetchImpl=async(url,init)=>{
    const args=JSON.parse(init.body),command=args[0];
    let result='OK';
    if(command==='HSET'){hash.set(args[2],args[3]);result=1;}
    else if(command==='EXPIRE')result=1;
    else if(command==='HGETALL')result=[...hash].flat();
    else if(command==='HDEL'){result=hash.delete(args[2])?1:0;}
    return {ok:true,status:200,async json(){return {result};}};
  };
  const store=createUpstashPushSubscriptionStore({
    url:'https://example.upstash.io',token:'test-token',
    encryptionSecret:'test-application-secret',fetchImpl
  });
  await store.save(subscription);
  assert.equal(hash.size,1);
  const stored=[...hash.values()][0];
  assert.equal(stored.includes(subscription.endpoint),false);
  assert.equal((await store.list()).length,1);
  await store.remove(subscription.endpoint);
  assert.equal((await store.list()).length,0);
});

test('durable pending Entry is sent to subscribed devices and idempotently marked delivered',async()=>{
  const f=fixture();
  await f.service.register(subscription);
  assert.equal(f.events[0].status,'DELIVERED');
  assert.equal(f.events[0].deliveredTo['device-1']!==undefined,true);
  const notification=f.sent.find(row=>row.payload);
  assert.equal(notification.payload.title,'UPGRADE AI PRO · ENTRY CONFIRMED');
  assert.match(notification.payload.body,/NSE:ABC26DEC100CE/);
  assert.equal(notification.options.TTL,300);
  await f.service.dispatchPending();
  assert.equal(f.sent.filter(row=>row.payload).length,1);
});

test('transient push failures retain the outbox event and retry with bounded backoff',async()=>{
  let fail=true;
  const f=fixture({sendNotification:async()=>{if(fail){const error=new Error('temporary provider failure');error.statusCode=429;throw error;}}});
  await f.service.register(subscription);
  assert.equal(f.events[0].status,'PENDING');
  assert.equal(f.events[0].attempts,1);
  assert.ok(f.events[0].nextAttemptAt>1_800_000_000_000);
  fail=false;
  f.setNow(f.events[0].nextAttemptAt+1);
  await f.service.dispatchPending();
  assert.equal(f.events[0].status,'DELIVERED');
  assert.equal(f.events[0].attempts,1);
});

test('expired push endpoints are removed and the event remains pending for a replacement device',async()=>{
  const f=fixture({sendNotification:async()=>{const error=new Error('gone');error.statusCode=410;throw error;}});
  await f.service.register(subscription);
  assert.equal(f.subscriptions.length,0);
  assert.equal(f.events[0].status,'PENDING');
});

test('ledger Lua commits SETUP_CREATED notification events atomically with the durable setup',()=>{
  assert.match(REPLACE_ACTIVE_SETUP_LEDGER_SCRIPT,/ARGV\[3\] == 'SETUP_CREATED'/);
  assert.match(REPLACE_ACTIVE_SETUP_LEDGER_SCRIPT,/nextState\.notificationEvents\[newRow\.id\]/);
  assert.match(REPLACE_ACTIVE_SETUP_LEDGER_SCRIPT,/redis\.call\('SET', KEYS\[1\]/);
  assert.match(UPDATE_ACTIVE_SETUP_NOTIFICATION_EVENT_SCRIPT,/state\.notificationEvents = events/);
});
