"""Independent audit of frozen-vs-recomputed average-price ladder runs."""
import hashlib
import json
import math
import sys
from collections import defaultdict
from pathlib import Path

folder = Path(sys.argv[1])
full = json.loads((folder / 'phase6_5-full.json').read_text())
source = json.loads(Path(full['source']).read_text())
bars = {ticker: {row['date']: row for row in source['histories'][ticker]} for ticker in full['tickers']}
same = lambda a, b: math.isclose(a, b, abs_tol=1e-5, rel_tol=1e-9)
sha = lambda path: hashlib.sha256(Path(path).read_bytes()).hexdigest()
assert sha(full['source']) == full['sourceHash'] and sha(full['prior']) == full['priorHash']
for path, digest in full['protectedHashes'].items():
    assert sha(path) == digest, path

checks = 0
fills = 0
for model, run in full['runs'].items():
    events = defaultdict(list)
    for event in run['events']:
        events[event['date']].append(event)
    cash = run['initial']
    positions = {}
    trade_state = {}
    peak_equity = cash
    max_drawdown = 0
    year_start = cash
    previous_year = None
    annual = []
    for day in run['curve']:
        date = day['date']
        year = date[:4]
        if year != previous_year:
            if previous_year is not None:
                annual.append((previous_year, equity / year_start - 1))
                year_start = equity
            previous_year = year
        # All percentage levels for this session use the position before this session's trades.
        anchor = {ticker: position['first'] if model == 'both' else position['gross'] / position['bought']
                  for ticker, position in positions.items()}
        for event in events[date]:
            ticker, kind = event['ticker'], event['type']
            bar = bars[ticker][date]
            price, shares = event['price'], event['shares']
            assert same(event['gross'], price * shares)
            assert same(event['fee'], event['gross'] * run['policy']['fee'])
            delta = event['gross'] - event['fee'] if kind == 'SELL' else -event['gross'] - event['fee']
            assert same(delta, event['cashDelta'])
            cash += delta
            assert same(cash, event['cashAfter'])
            if kind == 'BUY':
                assert ticker not in positions and event['signalDate'] < date
                assert same(event['anchor'], price)
                position = {'shares': shares, 'first': price, 'gross': shares * price,
                            'bought': shares, 'target': event['fixedTarget'],
                            'cost': -delta, 'proceeds': 0}
                positions[ticker] = position
                trade_state[event['tradeId']] = position
            else:
                assert ticker in positions and same(event['anchor'], anchor[ticker])
                position = positions[ticker]
                assert same(event['fixedTarget'], position['target'])
                if kind == 'ADD':
                    assert event['step'] in (0, 1)
                    assert same(event['limit'], anchor[ticker] * (1 - [0.15, 0.25][event['step']]))
                    assert same(price, bar['open'] if bar['open'] <= event['limit'] else event['limit'])
                    assert bar['low'] <= event['limit'] or bar['open'] <= event['limit']
                    position['shares'] += shares
                    position['bought'] += shares
                    position['gross'] += shares * price
                    position['cost'] -= delta
                else:
                    assert event['step'] in range(5)
                    assert same(event['limit'], anchor[ticker] * (1 + [0.25, 0.35, 0.45, 0.60, 1.0][event['step']]))
                    assert same(price, bar['open'] if bar['open'] >= event['limit'] else event['limit'])
                    assert bar['high'] >= event['limit']
                    expected = position['shares'] * [0.1, 0.2, 0.3, 0.4, 1.0][event['step']]
                    assert same(shares, expected)
                    position['shares'] -= shares
                    position['proceeds'] += delta
                    if position['shares'] < 1e-7:
                        del positions[ticker]
            fills += 1
        invested = sum(position['shares'] * bars[ticker][date]['close'] for ticker, position in positions.items())
        equity = cash + invested
        for key, value in [('cash', cash), ('invested', invested), ('value', equity), ('cashRatio', cash/equity)]:
            assert same(day[key], value), (model, date, key)
            checks += 1
        assert len(positions) == day['positions'] and day['reserved'] <= cash + 1e-5
        peak_equity = max(peak_equity, equity)
        max_drawdown = min(max_drawdown, equity/peak_equity - 1)
    annual.append((previous_year, equity/year_start - 1))
    for (year, rate), stored in zip(annual, full['annual'][model]):
        assert str(stored['year']) == year and same(stored['cumulative'], rate)
        checks += 1
    assert same(math.prod(1 + row['cumulative'] for row in full['annual'][model]), equity/run['initial'])
    assert same(full['summaries'][model]['finalValue'], equity)
    assert same(full['summaries'][model]['mdd'], max_drawdown)
    pnl = 0
    for trade in run['trades']:
        position = trade_state[trade['id']]
        value = position['proceeds'] + position['shares'] * bars[trade['ticker']][run['end']]['close'] - position['cost']
        assert same(value, trade['pnl'])
        pnl += value
    assert same(pnl, equity - run['initial'])

assert [item['id'] for item in full['ranked']] == [item['id'] for item in sorted(full['ranked'], key=lambda item: -item['finalValue'])]
report = {'status': 'PASS', 'models': len(full['runs']), 'fills': fills,
          'dailyAndAnnualChecks': checks, 'prefixChecks': full['prefixChecks'],
          'priorExactReplay': 'PASS', 'protectedFilesUnchanged': len(full['protectedHashes']),
          'averageAnchorRecomputedFromActualFills': 'PASS'}
(folder / 'independent-validation.json').write_text(json.dumps(report, indent=2) + '\n')
print(json.dumps(report))
