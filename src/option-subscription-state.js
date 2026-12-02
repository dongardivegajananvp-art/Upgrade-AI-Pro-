export function shouldQueueOptionSubscriptionAfterRotation(status) {
  return status !== 'TICK_RECEIVED';
}
