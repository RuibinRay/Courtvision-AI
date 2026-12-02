/**
 * Trade Lab model: what a trade does to each team's wins, payroll, luxury tax, ticket revenue and net income.
 *
 * Every number traces to one of three places (data/finance/trade.json):
 *   model  - wins over replacement from PIE, calibrated on this snapshot (last season's PIE -> this season's W%)
 *   study  - the BAN-0300 All-Star ticket study (TixInfo 2026-27, StubHub 2016, Basketball-Reference attendance)
 *   rules  - the 2026-27 cap, tax line, aprons, tax brackets and trade-matching thresholds
 * plus the user-adjustable assumptions in ASSUMPTIONS (shown and editable on the page).
 */
export const ASSUMPTIONS = {
  leagueGate: { value: 2.7e9, min: 1.5e9, max: 4.5e9, step: 0.1e9, label: 'League ticket revenue / season', fmt: 'money',
    why: 'Regular-season gate receipts for all 30 teams. Public estimates sit around $2.5-3B; each team\'s share is set by arena size, fill rate and its 2026-27 resale prices.' },
  captureNow: { value: 0.15, min: 0, max: 1, step: 0.05, label: 'Star premium captured this season', fmt: 'pct',
    why: 'Season tickets are already sold, and the study found no significant price move in the two weeks after the Kawhi trade (+1.7%, CI -1.7 to +5.2). So only a small share of the long-run star premium reaches this season\'s gate.' },
  captureNext: { value: 0.5, min: 0, max: 1, step: 0.05, label: 'Star premium captured next season', fmt: 'pct',
    why: 'When the team re-prices for 2027-28 it can charge part of the measured +4.7% per All-Star selection. Half is a cautious middle; the study measured the premium on visiting stars.' },
  playoffHomeGames: { value: 3, min: 1, max: 8, step: 0.5, label: 'Expected playoff home games if in', fmt: 'num',
    why: 'A first-round exit gives 2-3 home games; deeper runs add more. Applied to the change in playoff probability.' },
  playoffGateMult: { value: 1.6, min: 1, max: 3, step: 0.1, label: 'Playoff gate vs a regular-season game', fmt: 'x',
    why: 'Playoff tickets sell above regular-season prices.' },
  playoffLine: { value: 42, min: 36, max: 48, step: 1, label: 'Wins for a 50% playoff chance', fmt: 'num',
    why: 'In the play-in era, roughly 42 wins makes a team a coin flip to reach the first round.' },
};

const SEASON = '2026-27', NEXT = '2027-28';

export function money(v, { sign = false, d = 1 } = {}) {
  if (v == null || Number.isNaN(v)) return '—';
  const s = v < 0 ? '−' : sign && v > 0 ? '+' : '';
  const a = Math.abs(v);
  if (a >= 1e9) return `${s}$${(a / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${s}$${(a / 1e6).toFixed(d)}M`;
  if (a >= 1e3) return `${s}$${Math.round(a / 1e3)}K`;
  return `${s}$${Math.round(a)}`;
}

/** Luxury tax owed on a payroll (non-repeater or repeater schedule). */
export function luxuryTax(payroll, rules, repeater = false) {
  let over = payroll - rules.tax; if (over <= 0) return 0;
  const rates = repeater ? rules.repeater_rates : rules.tax_rates;
  let tax = 0, i = 0;
  while (over > 0) {
    const chunk = Math.min(over, rules.tax_step);
    const rate = i < rates.length ? rates[i] : rates[rates.length - 1] + rules.tax_rate_increment * (i - rates.length + 1);
    tax += chunk * rate; over -= chunk; i++;
  }
  return tax;
}

export function band(payroll, rules) {
  if (payroll > rules.apron2) return { key: 'apron2', label: 'Above 2nd apron' };
  if (payroll > rules.apron1) return { key: 'apron1', label: 'Above 1st apron' };
  if (payroll > rules.tax) return { key: 'tax', label: 'In the tax' };
  if (payroll > rules.cap) return { key: 'over', label: 'Over the cap' };
  return { key: 'under', label: 'Under the cap' };
}

