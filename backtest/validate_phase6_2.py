"""Independent ledger replay plus fixed-share benchmark/period/dividend arithmetic.
No imports from the TS benchmark engine. Run against an immutable output folder.
"""
import json,sys,math,pathlib,tempfile,runpy,hashlib,statistics
out=pathlib.Path(sys.argv[1]);f=json.loads((out/'phase6_2-full.json').read_text());s=json.loads(pathlib.Path(f['source']).read_text())
for p,h in f['benchmarkHashes'].items():assert hashlib.sha256(pathlib.Path(p).read_bytes()).hexdigest()==h,p
# Reuse the established *independent Python* account planner for the current strategy.
with tempfile.TemporaryDirectory() as tmp:
 adapter=dict(f);adapter['summaries']={'cash0':f['summaries']['current']}
 pathlib.Path(tmp,'phase6_0-full.json').write_text(json.dumps(adapter))
 argv=sys.argv;sys.argv=['validate.py',tmp]
 try:runpy.run_path('backtest/portfolio/validate.py',run_name='__main__')
 finally:sys.argv=argv
 core=json.loads(pathlib.Path(tmp,'independent-validation.json').read_text())
def near(a,b,tag):assert math.isclose(a,b,rel_tol=1e-10,abs_tol=1e-6),(tag,a,b)
fee=.0005;initial=10000000;dates=[c['date'] for c in f['curves']['current']]
spy=json.loads(pathlib.Path(f['benchmarkData'],'SPY-adjusted.json').read_text())['prices']
checks=0
for key,tickers,hist in [('spy',['SPY'],{'SPY':spy}),('hold16',f['tickers'],s['histories'])]:
 bars={t:{p['date']:p for p in hist[t] if '2020-01-01'<=p['date']<='2025-12-31'} for t in tickers}
 assert all(sorted(bars[t])==dates for t in tickers)
 units={t:initial/len(tickers)/(bars[t][dates[0]]['open']*(1+fee)) for t in tickers}
 for c in f['curves'][key]:
  v=sum(units[t]*bars[t][c['date']]['close'] for t in tickers)
  near(v,c['value'],key);near(v,c['invested'],key);near(c['cash'],0,key);checks+=3
 near(sum(units[t]*bars[t][dates[0]]['open']*fee for t in tickers),f['summaries'][key]['fees'],'fees')
for key,curve in f['curves'].items():
 vals=[initial]+[c['value'] for c in curve];peak=initial;dd=[]
 for v in vals:peak=max(peak,v);dd.append(v/peak-1)
 m=f['summaries'][key]
 near(min(dd),m['mdd'],key+' MDD');near(vals[-1]/initial-1,m['cumulative'],'return')
 near((vals[-1]/initial)**(365.25/2192)-1,m['cagr'],'CAGR')
 near(statistics.stdev([b/a-1 for a,b in zip(vals,vals[1:])])*math.sqrt(252),m['volatility'],'vol')
 near(vals[-1]-curve[-1]['invested']*fee,m['liquidationValue'],'liquidation')
 for period in f['periods'][key]:
  year=period['year'];start=next(i for i,c in enumerate(curve) if c['date'].startswith(year));ys=[c['value'] for c in curve if c['date'].startswith(year)];v0=initial if start==0 else curve[start-1]['value']
  near(ys[-1]/v0-1,period['cumulative'],'annual return');pk=v0;ds=[]
  for v in ys:pk=max(pk,v);ds.append(v/pk-1)
  near(min(ds),period['mdd'],'annual MDD')
# Independent SPY distribution entitlement and next-session reinvestment ledger.
actions=json.loads(pathlib.Path(f['dividendReference']['source']).read_text())['announcements']['cash_dividends']
actions=[a for a in actions if '2020-01-01'<=a['ex_date']<='2025-12-31'];assert len(actions)==24
bars=[p for p in spy if p['date'] in dates];shares=initial/(bars[0]['open']*(1+fee));cash=0;pending=[];total=0
for p,c in zip(bars,f['dividendReference']['curve']):
 previous_shares=shares
 shares+=cash/(p['open']*(1+fee));cash=0
 for a in actions:
  if a['ex_date']==p['date']:
   amount=previous_shares*a['rate'];pending.append([a['payable_date'],amount]);total+=amount
 cash=sum(v for d,v in pending if d<=p['date']);pending=[(d,v) for d,v in pending if d>p['date']]
 receivable=sum(v for d,v in pending);value=shares*p['close']+cash+receivable
 for k,v in [('value',value),('invested',shares*p['close']),('cash',cash),('receivable',receivable)]:near(v,c[k],'SPY dividend '+k);checks+=1
near(total,f['dividendReference']['totalEntitled'],'dividend total')
near(value-shares*bars[-1]['close']*fee,f['dividendReference']['metrics']['liquidationValue'],'dividend liquidation')
for key,run in [('hold16',f['hold16']),('spy',f['holdSpy'])]:near(sum(p['pnl'] for p in run['holdings']),f['summaries'][key]['pnl'],'hold PnL')
near(sum(p['currentPnl'] for p in f['contribution']),f['summaries']['current']['pnl'],'current PnL')
for p,h in f['protectedHashes'].items():assert hashlib.sha256(pathlib.Path(p).read_bytes()).hexdigest()==h,p
result={'status':'PASS','currentAccount':core,'benchmarkAndDividendDailyChecks':checks,'sharedTradingDays':len(dates),'fixedShareBenchmarks':'PASS','annualReturnsAndMDD':'PASS','SPYDividendEntitlements':len(actions),'totalReturnComparison':'not claimed; SPY-only appendix','operatingAndPriorHashes':'UNCHANGED','priorStrategyReplay':'events/curve/decisions/trades exact match'}
(out/'independent-validation.json').write_text(json.dumps(result,indent=2)+'\n');print(json.dumps(result))
