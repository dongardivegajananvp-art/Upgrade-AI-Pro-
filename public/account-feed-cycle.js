export function getNextAccountFeed(current) {
  return current === 'POSITIONS' ? 'ORDERS' : 'POSITIONS';
}

export function getAccountFeedPath(feed) {
  return feed === 'ORDERS' ? '/api/orderbook' : '/api/positions';
}
