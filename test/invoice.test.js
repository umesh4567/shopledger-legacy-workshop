const assert = require('node:assert/strict');
const { test } = require('node:test');

const invoice = require('../lib/invoice');
const pricing = require('../lib/pricing');

const tea = { id: 1, sku: 'TEA', name: 'Tea', hsn: '0902', price: 1000, qty: 1 };
const smallPriceItems = [
  { ...tea, price: 0.03 },
  { id: 4, sku: 'COFFEE', name: 'Coffee', hsn: '0901', price: 0.03, qty: 1 }
];
const mixedGstItems = [
  { id: 2, sku: 'RICE', name: 'Rice', hsn: '1006', price: 100, qty: 2 },
  { id: 3, sku: 'GHEE', name: 'Ghee', hsn: '0405', price: 300, qty: 1 }
];

function billedOrder(items, coupon = '') {
  // Use checkout pricing and keep the same totals that checkout saves on an order.
  const { subtotal, discount, tax, total } = pricing.computeTotals(items, coupon);
  return { id: 1, date: '08/12/2026', status: 'completed', items, coupon, subtotal, discount, tax, total };
}

test('printable invoice matches checkout total and GST for a mixed-rate discounted order', () => {
  const order = billedOrder(mixedGstItems, 'SAVE10');
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(order.total, 491.4);
  assert.equal(order.tax, 41.4);
  assert.equal(figures.total, order.total);
  assert.equal(figures.tax, order.tax);
  assert.equal(figures.cgst, 20.7);
  assert.equal(figures.sgst, 20.7);
  assert.deepEqual(figures.rows.map(({ gstPercent, lineTax }) => ({ gstPercent, lineTax })), [
    { gstPercent: 5, lineTax: 9 },
    { gstPercent: 12, lineTax: 32.4 }
  ]);
  const html = invoice.render(order);
  assert.match(html, /CGST \+ SGST \(Total GST\)<\/td><td class="r">₹41\.40/);
  assert.match(html, /Invoice Total<\/td><td class="r">₹491\.40/);
  assert.doesNotMatch(html, /Accountant Reconciliation Notice/);
});

test('invoice uses an explicit percentage GST rate and gives the extra paisa to CGST', () => {
  const order = billedOrder([{ ...tea, price: 10.2, gstRate: 5 }]);

  assert.deepEqual(invoice.computeInvoiceFigures(order), {
    subtotal: 10.2,
    discount: 0,
    tax: 0.51,
    cgst: 0.26,
    sgst: 0.25,
    total: 10.71,
    rows: [{
      name: 'Tea', sku: 'TEA', hsn: '0902', qty: 1, price: 10.2,
      gstPercent: 5, line: 10.2, lineTax: 0.51
    }]
  });
});

test('reprinting a pre-HSN order preserves the flat GST the customer paid', () => {
  const order = {
    id: 2,
    date: '15/06/2021',
    items: [{ ...mixedGstItems[0], qty: 1 }],
    subtotal: 100,
    discount: 0,
    tax: 18,
    total: 118
  };
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(figures.total, 118);
  assert.equal(figures.tax, 18);
  assert.equal(figures.cgst, 9);
  assert.equal(figures.sgst, 9);
  assert.equal(figures.rows[0].gstPercent, 18);
  assert.equal(figures.rows[0].lineTax, 18);
  assert.doesNotMatch(invoice.render(order), /Accountant Reconciliation Notice/);
});

test('a pre-HSN order keeps its rounded aggregate GST when line rounding differs', () => {
  const order = {
    date: '15/06/2021',
    items: smallPriceItems,
    subtotal: 0.06,
    discount: 0,
    tax: 0.01,
    total: 0.07
  };
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(figures.total, 0.07);
  assert.equal(figures.tax, 0.01);
  assert.deepEqual(figures.rows.map(({ gstPercent, lineTax }) => ({ gstPercent, lineTax })), [
    { gstPercent: 18, lineTax: 0.01 },
    { gstPercent: 18, lineTax: 0 }
  ]);
});

test('a pre-HSN percentage coupon uses unrounded discount when reconstructing billed GST', () => {
  const order = {
    date: '15/06/2021',
    coupon: 'WELCOME',
    items: [{ ...mixedGstItems[0], price: 100.26, qty: 1 }],
    subtotal: 100.26,
    discount: 5.01,
    tax: 17.14,
    total: 112.39
  };
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(figures.discount, 5.01);
  assert.equal(figures.tax, 17.14);
  assert.equal(figures.total, 112.39);
  assert.equal(figures.rows[0].gstPercent, 18);
});

test('a pre-HSN order keeps its line rates even when the two GST totals agree', () => {
  const order = {
    date: '15/06/2021',
    items: [{ ...mixedGstItems[0], price: 0.02, qty: 1 }, { ...tea, price: 100 }],
    subtotal: 100.02,
    discount: 0,
    tax: 18,
    total: 118.02
  };

  assert.deepEqual(invoice.computeInvoiceFigures(order).rows.map(({ gstPercent }) => gstPercent), [18, 18]);
});

