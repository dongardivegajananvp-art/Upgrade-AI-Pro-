export function isFnoStockScannerReady({ sessionOpen = false, activeSymbolCount = 0 } = {}) {
  return sessionOpen === true && Number(activeSymbolCount) > 0;
}
