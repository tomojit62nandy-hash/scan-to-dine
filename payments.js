export const paymentMethods = new Map([
  ['cash', {label: 'Cash', record: 'Cash', instruction: 'Confirm after receiving the cash.'}],
  ['card', {label: 'Card', record: 'Card', instruction: 'Confirm after the restaurant’s card terminal reports a successful payment.'}],
  ['upi', {label: 'UPI', record: 'UPI', instruction: 'Confirm after verifying receipt in the restaurant’s UPI app.'}],
  ['upi-qr', {label: 'Scan QR', record: 'UPI via QR', instruction: 'Verify the original transfer in the restaurant’s UPI app before confirming.'}],
]);

export function orderBill(order) {
  return order.bill ?? {subtotal: order.total, tax: 0, total: order.total, gst: null};
}

export function receiptPayment(order) {
  if (!order.paidAt) return null;
  return order.payment ?? {method: 'legacy', amount: order.total, paidAt: order.paidAt};
}

export function receptionBills(orders) {
  const groups = new Map();
  for (const order of orders) {
    const payment = receiptPayment(order);
    const table = order.table?.trim();
    const key = payment?.id ? 'payment:' + payment.id : !payment && table
      ? 'table:' + order.date + ':' + table.toUpperCase() : 'order:' + order.id;
    if (!groups.has(key)) groups.set(key, {id:order.id, table, date:order.date, payment, orders:[], total:0});
    const bill = groups.get(key);
    bill.orders.push(order);
    bill.total += order.total;
  }
  return [...groups.values()].reverse();
}

export function billSnapshot(bill) {
  return bill.orders.map(order => order.id).sort().join(',');
}
