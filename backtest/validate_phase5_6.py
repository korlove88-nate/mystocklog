"""Independent Python replay of both entire position state machines and horizons."""
import json,sys,math,hashlib
from pathlib import Path
from statistics import mean,median
root=Path(sys.argv[1]);full=json.loads((root/'full.json').read_text());run=full['run'];source=json.loads((Path(run['config']['source'])/'signals.json').read_text())
fee=.0005;start=run['periodStart'];end=run['periodEnd'];checks=0

def close(a,b):
 assert math.isclose(a,b,rel_tol=1e-11,abs_tol=1e-11),(a,b)
def fill(p,limit):
 if p['open']<=limit:return p['open']
 return limit if p['low']<=limit<=p['high'] else None

def replay(ticker,mode):
 prices=[p for p in source['histories'][ticker] if p['date']<=end];signals={s['date']:s for s in source['signals'][ticker]}
 cash=1.;position=None;pending=None;trades=[];curve=[]
 for i,p in enumerate(prices):
  if p['date']<start:continue
  held=position is not None;entered=False
  if held:
   q=position
   exit_price=p['open'] if p['open']>=q['target'] else q['target'] if p['high']>=q['target'] else None
   if p['open']<q['target']:q['mae']=min(q['mae'],p['low']/q['entry']-1)
   q['mfe']=max(q['mfe'],(exit_price if exit_price else p['high'])/q['entry']-1)
   q['days']=i-q['entryIndex']
   if exit_price:
    cash=q['shares']*exit_price*(1-fee);q.update(exit=exit_price,closed=True,exitDate=p['date'],net=exit_price/q['entry']*(1-fee)/(1+fee)-1)
    trades.append(q);position=None
  candidate=None
  if not held:
   if mode=='recovery' and pending:
    s,touch_index,immediate=pending;pending=None
    if p['open']<s['sell']['midpoint']:candidate=(s,p['open'])
   if mode=='base':
    s=signals.get(prices[i-1]['date']) if i else None
    if s and s['score']>=70:
     price=fill(p,s['buy']['midpoint'])
     if price is not None and price<s['sell']['midpoint']:candidate=(s,price)
   if candidate:
    s,entry=candidate;shares=cash/(entry*(1+fee));cash=0.;entered=True
    position=dict(signalDate=s['date'],entryDate=p['date'],entryIndex=i,entry=entry,target=s['sell']['midpoint'],closed=False,exitDate=None,exit=None,mae=min(0.,p['low']/entry-1),mfe=max(0.,p['high']/entry-1) if mode=='recovery' or p['open']<=s['buy']['midpoint'] else 0.,days=0,followupDays=len(prices)-1-i,shares=shares)
   if mode=='recovery' and not entered:
    s=signals.get(prices[i-1]['date']) if i else None
    if s and s['score']>=70:
     price=fill(p,s['buy']['midpoint'])
     if price is not None and s['sell']['midpoint']>price and p['close']>s['buy']['high']:pending=(s,i,price)
  curve.append(dict(date=p['date'],value=cash+(position['shares']*p['close'] if position else 0)))
 if position:
  position['days']=len(prices)-1-position['entryIndex'];position['net']=prices[-1]['close']/position['entry']/(1+fee)-1;trades.append(position)
 return trades,curve

def horizon(t,h):
 p=[x for x in source['histories'][t['ticker']] if x['date']<=end];i=t['entryIndex'];entry=t['entry'];target=t['target']
 if len(p)-1-i<h:return None
 lows=[entry,p[i]['low']];highs=[entry]+([p[i]['high']] if p[i]['open']<=entry else []);hit=False;out=p[i+h]['close']
 for x in p[i+1:i+h+1]:
  if x['open']>=target:hit=True;out=x['open'];highs.append(out);break
  lows.append(x['low'])
  if x['high']>=target:hit=True;out=target;highs.append(target);break
  highs.append(x['high'])
 return dict(hit=hit,mae=min(lows)/entry-1,mfe=max(highs)/entry-1,net=out/entry*(1-fee)/(1+fee)-1)

for mode,key in [('base','A'),('recovery','B')]:
 alltrades=[];curves=[]
 for ticker,actual in full[mode].items():
  trades,c=replay(ticker,mode);assert len(trades)==len(actual['trades']),(ticker,mode)
  for exp,act in zip(trades,actual['trades']):
   for name,v in exp.items():
    if name=='shares':continue
    if isinstance(v,float):close(v,act[name])
    else:assert v==act[name],(ticker,name,v,act[name])
   checks+=1
  assert len(c)==len(actual['curve'])
  for x,y in zip(c,actual['curve']):assert x['date']==y['date'];close(x['value'],y['value'])
  alltrades.extend(actual['trades']);curves.append(c)
 m=run['summary'][key];closed=[t for t in alltrades if t['closed']]
 assert m['entries']==len(alltrades);assert m['closed']==len(closed)
 close(m['meanMae'],mean(t['mae'] for t in alltrades));close(m['medianReturn'],median(t['net'] for t in closed))
 dates=sorted(set(x['date'] for c in curves for x in c));idx=[0]*len(curves);vals=[1.]*len(curves);peak=1.;mdd=0.
 for d in dates:
  for j,c in enumerate(curves):
   while idx[j]<len(c) and c[idx[j]]['date']<=d:vals[j]=c[idx[j]]['value'];idx[j]+=1
  value=mean(vals);peak=max(peak,value);mdd=min(mdd,value/peak-1)
 close(m['cumulative'],value-1);close(m['equityMdd'],mdd)
 for h in [60,120]:
  vals=[v for t in alltrades if (v:=horizon(t,h)) is not None];hm=m['h'+str(h)]
  assert hm['n']==len(vals);assert hm['hits']==sum(v['hit'] for v in vals)
  close(hm['meanMae'],mean(v['mae'] for v in vals));close(hm['medianReturn'],median(v['net'] for v in vals))
for p,h in full['oldHashes'].items():assert hashlib.sha256(Path(p).read_bytes()).hexdigest()==h,p
report={'status':'PASS','independentTradeReplays':checks,'models':2,'allTickerDailyEquityCurves':'MATCH','horizonSummaries':4,'originalFilesPreserved':len(full['oldHashes'])}
with (root/'independent-validation.json').open('x') as f:json.dump(report,f,indent=2)
print(json.dumps(report,indent=2))