/** Salary-matching check for the team taking `incoming` while sending `outgoing` (2023 CBA, approximate). */
export function matching(payrollAfter, outgoing, incoming, nOut, rules) {
  const m = rules.match;
  if (incoming <= outgoing) return { ok: true, why: 'Takes back no more salary than it sends.' };
  if (payrollAfter <= rules.cap) return { ok: true, why: 'Stays under the cap after the trade, so cap room absorbs the extra salary.' };
  if (payrollAfter > rules.apron2 && nOut > 1) return { ok: false, why: 'Above the 2nd apron a team cannot combine salaries to take back a bigger contract.' };
  if (payrollAfter > rules.apron1) return { ok: false, why: `Above the 1st apron after the trade, so incoming salary must not exceed outgoing (${money(outgoing)}).`, limit: outgoing };
  const limit = outgoing <= m.small_max ? 2 * outgoing + m.cushion : outgoing <= m.mid_max ? outgoing + m.mid_add : 1.25 * outgoing + m.cushion;
  return incoming <= limit
    ? { ok: true, why: `Within the matching limit of ${money(limit)} for ${money(outgoing)} sent.`, limit }
    : { ok: false, why: `Takes back ${money(incoming)}; an over-cap team sending ${money(outgoing)} may take back at most ${money(limit)}.`, limit };
}

/** Each team's share of league ticket revenue: seats sold x a price index (square root of its resale floor,
 *  because floor prices spread far wider than average prices do). */
export function gateShares(markets) {
  const w = {}; let tot = 0;
  for (const [id, m] of Object.entries(markets)) { w[id] = m.capacity * Math.min(1, m.fill) * Math.sqrt(m.floor); tot += w[id]; }
  for (const id in w) w[id] /= tot;
  return w;
}

const logistic = (x) => 1 / (1 + Math.exp(-x));
export const playoffProb = (wins, line) => logistic((wins - line) / 3);

/** Highest career All-Star selection count among a roster's current (last three games) All-Stars. */
export function topStar(roster) {
  let best = null;
  for (const p of roster) if (p.allstar?.current && (!best || p.allstar.sel > best.allstar.sel)) best = p;
  return best;
}

/**
 * Wins effect of a roster change, in win% per game. Incoming minutes push out the team's weakest
 * rotation minutes (valued at their own PIE); minutes sent away go to the remaining bench at its average PIE.
 */
function winPctDelta(before, out, inc, model) {
  const R = model.replacement_pie, k = model.slope;
  const minutes = (p) => p.mpg * p.avail;
  const val = (p, mins) => k * (p.pie - R) * mins / 240;
  let d = inc.reduce((s, p) => s + val(p, minutes(p)), 0) - out.reduce((s, p) => s + val(p, minutes(p)), 0);
  let extra = inc.reduce((s, p) => s + minutes(p), 0) - out.reduce((s, p) => s + minutes(p), 0);
  const outIds = new Set(out.map(p => p.id));
  const bench = before.filter(p => !outIds.has(p.id) && p.mpg >= 8).sort((a, b) => a.pie - b.pie);
  const displaced = [];
  for (const p of bench) {
    if (extra <= 0) break;
    const take = Math.min(extra, minutes(p)); d -= val(p, take); extra -= take;
    if (take >= 0.5) displaced.push({ name: p.name, minutes: take });
  }
  let refill = null;
  if (extra < 0) {
    // minutes sent away go to the bench players who stay (their average PIE, never below replacement)
    const reserves = before.filter(p => !outIds.has(p.id) && p.mpg > 0 && p.mpg < 20);
    const pie = reserves.length ? reserves.reduce((s, p) => s + p.pie, 0) / reserves.length : R;
    refill = { minutes: -extra, pie: Math.max(R, pie) };
    d += k * (refill.pie - R) * refill.minutes / 240;
  }
  return { winPct: d, displaced, refill };
}

