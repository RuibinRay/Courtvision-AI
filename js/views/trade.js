/** THE TRADE LAB — build a two-team trade and see wins, payroll, luxury tax, ticket revenue and net income move. */
import { h, select, infoTip, empty, setTeamTheme } from '../core/dom.js';
import { loadJSON, standings as loadStandings } from '../core/api.js';
import { teams, logoImg } from '../data/teams.js';
import { fmt } from '../core/format.js';
import { ASSUMPTIONS, money, teamImpact, playerValue, luxuryTax, band, topStar } from '../models/trade.js';

export const title = 'Trade Lab';
const SEASON = '2026-27';

export async function render(el, params, query) {
  const [D, T, S] = await Promise.all([loadJSON('finance/trade.json'), teams(), loadStandings()]);
  const tById = new Map(T.map(t => [t.id, t])), tByAbbr = new Map(T.map(t => [t.abbr, t]));
  const stBy = new Map(S.rows.map(r => [r.TeamID, r]));
  const tradeable = D.players.filter(p => p.id);
  const pById = new Map(tradeable.map(p => [p.id, p]));
  const rosterOf = (tid) => tradeable.filter(p => p.teamId === tid).sort((a, b) => (b.salary[SEASON] || 0) - (a.salary[SEASON] || 0));
  const assumptions = Object.fromEntries(Object.entries(ASSUMPTIONS).map(([k, v]) => [k, { ...v }]));

  const pick = (abbr, fallback) => (tByAbbr.get(String(abbr || '').toUpperCase()) || tByAbbr.get(fallback)).id;
  const state = {
    a: pick(query.a, 'LAL'), b: pick(query.b, 'BOS'),
    send: new Set(String(query.s || '').split(',').map(Number).filter(id => pById.has(id))),
    repeater: new Set(),
  };
  if (state.a === state.b) state.b = T.find(t => t.id !== state.a).id;

  const container = h('div', { class: 'container trade' }); el.append(container);
  container.append(h('div', { class: 'page-head' },
    h('div', null, h('p', { class: 'eyebrow' }, h('b', null, 'The Trade Lab'), ' · contracts · wins · the gate'), h('h1', null, 'Trade ', h('em', null, 'Lab'))),
    h('p', { class: 'lead' }, 'Pick two teams and the players each one sends. The lab prices the deal the way a front office would: wins added, salary and luxury tax paid, ticket revenue earned, and what is left as net income. Every assumption is on the page and can be changed.')));

  const builder = h('div', { class: 'trade-builder' });
  const actions = h('div', { class: 'controls trade-actions' });
  const results = h('div', { class: 'trade-results' });
  const assumptionsEl = h('div');
  const stars = h('div');
  const method = h('div');
  container.append(builder, actions, results,
    h('section', { class: 'trade-sec' }, h('div', { class: 'panel-head' }, h('div', null, h('p', { class: 'eyebrow' }, 'Your levers'), h('h3', null, 'Assumptions')), h('p', { class: 'sub' }, 'Measured values are fixed; these are the judgement calls. Drag to see how sensitive the answer is.')), assumptionsEl),
    h('section', { class: 'trade-sec', id: 'star-impact' }, stars),
    h('section', { class: 'trade-sec' }, method));

  const urlSync = () => history.replaceState(null, '', `#/trade?a=${tById.get(state.a).abbr}&b=${tById.get(state.b).abbr}${state.send.size ? '&s=' + [...state.send].join(',') : ''}`);
  const sentBy = (tid) => [...state.send].map(id => pById.get(id)).filter(p => p && p.teamId === tid);

  function teamColumn(side) {
    const tid = state[side], t = tById.get(tid), roster = rosterOf(tid), st = stBy.get(tid);
    const pay = D.payroll[tid]?.total ?? 0, b = band(pay, D.rules);
    const opts = T.filter(x => x.id !== state[side === 'a' ? 'b' : 'a']).map(x => ({ value: x.id, label: x.full }));
    const meter = payrollMeter(pay);
    const rows = roster.map(p => {
      const on = state.send.has(p.id);
      const v = playerValue(p, D.model);
      return h('tr', { class: on ? 'on' : '', onClick: () => { on ? state.send.delete(p.id) : state.send.add(p.id); draw(); }, tabindex: 0, onKeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.currentTarget.click(); } } },
        h('td', { class: 'name' }, h('span', { class: 'tick' }, on ? '✓' : ''), p.name, p.allstar?.current ? h('span', { class: 'as', title: `${p.allstar.sel}× All-Star (last ${p.allstar.last})` }, `★${p.allstar.sel}`) : null),
        h('td', null, money(p.salary[SEASON])),
        h('td', null, p.salary['2027-28'] ? money(p.salary['2027-28']) : h('span', { class: 'muted' }, 'expiring')),
        h('td', { class: p.war82 >= 0 ? '' : 'neg' }, fmt.signed(p.war82, 1)),
        h('td', { class: v.surplus >= 0 ? 'pos' : 'neg' }, money(v.surplus, { sign: true })));
    });
    return h('div', { class: 'trade-col', style: { '--tc': color(t) } },
      h('div', { class: 'trade-team' }, logoImg(t, 'logo'), h('div', { class: 'tt' }, select(opts, tid, (v) => { [...state.send].forEach(id => { if (pById.get(id)?.teamId === tid) state.send.delete(id); }); state[side] = +v; draw(); }),
        h('div', { class: 'meta' }, st ? `${st.WINS}-${st.LOSSES}` : '', ' · ', b.label, ' · payroll ', money(pay)))),
      meter,
      h('div', { class: 'table-wrap' }, h('table', { class: 'data trade-roster' },
        h('thead', null, h('tr', null, h('th', null, 'Send ▸ player'), h('th', null, '26-27'), h('th', null, '27-28'), h('th', { title: 'Wins over replacement per 82 games' }, 'WAR/82'), h('th', { title: 'Market value (WAR × league $ per win) minus salary' }, 'Surplus'))),
        h('tbody', null, rows))));
  }

  function payrollMeter(pay) {
    const R = D.rules, max = Math.max(R.apron2 * 1.12, pay * 1.04);
    const pct = (v) => `${Math.min(100, v / max * 100)}%`;
    return h('div', { class: 'pay-meter', title: `Payroll ${money(pay)} · cap ${money(R.cap)} · tax ${money(R.tax)} · aprons ${money(R.apron1)} / ${money(R.apron2)}` },
      h('i', { class: 'fill', style: { width: pct(pay) } }),
      [['cap', R.cap], ['tax', R.tax], ['1st', R.apron1], ['2nd', R.apron2]].map(([k, v]) => h('span', { class: 'mark' + (k === '1st' || k === '2nd' ? ' low' : ''), style: { left: pct(v) } }, h('b', null, k))));
  }

  function balance() {
    // fill the other side with players whose salaries match what team A sends (greedy, closest first)
    const outA = sentBy(state.a).reduce((s, p) => s + p.salary[SEASON], 0);
    if (!outA) return;
    sentBy(state.b).forEach(p => state.send.delete(p.id));
    const target = outA, pool = rosterOf(state.b).filter(p => !p.allstar?.current || target > 30e6);
    let got = 0;
    for (const p of [...pool].sort((x, y) => Math.abs(target - x.salary[SEASON]) - Math.abs(target - y.salary[SEASON]))) {
      if (got >= target * 0.8) break;
      if (got + p.salary[SEASON] <= target * 1.25 + D.rules.match.cushion) { state.send.add(p.id); got += p.salary[SEASON]; }
    }
    draw();
  }

  function impacts() {
    const A = state.a, B = state.b;
    const outA = sentBy(A), outB = sentBy(B);
    const mk = (tid, out, inc) => teamImpact({ teamId: tid, roster: rosterOf(tid), out, inc, data: D, standing: stBy.get(tid), assumptions, repeater: state.repeater.has(tid) });
    return [mk(A, outA, outB), mk(B, outB, outA)];
  }

  function resultCard(r, out, inc) {
    const t = tById.get(r.teamId);
    const sign = (v, d = 1) => fmt.signed(v, d);
    const cls = (v) => v > 0.0001 ? 'pos' : v < -0.0001 ? 'neg' : '';
    const net = r.now.net;
    const flow = waterfall([['Tickets', r.now.gate], ['Playoffs', r.now.playoff], ['Salary', r.now.salary], ['Luxury tax', r.now.tax]], net);
    const nextFlow = waterfall([['Tickets', r.next.gate], ['Playoffs', r.next.playoff], ['Salary', r.next.salary], ['Luxury tax', r.next.tax]], r.next.net);
    const sb = r.tickets.starBefore, sa = r.tickets.starAfter;
    const starLine = r.tickets.selDelta === 0
      ? (sb && sa && sb.id !== sa.id
        ? `Top star changes from ${sb.name} to ${sa.name}, both ${sa.allstar.sel}× All-Stars: same star premium, so tickets do not move.`
        : `Top star unchanged${sa ? ` (${sa.name}, ${sa.allstar.sel}× All-Star)` : ''}: no star premium either way.`)
      : `Top star ${r.tickets.starBefore ? r.tickets.starBefore.name + ` (${r.tickets.starBefore.allstar.sel}×)` : 'none'} → ${r.tickets.starAfter ? r.tickets.starAfter.name + ` (${r.tickets.starAfter.allstar.sel}×)` : 'none'}: long-run ticket premium ${sign(r.tickets.premium * 100)}% (4.7% per career selection).`;
    return h('div', { class: 'panel trade-card', style: { '--tc': color(t) } },
      h('div', { class: 'tc-head' }, logoImg(t, 'logo'), h('div', null, h('p', { class: 'eyebrow' }, t.full), h('div', { class: 'tc-net ' + cls(net) }, money(net, { sign: true })), h('p', { class: 'small muted' }, `net income change, rest of ${SEASON} (${r.remaining} games left)`))),
      h('div', { class: 'tc-moves small' }, h('span', null, 'Sends ', h('b', null, out.length ? out.map(p => p.name).join(', ') : 'nothing')), h('span', null, 'Gets ', h('b', null, inc.length ? inc.map(p => p.name).join(', ') : 'nothing'))),
      h('div', { class: 'stat-strip' },
        tile('Wins this season', sign(r.wins.delta), `${fmt.num(r.wins.before, 0)} → ${fmt.num(r.wins.after, 0)} projected · ${sign(r.wins.per82)} per 82`, cls(r.wins.delta)),
        tile('Playoff odds', `${fmt.pct(r.wins.pAfter, 0)}`, `was ${fmt.pct(r.wins.pBefore, 0)}`, cls(r.wins.pAfter - r.wins.pBefore)),
        tile('Ticket revenue', `${sign(r.now.gatePct * 100)}%`, `${money(r.now.gate, { sign: true })} on ${money(r.tickets.gateRest)} left`, cls(r.now.gate)),
        tile('Payroll', money(r.pay.after), `${money(r.pay.inSal - r.pay.outSal, { sign: true })} · ${r.pay.bandAfter.label}`, cls(r.pay.outSal - r.pay.inSal)),
        tile('Luxury tax bill', money(r.pay.taxAfter), `was ${money(r.pay.taxBefore)}${state.repeater.has(r.teamId) ? ' · repeater rates' : ''}`, cls(r.pay.taxBefore - r.pay.taxAfter))),
      h('div', { class: 'tc-check ' + (r.pay.match.ok ? 'ok' : 'bad') }, h('b', null, r.pay.match.ok ? '✓ Salaries match' : '✕ Salaries do not match'), ' ', r.pay.match.why),
      h('div', { class: 'tc-flows' },
        h('div', null, h('p', { class: 'eyebrow' }, `Rest of ${SEASON}`), flow),
        h('div', null, h('p', { class: 'eyebrow' }, '2027-28 run-rate', infoTip('A full season with next year\'s contracts, the same wins effect, and tickets re-priced (the "captured next season" share of the star premium). Expiring contracts drop to zero.')), nextFlow)),
      h('ul', { class: 'tc-notes small' },
        h('li', null, starLine),
        h('li', null, r.tickets.attendWhy),
        r.displaced.length ? h('li', null, 'Incoming minutes come out of ', r.displaced.map(d => `${d.name} (${fmt.num(d.minutes, 0)} min)`).join(', '), '.') : null,
        r.refill ? h('li', null, `The ${fmt.num(r.refill.minutes, 0)} minutes a game sent away go to the bench players who stay (average PIE ${r.refill.pie.toFixed(3)}).`) : null,
        r.tickets.selDelta ? h('li', null, `Road draw: hosts' resale floor for this team's road games moves about ${sign(r.tickets.roadDraw * 100)}%. That money goes to the home teams, so it is not in this net income.`) : null));
  }

  function tile(k, v, d, cls) { return h('div', { class: 'stat' }, h('div', { class: 'k' }, k), h('div', { class: 'v num ' + (cls || '') }, v), h('div', { class: 'd' }, d)); }

  function waterfall(items, net) {
    const max = Math.max(1, ...items.map(([, v]) => Math.abs(v)), Math.abs(net));
    const row = (label, v, cls = '') => h('div', { class: 'wf-row ' + cls },
      h('span', { class: 'wf-k' }, label),
      h('span', { class: 'wf-bar' }, h('i', { class: v >= 0 ? 'pos' : 'neg', style: { width: `${Math.abs(v) / max * 50}%`, [v >= 0 ? 'left' : 'right']: '50%' } })),
      h('span', { class: 'wf-v ' + (v > 0 ? 'pos' : v < 0 ? 'neg' : '') }, money(v, { sign: true })));
    return h('div', { class: 'wf' }, items.map(([k, v]) => row(k, v)), row('Net income', net, 'total'));
  }

  function verdict([ra, rb]) {
    const ta = tById.get(ra.teamId), tb = tById.get(rb.teamId);
    const line = (r, t) => `${t.abbr} ${r.wins.delta >= 0 ? 'gains' : 'loses'} ${fmt.num(Math.abs(r.wins.delta), 1)} wins this season and ${r.now.net >= 0 ? 'adds' : 'gives up'} ${money(Math.abs(r.now.net))} of net income`;
    const both = ra.pay.match.ok && rb.pay.match.ok;
    return h('div', { class: 'trade-verdict' },
      h('p', null, h('b', null, both ? 'Legal under the approximate matching rules. ' : 'This deal fails salary matching as built. '), `${line(ra, ta)}; ${line(rb, tb)}.`),
      h('p', { class: 'small muted' }, `League check: the two teams together ${ra.wins.per82 + rb.wins.per82 >= 0 ? 'add' : 'lose'} ${fmt.num(Math.abs(ra.wins.per82 + rb.wins.per82), 1)} wins per 82 games — minutes and fit decide who comes out ahead, not salary alone.`));
  }

  function draw() {
    setTeamTheme(color(tById.get(state.a)), color(tById.get(state.b)));
    builder.innerHTML = ''; builder.append(teamColumn('a'), h('div', { class: 'trade-swap', 'aria-hidden': 'true' }, '⇄'), teamColumn('b'));
    actions.innerHTML = '';
    actions.append(
      h('button', { class: 'btn sm', onClick: balance, disabled: !sentBy(state.a).length }, `Match ${tById.get(state.a).abbr}'s salary from ${tById.get(state.b).abbr}`),
      h('button', { class: 'btn sm ghost', onClick: () => { state.send.clear(); draw(); }, disabled: !state.send.size }, 'Clear'),
      h('span', { class: 'spacer' }),
      ...[state.a, state.b].map(tid => h('label', { class: 'chip' + (state.repeater.has(tid) ? ' on' : ''), title: 'Repeat taxpayers (in the tax 3 of the last 4 seasons) pay higher rates' }, h('input', { type: 'checkbox', checked: state.repeater.has(tid), onChange: () => { state.repeater.has(tid) ? state.repeater.delete(tid) : state.repeater.add(tid); draw(); }, style: { display: 'none' } }), `${tById.get(tid).abbr} repeater tax`)));
    results.innerHTML = '';
    const outA = sentBy(state.a), outB = sentBy(state.b);
    if (!outA.length && !outB.length) results.append(empty('Click players on either roster to put them in the deal. Start with a star from one side, then use “Match salary” to build a legal return.'));
    else { const [ra, rb] = impacts(); results.append(verdict([ra, rb]), h('div', { class: 'grid c2 trade-cards' }, resultCard(ra, outA, outB), resultCard(rb, outB, outA))); }
    urlSync();
  }

  function drawAssumptions() {
    assumptionsEl.innerHTML = '';
    const f = (a) => a.fmt === 'money' ? money(a.value) : a.fmt === 'pct' ? fmt.pct(a.value, 0) : a.fmt === 'x' ? `${a.value.toFixed(1)}×` : fmt.num(a.value, a.step < 1 ? 1 : 0);
    assumptionsEl.append(h('div', { class: 'trade-levers' }, Object.entries(assumptions).map(([k, a]) => {
      const out = h('b', null, f(a));
      return h('label', { class: 'lever' }, h('span', { class: 'lk' }, a.label, infoTip(a.why)),
        h('input', { type: 'range', min: a.min, max: a.max, step: a.step, value: a.value, onInput: (e) => { a.value = +e.target.value; out.textContent = f(a); draw(); } }), out);
    })));
  }

  function drawStars() {
    const rows = tradeable.filter(p => p.allstar?.current).map(p => {
      const v = playerValue(p, D.model);
      return { p, name: p.name, team: tById.get(p.teamId)?.abbr, sel: p.allstar.sel, starts: p.allstar.starts, war: p.war82, salary: v.salary, value: v.value, surplus: v.surplus,
        road: Math.pow(1 + D.study.visiting_star_price_pct_per_selection / 100, p.allstar.sel - 1) - 1, fill: D.markets[p.teamId]?.fill };
    });
    const cols = [['name', 'Player'], ['team', 'Team'], ['sel', 'All-Star sel.'], ['war', 'WAR/82'], ['salary', 'Salary 26-27'], ['value', 'Market value'], ['surplus', 'Surplus'], ['road', 'Road draw']];
    let key = 'surplus', dir = -1;
    const table = h('table', { class: 'data' });
    const redraw = () => {
      table.innerHTML = '';
      table.append(h('thead', null, h('tr', null, cols.map(([k, l]) => h('th', { class: k === key ? 'sorted' : '', onClick: () => { dir = k === key ? -dir : -1; key = k; redraw(); } }, l, k === key ? (dir < 0 ? ' ▼' : ' ▲') : '')))));
      const sorted = [...rows].sort((a, b) => typeof a[key] === 'string' ? a[key].localeCompare(b[key]) * dir : (a[key] - b[key]) * dir);
      table.append(h('tbody', null, sorted.map(r => h('tr', null,
        h('td', { class: 'name' }, h('a', { href: `#/player/${r.p.id}` }, r.name)), h('td', null, r.team), h('td', null, `${r.sel}${r.starts ? ` (${r.starts} as starter)` : ''}`),
        h('td', null, fmt.signed(r.war, 1)), h('td', null, money(r.salary)), h('td', null, money(r.value)), h('td', { class: r.surplus >= 0 ? 'pos' : 'neg' }, money(r.surplus, { sign: true })),
        h('td', null, `${fmt.signed(r.road * 100, 0)}%`)))));
    };
    redraw();
    const n = rows.length, avgWar = rows.reduce((s, r) => s + r.war, 0) / n, avgSal = rows.reduce((s, r) => s + r.salary, 0) / n;
    stars.append(h('div', { class: 'panel-head' }, h('div', null, h('p', { class: 'eyebrow' }, 'How much is an All-Star worth?'), h('h3', null, 'All-Star impact board')),
      h('p', { class: 'sub' }, `${n} current All-Stars (selected 2024, 2025 or 2026). Average: ${fmt.num(avgWar, 1)} wins over replacement per 82 games on ${money(avgSal)}.`)),
      h('div', { class: 'grid c3 star-facts' },
        fact(`+${D.study.visiting_star_price_pct_per_selection}%`, 'resale floor price per career All-Star selection of the visiting team\'s biggest star', `95% CI ${D.study.visiting_star_ci[0]}–${D.study.visiting_star_ci[1]}%, home-team fixed effects, 725 games of 2026-27. Replicated on 2016 StubHub data: +${D.study.replication_2016_pct}%.`),
        fact(`+${D.study.arrival_attendance_pct}%`, 'home attendance after a team trades for its first All-Star', `Mean difference-in-differences over 7 in-season arrivals, 2010–2026. Only arenas under 90% full gained; sold-out arenas could not.`),
        fact(money(D.model.dollars_per_win), 'what the league pays per win over replacement this season', `League payroll above the minimum (${money(D.model.min_salary)}) divided by total wins over replacement. A player's market value is his WAR × this rate.`)),
      h('div', { class: 'table-wrap', style: { maxHeight: '60vh' } }, table),
      h('p', { class: 'small muted' }, 'Road draw = the price premium hosts can expect when this player visits, compared with a one-time All-Star, from the measured 4.7% per selection. It is revenue for the other 29 teams, which is why stars are worth more to the league than to the team that pays them.'));
  }
  const fact = (v, k, d) => h('div', { class: 'stat star-fact' }, h('div', { class: 'v num' }, v), h('div', { class: 'k' }, k), h('div', { class: 'd' }, d));

  function drawMethod() {
    const M = D.model, R = D.rules;
    method.append(h('div', { class: 'panel-head' }, h('div', null, h('p', { class: 'eyebrow' }, 'Method'), h('h3', null, 'How the numbers are built'))),
      h('div', { class: 'grid c2 trade-method' },
        h('div', null,
          h('h4', null, '1 · Wins'),
          h('p', null, `Each player's PIE (this season, blended with half-weighted ${M.prev_season}) is compared with replacement level (PIE ${M.replacement_pie}, the ${M.replacement_basis}). `,
            `Wins over replacement per 82 = 82 × ${M.slope} × (PIE − ${M.replacement_pie}) × minutes/240 × share of games played. The ${M.slope} slope comes from predicting each team's win% (${M.seasons}, ${M.n_team_seasons} team-seasons, r = ${M.r}) from its players' previous-season PIE, so it already allows for players moving teams and regressing to the mean.`),
          h('p', null, 'Incoming minutes push out the receiving team\'s weakest rotation minutes. Minutes sent away go to the bench players who stay, at their average PIE (never below replacement). The rest-of-season effect scales by games remaining.'),
          h('h4', null, '2 · Payroll and luxury tax'),
          h('p', null, `Contracts and payrolls from Basketball-Reference (updated monthly by the site). 2026-27 cap ${money(R.cap)}; tax line ${money(R.tax)}; aprons ${money(R.apron1)} and ${money(R.apron2)}; tax charged in ${money(R.tax_step)} steps at $1.50, $1.75, $2.50, $3.25 per dollar (repeaters $2.50–$4.25). ${R.note}`),
          h('p', null, 'Salary cash is prorated to the games left; the tax is charged on the end-of-season payroll, so it moves in full. Salary matching follows the 2023 CBA tiers: 200% + cushion for small salaries, +$9.1M in the middle tier, 125% + cushion above it, 100% for teams above the first apron, no aggregation above the second.')),
        h('div', null,
          h('h4', null, '3 · Tickets'),
          h('p', null, `From your BAN-0300 study “${D.study.title}”. Fans pay to see specific famous players: +${D.study.visiting_star_price_pct_per_selection}% on the resale floor per career All-Star selection of a team's biggest star. A trade changes a team's ticket revenue through (a) that star premium, of which only a share is captured this season and more after re-pricing (your levers), and (b) attendance: +${D.study.arrival_attendance_pct}% for a first All-Star where seats are free, ${D.study.departure_attendance_pct}% when the last one leaves.`),
          h('p', null, 'Each team\'s ticket revenue is its share of the league total, set by seats sold (capacity × last season\'s fill rate) and the square root of its median resale floor price in October 2026.'),
          h('h4', null, '4 · Playoffs and net income'),
          h('p', null, 'Projected wins = current record + games left at the current pace (shrunk 10 games toward .500) + the trade\'s wins effect. Playoff odds follow a logistic curve around the playoff line. Extra playoff revenue = change in odds × expected home games × playoff gate per game.'),
          h('p', null, 'Net income change = ticket revenue + playoff revenue − salary paid − luxury tax. Not included: local TV, sponsorship and merchandise (which also follow stars), tax distributions, draft picks and trade exceptions.'),
          h('p', { class: 'small muted' }, `Sources: ${D.study.sources}. Contracts: Basketball-Reference, fetched ${fmt.date(D.fetched_at)}. Player stats: this site's NBA Stats snapshot.`))));
  }

  draw(); drawAssumptions(); drawStars(); drawMethod();
}

function color(t) { return !t ? '#7FA8FF' : (['#000000', '#111111', '#061922', '#002B5C', '#0C2340', '#002D62', '#00471B', '#1D1160', '#0E2240', '#002B5E'].includes(t.colors[0]) ? t.colors[1] : t.colors[0]); }
