const basisPointsPerWhole = 10_000n;

export function percentageBasisPoints(value) {
  const parts = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(value);
  if (!parts) return null;
  const basisPoints = Number(parts[1]) * 100 + Number((parts[2] || '').padEnd(2, '0'));
  return basisPoints <= Number(basisPointsPerWhole) ? basisPoints : null;
}

export function calculateBill(items, settings) {
  const menuTotal = items.reduce((sum, {price, qty}) => sum + price * qty, 0);
  if (!settings.enabled) return {subtotal: menuTotal, tax: 0, total: menuTotal, gst: null};

  const {gstin, rateBasisPoints, inclusive} = settings;
  const rate = BigInt(rateBasisPoints);
  const divisor = inclusive ? basisPointsPerWhole + rate : basisPointsPerWhole;
  const tax = Number((BigInt(menuTotal) * rate + divisor / 2n) / divisor);
  const subtotal = inclusive ? menuTotal - tax : menuTotal;
  return {subtotal, tax, total: subtotal + tax, gst: {gstin, rateBasisPoints, inclusive}};
}
