/* Monthly spending tests — run with:  node --test tests/
   No packages: this reads the two marked regions out of index.html and runs them,
   so the tests exercise exactly the code the app ships. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const region = tag => {
  const a = SRC.split(`/* [${tag}:start]`);
  assert.equal(a.length, 2, `missing /* [${tag}:start] */ in index.html`);
  const b = a[1].split(`/* [${tag}:end] */`);
  assert.equal(b.length, 2, `missing /* [${tag}:end] */ in index.html`);
  return b[0].slice(b[0].indexOf('*/') + 2);   // drop the rest of the start-marker comment
};

const EXPORTS = ['cents', 'fromCents', 'daysInMonth', 'payDayIn', 'mkISO', 'dateOf', 'shiftISO',
  'daysApart', 'cycleStart', 'cycleNextPay', 'cycleEnd', 'spendsInCycle', 'runway', 'paceNote',
  'logSpend', 'removeSpend', 'restoreSpend', 'mergeSpends', 'hydrateSpending',
  'cycleOfSpend', 'cycleStartFor', 'loadsInCycle', 'budgetCentsFor', 'addLoad', 'setLoad',
  'removeLoad', 'restoreLoad',
  'uid', 'isoOf', 'r2', 'clamp0', 'num'];

// These two live above the core in index.html (DEFAULT() needs the budget before the core runs),
// so the test declares them and then checks index.html still agrees.
const DEFAULT_BUDGET = 175, SPEND_GRAVE_DAYS = 365;
test('no spending function is shadowed by another one in index.html', () => {
  const app = SRC.match(/<script>\n([\s\S]*?)\n<\/script>/)[1];
  const seen = {};
  for (const m of app.matchAll(/^(?:const|let|var|function)\s+([A-Za-z_$][\w$]*)/gm)) seen[m[1]] = (seen[m[1]] || 0) + 1;
  assert.deepEqual(Object.entries(seen).filter(([, n]) => n > 1), [],
    'two top-level declarations share a name, so the later one silently wins');
});

test('index.html still uses the same constants this test assumes', () => {
  assert.match(SRC, new RegExp('const DEFAULT_BUDGET = ' + DEFAULT_BUDGET + ';'));
  assert.match(SRC, new RegExp('const SPEND_GRAVE_DAYS = ' + SPEND_GRAVE_DAYS + ';'));
});

const spend = new Function(
  `const DEFAULT_BUDGET = ${DEFAULT_BUDGET}, SPEND_GRAVE_DAYS = ${SPEND_GRAVE_DAYS};\n`
  + region('shared-helpers') + '\n' + region('spend-core') + '\nreturn {' + EXPORTS.join(',') + '};'
)();

const {
  cents, fromCents, daysInMonth, payDayIn, shiftISO, daysApart, cycleStart, cycleNextPay, cycleEnd,
  spendsInCycle, runway, paceNote, logSpend, removeSpend, restoreSpend, mergeSpends, hydrateSpending,
  cycleStartFor, loadsInCycle, budgetCentsFor, addLoad, setLoad, removeLoad, restoreLoad
} = spend;

/* A made-up state with a vault in it, so every test can prove the vault is left
   alone. The figures are invented for the tests — this file is public. */
const VAULT_MOVES = [
  { id: 'v1', date: '2026-11-01', t: 1, type: 'transfer', amount: 400, month: '2026-11', note: '' },
  { id: 'v2', date: '2026-11-27', t: 2, type: 'out', amount: 25, note: 'sample take-out' },
  { id: 'v3', date: '2026-12-05', t: 3, type: 'add', amount: 200, note: 'sample add' }
];
const st = (over = {}) => ({
  payDay: 5, spendBudget: 175, spends: [], spendLoads: [], spendDeleted: [],
  startBalance: 500, goal: { name: 'Sample goal', price: 1200, targetMonth: '2027-01' },
  big: [{ id: 'b1', name: 'Planned one-off', amount: 250, month: '2026-12' }],
  months: { '2026-12': { items: [{ id: 't1', emoji: '🏷️', name: 'Sample item', amount: 50 }], received: true } },
  moves: VAULT_MOVES.map(m => ({ ...m })), income: 600,
  ...over
});
// The app's own vault maths, copied here so a test can assert it never moves.
const vaultBalance = s => Math.round((s.startBalance
  + s.moves.filter(m => m.type !== 'out').reduce((a, m) => a + m.amount, 0)
  - s.moves.filter(m => m.type === 'out').reduce((a, m) => a + m.amount, 0)) * 100) / 100;
const vaultSnapshot = s => JSON.stringify({
  balance: vaultBalance(s), moves: s.moves, startBalance: s.startBalance,
  goal: s.goal, big: s.big, months: s.months, income: s.income, payDay: s.payDay
});

const spendsOn = (dates, amount = 1) => dates.map((d, i) => ({ id: 's' + i, date: d, t: i + 1, amount, note: '' }));

/* ------------------------------------------------------------------ cycle dates */
test('cycle starts on payday and ends the day before the next one', () => {
  assert.equal(cycleStart('2027-01-01', 5), '2026-12-05');
  assert.equal(cycleEnd('2027-01-01', 5), '2027-01-04');
  assert.equal(cycleNextPay('2027-01-01', 5), '2027-01-05');
});

test('the day before payday is still the old cycle', () => {
  assert.equal(cycleStart('2027-01-04', 5), '2026-12-05');
  assert.equal(cycleNextPay('2027-01-04', 5), '2027-01-05');
  assert.equal(daysApart('2027-01-04', cycleNextPay('2027-01-04', 5)), 1);
});

test('payday itself begins a fresh cycle', () => {
  assert.equal(cycleStart('2027-01-05', 5), '2027-01-05');
  assert.equal(cycleEnd('2027-01-05', 5), '2027-02-04');
  assert.equal(cycleNextPay('2027-01-05', 5), '2027-02-05');
});

test('a new year rolls over correctly', () => {
  assert.equal(cycleStart('2026-12-31', 5), '2026-12-05');
  assert.equal(cycleNextPay('2026-12-31', 5), '2027-01-05');
  assert.equal(cycleStart('2027-01-03', 15), '2026-12-15');
  assert.equal(cycleNextPay('2026-12-20', 15), '2027-01-15');
});

test('payday 31 falls back to the last day of a short month', () => {
  assert.equal(daysInMonth(2027, 2), 28);
  assert.equal(payDayIn(2027, 2, 31), 28);
  // mid-February, before the 28th: still the cycle that began 31 January
  assert.equal(cycleStart('2027-02-15', 31), '2027-01-31');
  assert.equal(cycleNextPay('2027-02-15', 31), '2027-02-28');
  assert.equal(cycleEnd('2027-02-15', 31), '2027-02-27');
  // on the fallback payday itself, a new cycle starts
  assert.equal(cycleStart('2027-02-28', 31), '2027-02-28');
  assert.equal(cycleNextPay('2027-02-28', 31), '2027-03-31');
  // leap year
  assert.equal(payDayIn(2028, 2, 31), 29);
  assert.equal(cycleStart('2028-02-29', 31), '2028-02-29');
  assert.equal(cycleStart('2028-03-01', 30), '2028-02-29');
});

test('dates are built from local date parts, never UTC', () => {
  // 1 Jan anywhere east or west of UTC must still read as 1 Jan
  assert.equal(shiftISO('2027-01-01', -1), '2026-12-31');
  assert.equal(shiftISO('2027-02-28', 1), '2027-03-01');
  assert.equal(daysApart('2026-12-05', '2027-01-01'), 27);
  assert.equal(spend.isoOf(new Date(2027, 0, 1, 23, 30)), '2027-01-01');
  assert.equal(spend.isoOf(new Date(2027, 0, 1, 0, 15)), '2027-01-01');
});

/* ------------------------------------------------------------------ cents */
test('money adds up in whole cents', () => {
  assert.equal(cents(4.5), 450);
  assert.equal(cents(12.25), 1225);
  assert.equal(cents(0.1) + cents(0.2), 30);          // not 0.30000000000000004
  assert.equal(fromCents(15675), 156.75);
  const s = st({ spends: [
    { id: 'a', date: '2027-01-01', t: 1, amount: 0.1, note: '' },
    { id: 'b', date: '2027-01-01', t: 2, amount: 0.2, note: '' }
  ] });
  assert.equal(runway(s, '2027-01-01').spentC, 30);
});

test('the worked example: $175 budget, $4.50 + $12.25 leaves $158.25 and the vault is untouched', () => {
  const s = st({ startBalance: 0, moves: [{ id: 'v1', date: '2026-12-05', t: 1, type: 'add', amount: 800, note: '' }] });
  const before = vaultSnapshot(s);
  assert.equal(vaultBalance(s), 800);
  logSpend(s, 4.5, 'food', Date.UTC(2027, 0, 1, 12) + new Date(2027, 0, 1, 12).getTimezoneOffset() * 0);
  logSpend(s, 12.25, 'coffee', new Date(2027, 0, 1, 12, 0, 0).getTime());
  const rw = runway(s, '2027-01-01');
  assert.equal(rw.spentC, 1675);
  assert.equal(rw.remainC, 15825);
  assert.equal(fromCents(rw.remainC), 158.25);
  assert.equal(vaultBalance(s), 800);
  assert.equal(vaultSnapshot(s), before);
});

/* ------------------------------------------------------------------ runway */
test('safe per day rounds down to the cent and days left counts today but not payday', () => {
  const s = st({ spends: [] });
  const rw = runway(s, '2027-01-01');       // payday 5 Jan -> 1,2,3,4 = 4 days
  assert.equal(rw.daysLeft, 4);
  assert.equal(rw.safeC, Math.floor(17500 / 4));
  assert.equal(rw.safeC, 4375);
  // 100.00 over 3 days = 33.33, not 33.34
  const s2 = st({ spendBudget: 100, payDay: 4 });
  const rw2 = runway(s2, '2027-01-01');
  assert.equal(rw2.daysLeft, 3);
  assert.equal(rw2.safeC, 3333);
});

test('over budget shows the overspend, a full bar and a safe daily spend of zero', () => {
  const s = st({ spends: [{ id: 'x', date: '2027-01-01', t: 1, amount: 200, note: 'tv' }] });
  const rw = runway(s, '2027-01-01');
  assert.equal(rw.over, true);
  assert.equal(rw.remainC, -2500);
  assert.equal(rw.overC, 2500);
  assert.equal(rw.safeC, 0);               // never negative
  assert.equal(rw.pctUsed, 100);
  // exactly on budget is not "over"
  const s2 = st({ spends: [{ id: 'x', date: '2027-01-01', t: 1, amount: 175, note: '' }] });
  const rw2 = runway(s2, '2027-01-01');
  assert.equal(rw2.over, false);
  assert.equal(rw2.safeC, 0);
  assert.equal(rw2.remainC, 0);
});

test('a zero budget never produces a negative daily amount', () => {
  const rw = runway(st({ spendBudget: 0, spends: [{ id: 'x', date: '2027-01-01', t: 1, amount: 5, note: '' }] }), '2027-01-01');
  assert.equal(rw.safeC, 0);
  assert.equal(rw.overC, 500);
});

test('days tracked runs from the first spend in the very first cycle', () => {
  // cycle began 5 Dec, first spend 30 Dec, today 1 Jan -> 30, 31, 1 = 3 days
  const s = st({ spends: spendsOn(['2026-12-30', '2026-12-31', '2027-01-01'], 10) });
  assert.equal(runway(s, '2027-01-01').daysTracked, 3);
  // once there is history before this cycle, count the whole cycle: 5 Dec -> 1 Jan = 28 days
  const s2 = st({ spends: spendsOn(['2026-11-20', '2026-12-30', '2027-01-01'], 10) });
  assert.equal(runway(s2, '2027-01-01').daysTracked, 28);
});

/* ------------------------------------------------------------------ pace messages */
const noteFor = (s, iso) => paceNote(runway(s, iso), iso, d => d);

test('no spends means no pace message', () => {
  assert.equal(noteFor(st(), '2027-01-01'), null);
});

test('fewer than 3 days tracked is too early to tell', () => {
  const s = st({ spends: spendsOn(['2026-12-31', '2027-01-01'], 40) });
  assert.equal(noteFor(s, '2027-01-01').text, 'Too early to tell your pace');
});

test('a used-up budget says so with the days until payday', () => {
  const s = st({ spends: spendsOn(['2026-12-28', '2026-12-29', '2026-12-30', '2027-01-01'], 50) });
  assert.equal(noteFor(s, '2027-01-01').text, 'Budget used up. 4 days until payday');
  // exactly zero left still counts as used up, and one day reads as "1 day"
  const s2 = st({ spends: [
    { id: 'a', date: '2027-01-02', t: 1, amount: 58.33, note: '' },
    { id: 'b', date: '2027-01-03', t: 2, amount: 58.33, note: '' },
    { id: 'c', date: '2027-01-04', t: 3, amount: 58.34, note: '' }
  ] });
  assert.equal(runway(s2, '2027-01-04').remainC, 0);
  assert.equal(runway(s2, '2027-01-04').daysLeft, 1);
  assert.equal(noteFor(s2, '2027-01-04').text, 'Budget used up. 1 day until payday');
});

test('a pace that lasts to payday is on track', () => {
  // 5 Dec - 1 Jan is 28 days tracked; 28.00 spent = 1.00/day, 147.00 left over 4 days
  const s = st({ spends: spendsOn(['2026-12-05', '2026-12-20', '2026-12-31'], 1) });
  assert.equal(noteFor(s, '2027-01-01').text, 'On track to last until payday');
});

test('too fast a pace names the day it runs out and how early that is', () => {
  // first cycle, 3 days tracked, 150.00 spent = 50.00/day; 25.00 left buys 0 more days
  const s = st({ spends: [
    { id: 'a', date: '2026-12-30', t: 1, amount: 50, note: '' },
    { id: 'b', date: '2026-12-31', t: 2, amount: 50, note: '' },
    { id: 'c', date: '2027-01-01', t: 3, amount: 50, note: '' }
  ] });
  const rw = runway(s, '2027-01-01');
  assert.equal(rw.daysTracked, 3);
  assert.equal(rw.paceC, 5000);
  assert.equal(rw.remainC, 2500);
  assert.equal(rw.daysLeft, 4);
  const n = noteFor(s, '2027-01-01');
  assert.equal(n.kind, 'warn');
  assert.equal(n.text, 'At this pace, it runs out around 2027-01-01, 4 days before payday');

  // a gentler overspend lands the run-out date further away, and a day earlier than payday
  const s2 = st({ spendBudget: 200, payDay: 5, spends: [
    { id: 'a', date: '2026-12-30', t: 1, amount: 40, note: '' },
    { id: 'b', date: '2026-12-31', t: 2, amount: 40, note: '' },
    { id: 'c', date: '2027-01-01', t: 3, amount: 40, note: '' }
  ] });
  const rw2 = runway(s2, '2027-01-01');
  assert.equal(rw2.paceC, 4000);
  assert.equal(rw2.remainC, 8000);               // 80.00 left at 40.00/day = 2 more days
  assert.equal(rw2.daysLeft, 4);
  const n2 = noteFor(s2, '2027-01-01');
  assert.equal(n2.kind, 'warn');
  assert.equal(n2.text, 'At this pace, it runs out around 2027-01-03, 2 days before payday');
});

test('every pace branch is reachable', () => {
  const kinds = new Set();
  kinds.add(String(noteFor(st(), '2027-01-01')));                                                   // null
  kinds.add(noteFor(st({ spends: spendsOn(['2027-01-01'], 5) }), '2027-01-01').kind);               // flat
  kinds.add(noteFor(st({ spends: spendsOn(['2026-12-28', '2026-12-29', '2026-12-30'], 90) }), '2027-01-01').kind); // bad
  kinds.add(noteFor(st({ spends: spendsOn(['2026-12-05', '2026-12-20', '2026-12-31'], 1) }), '2027-01-01').kind);  // ok
  kinds.add(noteFor(st({ spends: spendsOn(['2026-12-30', '2026-12-31', '2027-01-01'], 50) }), '2027-01-01').kind); // warn
  assert.deepEqual([...kinds].sort(), ['bad', 'flat', 'null', 'ok', 'warn']);
});

/* ------------------------------------------------------------------ log / delete / undo */
test('logging a spend saves the date and time and leaves the vault alone', () => {
  const s = st();
  const before = vaultSnapshot(s);
  const when = new Date(2027, 0, 1, 14, 30).getTime();
  const sp = logSpend(s, 4.5, '  coffee  ', when);
  assert.equal(sp.amount, 4.5);
  assert.equal(sp.note, 'coffee');
  assert.equal(sp.date, '2027-01-01');
  assert.equal(sp.t, when);
  assert.ok(sp.id && sp.id.length > 3);
  assert.equal(s.spends.length, 1);
  assert.equal(vaultSnapshot(s), before);
});

test('a spend needs an amount above zero', () => {
  const s = st();
  assert.equal(logSpend(s, 0, 'x', 1), null);
  assert.equal(logSpend(s, -5, 'x', 1), null);
  assert.equal(logSpend(s, '', 'x', 1), null);
  assert.equal(s.spends.length, 0);
  assert.equal(logSpend(s, 0.01, '', 1).amount, 0.01);
});

test('spends get unique ids', () => {
  const s = st();
  for (let i = 0; i < 200; i++) logSpend(s, 1, '', Date.now() + i);
  assert.equal(new Set(s.spends.map(x => x.id)).size, 200);
});

test('a spend may go over budget', () => {
  const s = st();
  logSpend(s, 500, 'laptop', new Date(2027, 0, 1).getTime());
  const rw = runway(s, '2027-01-01');
  assert.equal(s.spends.length, 1);
  assert.equal(rw.over, true);
  assert.equal(rw.overC, 32500);
});

test('deleting gives the money straight back, and undo puts it back', () => {
  const s = st();
  const before = vaultSnapshot(s);
  const a = logSpend(s, 4.5, 'food', new Date(2027, 0, 1, 9).getTime());
  const b = logSpend(s, 12.25, 'coffee', new Date(2027, 0, 1, 10).getTime());
  assert.equal(runway(s, '2027-01-01').remainC, 15825);

  const gone = removeSpend(s, b.id, 1000);
  assert.equal(gone.id, b.id);
  assert.equal(s.spends.length, 1);
  assert.equal(runway(s, '2027-01-01').remainC, 17050);     // 175.00 - 4.50
  assert.deepEqual(s.spendDeleted, [{ id: b.id, t: 1000 }]);

  restoreSpend(s, gone);
  assert.equal(s.spends.length, 2);
  assert.equal(s.spendDeleted.length, 0);
  assert.equal(runway(s, '2027-01-01').remainC, 15825);

  assert.equal(removeSpend(s, 'nope', 1), null);
  assert.equal(vaultSnapshot(s), before);
  void a;
});

test('the vault balance and history are byte-identical before and after spending', () => {
  const s = st();
  const beforeVault = vaultSnapshot(s);
  const beforeMoves = JSON.stringify(s.moves);
  const beforeBal = vaultBalance(s);

  const x = logSpend(s, 30, 'groceries', new Date(2027, 0, 1).getTime());
  logSpend(s, 9.99, 'drink', new Date(2027, 0, 1).getTime());
  s.spendBudget = 400;
  removeSpend(s, x.id, 2000);
  restoreSpend(s, x);
  removeSpend(s, x.id, 3000);

  assert.equal(vaultBalance(s), beforeBal);
  assert.equal(JSON.stringify(s.moves), beforeMoves);
  assert.equal(vaultSnapshot(s), beforeVault);
  assert.equal(s.moves.length, 3);
  assert.ok(!s.moves.some(m => m.note === 'groceries' || m.note === 'drink'));
});

/* ------------------------------------------------------------------ new cycle */
test('a new cycle starts with the full budget and nothing carries over', () => {
  const s = st({ spends: [
    { id: 'old1', date: '2026-12-10', t: 1, amount: 150, note: 'december' },
    { id: 'old2', date: '2027-01-04', t: 2, amount: 20, note: 'last day' },
    { id: 'new1', date: '2027-01-05', t: 3, amount: 6, note: 'payday coffee' }
  ] });
  const before = runway(s, '2027-01-04');
  assert.equal(before.spentC, 17000);
  assert.equal(before.over, false);
  assert.equal(before.remainC, 500);

  const after = runway(s, '2027-01-05');
  assert.equal(after.start, '2027-01-05');
  assert.equal(after.count, 1);
  assert.equal(after.spentC, 600);
  assert.equal(after.remainC, 16900);              // full 175.00 again, minus the new 6.00
  assert.equal(s.spends.length, 3);                 // old spends are still saved
  assert.equal(spendsInCycle(s, '2027-01-04').length, 2);
});

test('spends outside the cycle are kept but not counted', () => {
  const s = st({ spends: spendsOn(['2026-10-01', '2026-12-04', '2026-12-05', '2027-01-04', '2027-01-05'], 1) });
  const rw = runway(s, '2027-01-01');
  assert.equal(rw.count, 2);                        // 5 Dec and 4 Jan
  assert.deepEqual(spendsInCycle(s, '2027-01-01').map(x => x.date), ['2027-01-04', '2026-12-05']);
  assert.equal(s.spends.length, 5);
});

/* ------------------------------------------------------------------ sync */
test('two devices logging at once keep both spends', () => {
  const shared = [{ id: 's0', date: '2027-01-01', t: 1, amount: 3, note: 'base' }];
  const phone = { spends: shared.concat([{ id: 'p1', date: '2027-01-01', t: 2, amount: 5, note: 'phone' }]), spendDeleted: [] };
  const laptop = { spends: shared.concat([{ id: 'l1', date: '2027-01-01', t: 3, amount: 7, note: 'laptop' }]), spendDeleted: [] };

  const onPhone = mergeSpends(phone, laptop);
  assert.deepEqual(onPhone.spends.map(x => x.id).sort(), ['l1', 'p1', 's0']);
  assert.equal(onPhone.changed, true);              // the cloud copy was missing p1, so push back

  const onLaptop = mergeSpends(laptop, onPhone);
  assert.deepEqual(onLaptop.spends.map(x => x.id).sort(), ['l1', 'p1', 's0']);
  assert.equal(onLaptop.changed, false);            // already converged, nothing to push
  assert.equal(mergeSpends(onPhone, onLaptop).changed, false);

  const merged = st({ spends: onPhone.spends });
  assert.equal(runway(merged, '2027-01-01').spentC, 1500);
});

test('a deleted spend does not come back after a sync', () => {
  const phone = { spends: [{ id: 'x', date: '2027-01-01', t: 1, amount: 9, note: '' }], spendDeleted: [] };
  const laptop = { spends: phone.spends.map(s => ({ ...s })), spendDeleted: [] };

  // phone deletes it, laptop still has it and pushes first
  const st1 = st({ spends: phone.spends.map(s => ({ ...s })) });
  removeSpend(st1, 'x', 5000);
  const afterSync = mergeSpends({ spends: st1.spends, spendDeleted: st1.spendDeleted }, laptop);
  assert.deepEqual(afterSync.spends, []);
  assert.deepEqual(afterSync.spendDeleted.map(t => t.id), ['x']);
  assert.equal(afterSync.changed, true);

  // and it stays gone on the next round trip, in both directions
  const again = mergeSpends(laptop, afterSync);
  assert.deepEqual(again.spends, []);
  assert.equal(again.changed, false);
  assert.deepEqual(mergeSpends(afterSync, afterSync).spends, []);
});

test('an offline device syncing later adds its spends without duplicating anything', () => {
  const cloud = { spends: [
    { id: 'a', date: '2027-01-01', t: 1, amount: 2, note: '' },
    { id: 'b', date: '2027-01-02', t: 2, amount: 3, note: '' }
  ], spendDeleted: [] };
  const offline = { spends: cloud.spends.map(s => ({ ...s })).concat([
    { id: 'c', date: '2027-01-02', t: 3, amount: 4, note: 'offline' },
    { id: 'd', date: '2027-01-03', t: 4, amount: 5, note: 'offline too' }
  ]), spendDeleted: [] };

  const first = mergeSpends(offline, cloud);
  assert.equal(first.spends.length, 4);
  assert.equal(first.changed, true);
  const second = mergeSpends(offline, first);       // a repeat push must not duplicate
  assert.equal(second.spends.length, 4);
  assert.equal(second.changed, false);
  assert.equal(new Set(second.spends.map(s => s.id)).size, 4);
  assert.deepEqual(second.spends.map(s => s.date), ['2027-01-01', '2027-01-02', '2027-01-02', '2027-01-03']);
});

test('merging never invents or drops vault data', () => {
  const s = st();
  const before = vaultSnapshot(s);
  const m = mergeSpends({ spends: s.spends, spendDeleted: [] },
    { spends: [{ id: 'z', date: '2027-01-01', t: 1, amount: 11, note: 'remote' }], spendDeleted: [] });
  s.spends = m.spends; s.spendDeleted = m.spendDeleted;
  assert.equal(vaultSnapshot(s), before);
  assert.equal(runway(s, '2027-01-01').spentC, 1100);
});

/* ------------------------------------------------------------------ saved data */
test('someone who used Stashday before this feature gets the default budget', () => {
  const old = { v: 3, currency: 'USD', payDay: 5, income: 700, started: true, moves: VAULT_MOVES };
  const got = hydrateSpending(old);
  assert.equal(got.spendBudget, 175);
  assert.deepEqual(got.spends, []);
  assert.deepEqual(got.spendDeleted, []);
  // and nothing else about their data is touched
  assert.deepEqual(old.moves, VAULT_MOVES);
  assert.equal(old.spends, undefined);
});

test('a budget of zero is kept, not replaced by the default', () => {
  assert.equal(hydrateSpending({ spendBudget: 0 }).spendBudget, 0);
  assert.equal(hydrateSpending({ spendBudget: '' }).spendBudget, 175);
  assert.equal(hydrateSpending({ spendBudget: null }).spendBudget, 175);
  assert.equal(hydrateSpending({ spendBudget: '42.555' }).spendBudget, 42.56);
  assert.equal(hydrateSpending({ spendBudget: -9 }).spendBudget, 0);
});

test('rubbish in saved spending data is cleaned up instead of crashing', () => {
  const got = hydrateSpending({
    spendBudget: 'abc',
    spends: [
      null, 'nope', { amount: 0 }, { amount: -3 },
      { id: 'dup', date: '2027-01-01', t: 1, amount: 5, note: 'a' },
      { id: 'dup', date: '2027-01-01', t: 2, amount: 9, note: 'b' },
      { id: 'bad-date', date: 'whenever', amount: 2, note: '<img src=x onerror=alert(1)>' },
      { id: 'buried', date: '2027-01-01', amount: 4, note: '' }
    ],
    spendDeleted: [{ id: 'buried', t: Date.now() }, { id: 'ancient', t: 1 }, null, { t: 5 }]
  });
  assert.equal(got.spendBudget, 0);
  assert.deepEqual(got.spends.map(x => x.id), ['dup', 'bad-date']);
  assert.equal(got.spends[0].amount, 5);
  assert.match(got.spends[1].date, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(got.spends[1].note, '<img src=x onerror=alert(1)>');   // stored raw, escaped at render
  assert.deepEqual(got.spendDeleted.map(x => x.id), ['buried']);      // the year-old one is dropped
});

test('notes are escaped wherever the card prints them', () => {
  // every place the card writes a note or a number goes through esc()
  const card = SRC.split('function spendCardHTML()')[1].split('\nconst spendWhen')[0];
  const printed = card.match(/\$\{[^}]*\bs\.note\b[^}]*\}/g) || [];
  assert.ok(printed.length >= 2, 'expected the note to be printed');
  printed.forEach(p => assert.match(p, /esc\(/, 'note printed without esc(): ' + p));
  // a note is stored as typed and only ever escaped on the way to the page
  const st1 = { payDay: 5, spendBudget: 175, spends: [], spendDeleted: [] };
  const sp = logSpend(st1, 1, '<b>hi</b>', Date.now());
  assert.equal(sp.note, '<b>hi</b>');
  assert.equal(spend.num('4.50'), 4.5);
  assert.equal(spend.clamp0('-3'), 0);
});

/* ------------------------------------------------------- planning the next cycle */
test('the card can point at this cycle or the one starting next payday', () => {
  const s = st();
  assert.equal(cycleStartFor(s, '2027-01-01', false), '2026-12-05');
  assert.equal(cycleStartFor(s, '2027-01-01', true), '2027-01-05');
  // on payday itself, "next" is the one after
  assert.equal(cycleStartFor(s, '2027-01-05', false), '2027-01-05');
  assert.equal(cycleStartFor(s, '2027-01-05', true), '2027-02-05');
});

test('the upcoming cycle counts days to the end of that cycle, not to the next payday', () => {
  const s = st();
  const now = runway(s, '2027-01-01');                               // Dec 5 – Jan 4
  assert.equal(now.ahead, false);
  assert.equal(now.daysLeft, 4);                                     // 1,2,3,4 Jan
  const next = runway(s, '2027-01-01', cycleStartFor(s, '2027-01-01', true));
  assert.equal(next.ahead, true);
  assert.equal(next.start, '2027-01-05');
  assert.equal(next.end, '2027-02-04');
  assert.equal(next.payday, '2027-02-05');
  // 1 Jan -> 5 Feb, counting today but not the payday
  assert.equal(next.daysLeft, 35);
  assert.equal(daysApart('2027-01-01', '2027-02-05'), 35);
});

test('safe per day spreads the allowance over the real runway', () => {
  const s = st();
  const next = runway(s, '2027-01-01', '2027-01-05');
  assert.equal(next.budgetC, 17500);
  assert.equal(next.safeC, 500);                 // $175 over 35 days = $5.00/day exactly
  assert.equal(fromCents(next.safeC), 5);
  // and it is never the old 4-day figure
  assert.notEqual(next.safeC, Math.floor(17500 / 4));
  // still rounds down to the cent
  const s2 = st({ spendBudget: 100 });
  assert.equal(runway(s2, '2027-01-01', '2027-01-05').safeC, Math.floor(10000 / 35));
  assert.equal(runway(s2, '2027-01-01', '2027-01-05').safeC, 285);
});

test('the runway shortens day by day as the upcoming cycle approaches', () => {
  const s = st();
  assert.equal(runway(s, '2027-01-01', '2027-01-05').daysLeft, 35);
  assert.equal(runway(s, '2027-01-04', '2027-01-05').daysLeft, 32);
  // once it starts it is simply the current cycle again
  const onDay = runway(s, '2027-01-05', '2027-01-05');
  assert.equal(onDay.ahead, false);
  assert.equal(onDay.daysLeft, 31);
  assert.equal(onDay.daysLeft, daysApart('2027-01-05', '2027-02-05'));
});

test('a spend logged while planning ahead counts against that cycle, not today\'s', () => {
  const s = st();
  const when = new Date(2027, 0, 1, 12).getTime();
  const early = logSpend(s, 20, 'January food', when, '2027-01-05');
  assert.equal(early.date, '2027-01-01');       // it really happened on 1 Jan
  assert.equal(early.cycle, '2027-01-05');      // but it is planned against January

  const next = runway(s, '2027-01-01', '2027-01-05');
  assert.equal(next.count, 1);
  assert.equal(next.spentC, 2000);
  assert.equal(next.remainC, 15500);

  const now = runway(s, '2027-01-01');          // this cycle is untouched
  assert.equal(now.count, 0);
  assert.equal(now.spentC, 0);
  assert.equal(now.remainC, 17500);
});

test('an ordinary spend carries no cycle stamp, exactly as before', () => {
  const s = st();
  const when = new Date(2027, 0, 1, 12).getTime();
  const sp = logSpend(s, 5, 'coffee', when, '2026-12-05');   // the cycle it already falls in
  assert.equal(sp.cycle, undefined, 'no redundant stamp');
  assert.equal(runway(s, '2027-01-01').spentC, 500);
  assert.equal(runway(s, '2027-01-01', '2027-01-05').spentC, 0);
});

test('a stamped spend is counted once, never in both cycles', () => {
  const s = st({ spends: [
    { id: 'a', date: '2027-01-01', t: 1, amount: 10, note: '', cycle: '2027-01-05' },
    { id: 'b', date: '2027-01-02', t: 2, amount: 4, note: '' }
  ] });
  assert.deepEqual(spendsInCycle(s, '2027-01-01', '2026-12-05').map(x => x.id), ['b']);
  assert.deepEqual(spendsInCycle(s, '2027-01-01', '2027-01-05').map(x => x.id), ['a']);
  assert.equal(runway(s, '2027-01-02').spentC + runway(s, '2027-01-02', '2027-01-05').spentC, 1400);
});

test('pace on an upcoming cycle is measured from its first spend', () => {
  const s = st({ spends: [{ id: 'a', date: '2027-01-01', t: 1, amount: 10, note: '', cycle: '2027-01-05' }] });
  const rw = runway(s, '2027-01-01', '2027-01-05');
  assert.equal(rw.daysTracked, 1);
  assert.equal(paceNote(rw, '2027-01-01', d => d).text, 'Too early to tell your pace');
  const s2 = st({ spends: [
    { id: 'a', date: '2027-01-01', t: 1, amount: 60, note: '', cycle: '2027-01-05' },
    { id: 'b', date: '2027-01-02', t: 2, amount: 60, note: '', cycle: '2027-01-05' },
    { id: 'c', date: '2027-01-03', t: 3, amount: 60, note: '', cycle: '2027-01-05' }
  ] });
  const rw2 = runway(s2, '2027-01-03', '2027-01-05');
  assert.equal(rw2.daysTracked, 3);
  assert.equal(rw2.over, true);
  assert.equal(paceNote(rw2, '2027-01-03', d => d).kind, 'bad');
});

/* ------------------------------------------------------- phased allowance */
test('an allowance can be loaded in parts that add up', () => {
  const s = st();
  const cyc = '2027-01-05';
  assert.equal(budgetCentsFor(s, cyc), 17500);        // the standing budget, to begin with
  assert.equal(loadsInCycle(s, cyc).length, 0);

  setLoad(s, 100, '', 1000, cyc);                      // start with $100 loaded now
  assert.equal(budgetCentsFor(s, cyc), 10000);
  assert.equal(runway(s, '2027-01-01', cyc).budgetC, 10000);
  assert.equal(runway(s, '2027-01-01', cyc).safeC, Math.floor(10000 / 35));

  addLoad(s, 75, 'second half', 2000, cyc);            // $75 added later
  assert.equal(budgetCentsFor(s, cyc), 17500);
  const rw = runway(s, '2027-01-01', cyc);
  assert.equal(rw.phased, true);
  assert.equal(rw.loads.length, 2);
  assert.equal(rw.budgetC, 17500);
  assert.equal(rw.safeC, 500);                         // back to $5.00/day
});

test('adding to a whole allowance records what it started at', () => {
  const s = st();
  const cyc = '2026-12-05';
  addLoad(s, 50, 'bonus', 1000, cyc);
  const loads = loadsInCycle(s, cyc);
  assert.equal(loads.length, 2, 'the standing budget plus the new part');
  assert.equal(loads[0].amount, 175);
  assert.equal(loads[0].note, 'Starting allowance');
  assert.equal(loads[1].amount, 50);
  assert.equal(budgetCentsFor(s, cyc), 22500);
});

test('parts belong to one cycle only and never leak into another', () => {
  const s = st();
  setLoad(s, 100, '', 1000, '2027-01-05');
  assert.equal(budgetCentsFor(s, '2027-01-05'), 10000);
  assert.equal(budgetCentsFor(s, '2026-12-05'), 17500);   // still the standing budget
  assert.equal(budgetCentsFor(s, '2027-02-05'), 17500);
  assert.equal(runway(s, '2027-01-01').budgetC, 17500);
});

test('a part can be removed and put back', () => {
  const s = st();
  const cyc = '2027-01-05';
  setLoad(s, 100, '', 1000, cyc);
  const extra = addLoad(s, 75, 'rest', 2000, cyc);
  assert.equal(budgetCentsFor(s, cyc), 17500);

  const gone = removeLoad(s, extra.id, 3000);
  assert.equal(gone.amount, 75);
  assert.equal(budgetCentsFor(s, cyc), 10000);
  assert.ok(s.spendDeleted.some(t => t.id === extra.id), 'a tombstone is left');

  restoreLoad(s, gone);
  assert.equal(budgetCentsFor(s, cyc), 17500);
  assert.ok(!s.spendDeleted.some(t => t.id === extra.id));
  assert.equal(removeLoad(s, 'nope', 1), null);
});

test('removing every part falls back to the standing budget', () => {
  const s = st();
  const cyc = '2027-01-05';
  setLoad(s, 100, '', 1000, cyc);
  loadsInCycle(s, cyc).forEach(l => removeLoad(s, l.id, 2000));
  assert.equal(loadsInCycle(s, cyc).length, 0);
  assert.equal(budgetCentsFor(s, cyc), 17500);
});

test('a zero or negative part is refused', () => {
  const s = st();
  assert.equal(addLoad(s, 0, '', 1, '2027-01-05'), null);
  assert.equal(addLoad(s, -5, '', 1, '2027-01-05'), null);
  assert.equal(addLoad(s, 10, '', 1, ''), null, 'a part needs a cycle');
  assert.equal(s.spendLoads.length, 0);
});

/* ------------------------------------------------------- the vault stays out of it */
test('planning ahead and phasing the allowance never touch the vault', () => {
  const s = st({ startBalance: 0, moves: [{ id: 'v1', date: '2026-12-05', t: 1, type: 'add', amount: 800, note: '' }] });
  const beforeVault = vaultSnapshot(s);
  const beforeBal = vaultBalance(s);
  assert.equal(beforeBal, 800);

  const cyc = cycleStartFor(s, '2027-01-01', true);
  setLoad(s, 100, '', 1000, cyc);
  addLoad(s, 75, 'rest', 2000, cyc);
  const sp = logSpend(s, 20, 'January food', new Date(2027, 0, 1, 9).getTime(), cyc);
  removeLoad(s, loadsInCycle(s, cyc)[1].id, 3000);
  removeSpend(s, sp.id, 4000);

  assert.equal(vaultBalance(s), 800, 'the $800 vault is exactly $800');
  assert.equal(vaultSnapshot(s), beforeVault);
  assert.equal(s.moves.length, 1);
  assert.ok(!s.moves.some(m => /January food|rest/.test(m.note || '')));
});

test('the Feb 5 milestone inputs are identical before and after planning', () => {
  const s = st();
  // everything projection() reads to work out payday balances
  const milestoneInputs = x => JSON.stringify({
    startBalance: x.startBalance, moves: x.moves, months: x.months,
    big: x.big, income: x.income, payDay: x.payDay, goal: x.goal
  });
  const before = milestoneInputs(s);
  const cyc = '2027-01-05';
  setLoad(s, 100, '', 1000, cyc);
  addLoad(s, 75, '', 2000, cyc);
  logSpend(s, 40, 'planned', new Date(2027, 0, 2).getTime(), cyc);
  s.spendBudget = 250;
  assert.equal(milestoneInputs(s), before, 'nothing the forecast reads has moved');
});

/* ------------------------------------------------------- sync + saved data */
test('allowance parts sync across devices like spends do', () => {
  const shared = [{ id: 'l0', cycle: '2027-01-05', date: '2027-01-01', t: 1, amount: 100, note: '' }];
  const phone = { spends: [], spendLoads: shared.concat([{ id: 'p1', cycle: '2027-01-05', date: '2027-01-01', t: 2, amount: 40, note: 'phone' }]), spendDeleted: [] };
  const laptop = { spends: [], spendLoads: shared.concat([{ id: 'l1', cycle: '2027-01-05', date: '2027-01-01', t: 3, amount: 35, note: 'laptop' }]), spendDeleted: [] };

  const merged = mergeSpends(phone, laptop);
  assert.deepEqual(merged.spendLoads.map(l => l.id).sort(), ['l0', 'l1', 'p1']);
  assert.equal(merged.changed, true);
  const s = st({ spendLoads: merged.spendLoads });
  assert.equal(budgetCentsFor(s, '2027-01-05'), 17500);     // 100 + 40 + 35
  assert.equal(mergeSpends(laptop, merged).changed, false); // converged
});

test('a removed allowance part does not come back after a sync', () => {
  const s = st({ spendLoads: [{ id: 'x', cycle: '2027-01-05', date: '2027-01-01', t: 1, amount: 75, note: '' }] });
  const cloud = { spends: [], spendLoads: s.spendLoads.map(l => ({ ...l })), spendDeleted: [] };
  removeLoad(s, 'x', 5000);
  const after = mergeSpends({ spends: s.spends, spendLoads: s.spendLoads, spendDeleted: s.spendDeleted }, cloud);
  assert.deepEqual(after.spendLoads, []);
  assert.deepEqual(after.spendDeleted.map(t => t.id), ['x']);
  assert.deepEqual(mergeSpends(cloud, after).spendLoads, [], 'and stays gone on the next round trip');
});

test('saved data from before this feature still loads', () => {
  const old = { v: 3, spendBudget: 175, spends: [{ id: 'a', date: '2026-12-28', t: 1, amount: 4.5, note: 'food' }] };
  const got = hydrateSpending(old);
  assert.equal(got.spendBudget, 175);
  assert.deepEqual(got.spendLoads, [], 'the new list appears, empty');
  assert.equal(got.spends[0].cycle, undefined, 'old spends gain no stamp');
  const s = st({ spends: got.spends, spendLoads: got.spendLoads });
  assert.equal(runway(s, '2027-01-01').spentC, 450, 'and still counts where it always did');
});

test('junk in the new fields is cleaned up instead of crashing', () => {
  const got = hydrateSpending({
    spends: [{ id: 'a', date: '2027-01-01', amount: 5, note: '', cycle: 'whenever' }],
    spendLoads: [
      null, 'nope', { id: 'no-cycle', amount: 10 },
      { id: 'dup', cycle: '2027-01-05', date: '2027-01-01', t: 1, amount: 50, note: 'a' },
      { id: 'dup', cycle: '2027-01-05', date: '2027-01-01', t: 2, amount: 99, note: 'b' },
      { id: 'neg', cycle: '2027-01-05', date: 'bad', t: 3, amount: -7, note: '<b>x</b>' }
    ]
  });
  assert.equal(got.spends[0].cycle, undefined, 'a nonsense cycle is dropped');
  assert.deepEqual(got.spendLoads.map(l => l.id), ['dup', 'neg']);
  assert.equal(got.spendLoads[0].amount, 50);
  assert.equal(got.spendLoads[1].amount, 0, 'a negative part clamps to zero');
  assert.match(got.spendLoads[1].date, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(got.spendLoads[1].note, '<b>x</b>', 'stored raw, escaped at render');
});

test('the worked example end to end: $100 now, $75 later, $800 vault untouched', () => {
  const s = st({ startBalance: 0, moves: [{ id: 'v1', date: '2026-12-05', t: 1, type: 'add', amount: 800, note: '' }] });
  const before = vaultSnapshot(s);
  const cyc = cycleStartFor(s, '2027-01-01', true);        // Jan 5 – Feb 4
  setLoad(s, 100, '', 1000, cyc);
  let rw = runway(s, '2027-01-01', cyc);
  assert.equal(fromCents(rw.budgetC), 100);
  assert.equal(rw.daysLeft, 35);
  assert.equal(fromCents(rw.safeC), 2.85);                 // 100 / 35, rounded down

  addLoad(s, 75, 'second half', 2000, cyc);
  rw = runway(s, '2027-01-01', cyc);
  assert.equal(fromCents(rw.budgetC), 175);
  assert.equal(fromCents(rw.safeC), 5);                    // $5.00/day over 35 days

  logSpend(s, 4.5, 'food', new Date(2027, 0, 2).getTime(), cyc);
  logSpend(s, 12.25, 'coffee', new Date(2027, 0, 2).getTime(), cyc);
  rw = runway(s, '2027-01-02', cyc);
  assert.equal(fromCents(rw.remainC), 158.25);
  assert.equal(vaultBalance(s), 800);
  assert.equal(vaultSnapshot(s), before);
});