/** Full effect of a trade on one team. */
export function teamImpact({ teamId, roster, out, inc, data, standing, assumptions, repeater }) {
  const { rules, model, study, markets, payroll } = data;
  const A = Object.fromEntries(Object.entries(assumptions).map(([k, v]) => [k, v.value ?? v]));
  const gp = standing ? standing.WINS + standing.LOSSES : data.team_gp[teamId] || 0;
  const w = standing?.WINS ?? 0;
  const remaining = Math.max(0, 82 - gp), frac = remaining / 82;
  const sal = (p, s = SEASON) => p.salary?.[s] || 0;
  const sum = (a, s) => a.reduce((t, p) => t + sal(p, s), 0);

  // on court
  const { winPct, displaced, refill } = winPctDelta(roster, out, inc, model);
  const pace = gp ? (w + 0.5 * 10) / (gp + 10) : 0.5;                      // current win%, shrunk 10 games toward .500
  const winsBefore = w + pace * remaining;
  const winsAfter = winsBefore + winPct * remaining;
  const pBefore = playoffProb(winsBefore, A.playoffLine), pAfter = playoffProb(winsAfter, A.playoffLine);

  // payroll, tax, matching
  const payBefore = payroll[teamId]?.total ?? sum(roster);
  const outSal = sum(out), inSal = sum(inc);
  const payAfter = payBefore - outSal + inSal;
  const taxBefore = luxuryTax(payBefore, rules, repeater), taxAfter = luxuryTax(payAfter, rules, repeater);
  const match = matching(payAfter, outSal, inSal, out.length, rules);

  // tickets
  const share = gateShares(markets)[teamId] || 1 / 30;
  const gate = A.leagueGate * share, gatePerGame = gate / 41;
  const m = markets[teamId] || { fill: 0.95 };
  const kept = roster.filter(p => !out.some(o => o.id === p.id));
  const after = [...kept, ...inc];
  const starBefore = topStar(roster), starAfter = topStar(after);
  const selDelta = (starAfter?.allstar.sel || 0) - (starBefore?.allstar.sel || 0);
  const premium = Math.pow(1 + study.visiting_star_price_pct_per_selection / 100, selDelta) - 1;   // long-run star premium
  const hadStar = roster.some(p => p.allstar?.current), hasStar = after.some(p => p.allstar?.current);
  const headroom = Math.max(0, 1 - m.fill);
  let attend = 0, attendWhy = 'No change in whether the team has an All-Star, so no attendance effect.';
  if (!hadStar && hasStar) { attend = Math.min(headroom, study.arrival_attendance_pct / 100 * Math.min(1, headroom / 0.10)); attendWhy = headroom < 0.02 ? 'First All-Star, but the arena is already ~full, so attendance cannot rise.' : `First All-Star: +${(study.arrival_attendance_pct).toFixed(1)}% attendance where seats are free (arena ${(m.fill * 100).toFixed(0)}% full).`; }
  if (hadStar && !hasStar) { attend = study.departure_attendance_pct / 100; attendWhy = `Loses its last All-Star: ${study.departure_attendance_pct}% attendance (measured, not significant).`; }
  const gateNow = gate * frac * ((1 + premium * A.captureNow) * (1 + attend) - 1);
  const playoffNow = (pAfter - pBefore) * A.playoffHomeGames * gatePerGame * A.playoffGateMult;
  const cashNow = (inSal - outSal) * frac;
  const taxNow = taxAfter - taxBefore;
  const netNow = gateNow + playoffNow - cashNow - taxNow;

  // next season run-rate (2027-28): full 82 games, next-year salaries, re-priced tickets
  const payNextBefore = payroll[teamId]?.next ?? sum(roster, NEXT);
  const outNext = sum(out, NEXT), inNext = sum(inc, NEXT);
  const payNextAfter = payNextBefore - outNext + inNext;
  const baseNext = 41 + (pace - 0.5) * 82;
  const pNb = playoffProb(baseNext, A.playoffLine), pNa = playoffProb(baseNext + winPct * 82, A.playoffLine);
  const stillStar = starAfter && (starAfter.salary?.[NEXT] || 0) > 0;                       // the premium needs the star under contract
  const gateNext = gate * ((1 + (stillStar ? premium : 0) * A.captureNext) * (1 + attend) - 1);
  const playoffNext = (pNa - pNb) * A.playoffHomeGames * gatePerGame * A.playoffGateMult;
  const cashNext = inNext - outNext;
  const taxNext = luxuryTax(payNextAfter, rules, repeater) - luxuryTax(payNextBefore, rules, repeater);
  const netNext = gateNext + playoffNext - cashNext - taxNext;

  // road draw: what the other 29 hosts gain when this team visits (league effect, not this team's revenue)
  const roadDraw = premium;

  return {
    teamId, gp, remaining, frac, displaced, refill,
    wins: { before: winsBefore, after: winsAfter, delta: winsAfter - winsBefore, per82: winPct * 82, pBefore, pAfter },
    pay: { before: payBefore, after: payAfter, outSal, inSal, bandBefore: band(payBefore, rules), bandAfter: band(payAfter, rules), taxBefore, taxAfter, match },
    tickets: { gate, gateRest: gate * frac, share, premium, selDelta, starBefore, starAfter, attend, attendWhy, fill: m.fill, roadDraw },
    now: { gate: gateNow, playoff: playoffNow, salary: -cashNow, tax: -taxNow, net: netNow, gatePct: gate * frac ? gateNow / (gate * frac) : 0 },
    next: { gate: gateNext, playoff: playoffNext, salary: -cashNext, tax: -taxNext, net: netNext, gatePct: gateNext / gate, payBefore: payNextBefore, payAfter: payNextAfter, stillStar },
  };
}

/** Market value of a player on this season's numbers: wins over replacement priced at the league's $/win. */
export function playerValue(p, model) {
  const value = Math.max(model.min_salary, model.min_salary + p.war82 * model.dollars_per_win);
  const salary = p.salary?.[SEASON] || 0;
  return { value, salary, surplus: value - salary };
}
