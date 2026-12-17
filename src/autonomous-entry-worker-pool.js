
function parseTime(value) {
  const time=Date.parse(value||'');
  return Number.isFinite(time)?time:0;
}
function latest(states,key) {
  return states.filter(state=>state[key]).sort((a,b)=>parseTime(b[key])-parseTime(a[key]))[0]?.[key]||null;
}
function earliest(states,key) {
  return states.filter(state=>state[key]).sort((a,b)=>parseTime(a[key])-parseTime(b[key]))[0]?.[key]||null;
}

export function createDurableAutonomousEntryWorkerPool(workers = []) {
  const members=Array.isArray(workers)?workers.slice():[];
  if(!members.length||members.some(worker=>!worker||
    typeof worker.start!=='function'||typeof worker.stop!=='function'||
    typeof worker.discover!=='function'||typeof worker.pump!=='function'||
    typeof worker.snapshot!=='function')) {
    throw new TypeError('Durable Autonomous Entry worker pool requires one or more compatible workers');
  }

  function snapshot() {
    const states=members.map(worker=>worker.snapshot());
    const active=states.filter(state=>state.busy||state.status==='PROCESSING');
    const paused=states.filter(state=>state.status==='DURABLE_QUEUE_PAUSED');
    const latestActivity=states.slice().sort((a,b)=>
      Math.max(parseTime(b.lastProcessStartedAt),parseTime(b.lastCompletedAt))-
      Math.max(parseTime(a.lastProcessStartedAt),parseTime(a.lastCompletedAt))
    )[0]||{};
    const queueDepths=states.map(state=>Number(state.queueDepth)||0);
    const leaseIntervals=states.map(state=>Number(state.leaseRenewalIntervalMs)||0).filter(value=>value>0);
    const allStopped=states.every(state=>state.status==='STOPPED');
    return {
      status:paused.length===members.length?'DURABLE_QUEUE_PAUSED'
        :paused.length?'DURABLE_QUEUE_DEGRADED'
        :active.length?'PROCESSING':allStopped?'STOPPED':'RUNNING',
      durable:true,
      scheduler:'EVENT_DRIVEN_NO_POLLING',
      busy:active.length>0,
      discoveryBusy:states.some(state=>state.discoveryBusy),
      workerCount:members.length,
      activeProcessCount:active.length,
      activeCandidateKeys:active.map(state=>state.activeCandidateKey).filter(Boolean),
      workerId:states.map(state=>state.workerId).filter(Boolean).join(','),
      lastResult:latestActivity.lastResult||'NOT_STARTED',
      lastReason:latestActivity.lastReason||null,
      lastWakeAt:earliest(states,'lastWakeAt'),
      lastClaimAt:latest(states,'lastClaimAt'),
      lastLeaseRenewedAt:latest(states,'lastLeaseRenewedAt'),
      leaseRenewalIntervalMs:leaseIntervals.length?Math.min(...leaseIntervals):null,
      lastCandidateKey:latestActivity.lastCandidateKey||null,
      activeCandidateKey:active.map(state=>state.activeCandidateKey).find(Boolean)||null,
      lastProcessStartedAt:latest(states,'lastProcessStartedAt'),
      lastCompletedAt:latest(states,'lastCompletedAt'),
      queueDepth:queueDepths.length?Math.max(...queueDepths):0,
      discovered:states.reduce((sum,state)=>sum+(Number(state.discovered)||0),0),
      inserted:states.reduce((sum,state)=>sum+(Number(state.inserted)||0),0),
      processed:states.reduce((sum,state)=>sum+(Number(state.processed)||0),0),
      confirmed:states.reduce((sum,state)=>sum+(Number(state.confirmed)||0),0),
      retried:states.reduce((sum,state)=>sum+(Number(state.retried)||0),0),
      rejected:states.reduce((sum,state)=>sum+(Number(state.rejected)||0),0),
      storageErrors:states.reduce((sum,state)=>sum+(Number(state.storageErrors)||0),0),
      pausedWorkerCount:paused.length
    };
  }

  function start() {
    for(const worker of members) worker.start();
    return snapshot();
  }
  function stop() {
    for(const worker of members) worker.stop();
    return snapshot();
  }
  async function discover(timestamp) {
    // One worker performs the idempotent Redis enqueue pass. Every worker then
    // gets a chance to claim a different pending candidate from the shared queue.
    await members[0].discover(timestamp);
    await Promise.all(members.map(worker=>worker.pump()));
    return snapshot();
  }
  async function pump() {
    await Promise.all(members.map(worker=>worker.pump()));
    return snapshot();
  }
  return Object.freeze({start,stop,discover,pump,snapshot});
}