test('an order on the HSN migration date uses the rates that match the recorded bill', () => {
  const rice = { ...mixedGstItems[0], qty: 1 };
  const hsnOrder = { ...billedOrder([rice]), date: '22/07/2021' };
  const flatOrder = { ...hsnOrder, tax: 18, total: 118 };

  const hsnFigures = invoice.computeInvoiceFigures(hsnOrder);
  assert.equal(hsnFigures.total, 105);
  assert.equal(hsnFigures.rows[0].gstPercent, 5);

  const flatFigures = invoice.computeInvoiceFigures(flatOrder);
  assert.equal(flatFigures.total, 118);
  assert.equal(flatFigures.tax, 18);
  assert.equal(flatFigures.rows[0].gstPercent, 18);
});

test('the migration-day match also preserves the recorded coupon discount', () => {
  const order = {
    date: '22/07/2021',
    coupon: 'WELCOME',
    items: [{ ...tea, price: 163.10 }],
    subtotal: 163.10,
    discount: 8.15,
    tax: 27.89,
    total: 182.83
  };
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(figures.discount, 8.15);
  assert.equal(figures.tax, 27.89);
  assert.equal(figures.total, 182.83);
});

test('a pre-HSN bill with a discount and no coupon still shows a reconciliation warning', () => {
  const order = {
    date: '15/06/2021',
    items: [{ ...tea, price: 100 }],
    subtotal: 100,
    discount: 10,
    tax: 16.2,
    total: 106.2
  };
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(figures.discount, 0);
  assert.equal(figures.tax, 18);
  assert.equal(figures.total, 118);
  assert.match(invoice.render(order), /Accountant Reconciliation Notice/);
});

test('an HSN-era bill with flat GST still shows the reconciliation warning', () => {
  const items = [mixedGstItems[0], { ...mixedGstItems[1], price: 100 }];
  const order = { ...billedOrder(items, 'FLAT50'), date: '23/07/2021', tax: 45, total: 295 };
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(figures.tax, 18.33);
  assert.equal(figures.total, 268.33);
  assert.match(invoice.render(order), /Accountant Reconciliation Notice/);
});

test('invoice uses the HSN rate checkout applied to each line', () => {
  const order = billedOrder(mixedGstItems);
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(order.tax, 46);
  assert.equal(order.total, 546);
  assert.deepEqual(figures.rows.map(({ hsn, gstPercent, lineTax }) => ({ hsn, gstPercent, lineTax })), [
    { hsn: '1006', gstPercent: 5, lineTax: 10 },
    { hsn: '0405', gstPercent: 12, lineTax: 36 }
  ]);
  assert.equal(figures.tax, 46);
  assert.equal(figures.cgst, 23);
  assert.equal(figures.sgst, 23);
  assert.equal(figures.total, 546);
});

test('invoice applies the same percentage coupon cap and post-discount GST as checkout', () => {
  const order = billedOrder([{ ...tea, qty: 2 }], 'SAVE10');
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(order.discount, 150);
  assert.equal(order.tax, 333);
  assert.equal(order.total, 2183);
  assert.equal(figures.discount, 150);
  assert.equal(figures.tax, 333);
  assert.equal(figures.total, 2183);
});

test('a flat coupon reduces invoice GST by the same amount as checkout', () => {
  const order = billedOrder([{ ...tea, price: 300 }], 'FLAT50');
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(order.discount, 50);
  assert.equal(order.tax, 45);
  assert.equal(order.total, 295);
  assert.equal(figures.discount, 50);
  assert.equal(figures.tax, 45);
  assert.equal(figures.total, 295);
});

test('invoice GST sums individually rounded lines the same way as checkout', () => {
  const order = billedOrder(smallPriceItems);
  const figures = invoice.computeInvoiceFigures(order);

  assert.deepEqual(figures.rows.map(({ lineTax }) => lineTax), [0.01, 0.01]);
  assert.equal(order.tax, 0.02);
  assert.equal(order.total, 0.08);
  assert.equal(figures.tax, 0.02);
  assert.equal(figures.total, 0.08);
});

test('invoice matches billed GST even when the totals already agreed', () => {
  const order = billedOrder([tea], 'WELCOME');
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(order.total, 1121);
  assert.equal(order.tax, 171);
  assert.equal(figures.total, order.total);
  assert.equal(figures.tax, order.tax);
  assert.doesNotMatch(invoice.render(order), /Accountant Reconciliation Notice/);
});

test('invoice still flags a saved bill that differs from both current and legacy pricing', () => {
  const order = { ...billedOrder(mixedGstItems), tax: 45, total: 545 };

  assert.match(invoice.render(order), /Invoice computed total \(₹546\.00\) differs from Order Ledger recorded total \(₹545\.00\) by \+₹1\.00/);
});
