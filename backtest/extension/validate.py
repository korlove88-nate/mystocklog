"""Independent full chronological execution and reference-formula validation."""
import json,sys,math,hashlib
from pathlib import Path
from statistics import mean,median
root=Path(sys.argv[1]);full=json.loads((root/'full.json').read_text());data=json.loads(Path(full['historiesSource']).read_text());sigfile=json.loads((root/'signals.json').read_text());histories=data['histories'];signals=sigfile['signals'];trade_checks=0;ref_checks=0
start='2020-01-01';end='2025-12-31';fee=.0005

def eq(a,b):assert math.isclose(a,b,rel_tol=1e-10,abs_tol=1e-10),(a,b)
def limitfill(bar,limit):return bar['open'] if bar['open']<=limit else limit if bar['low']<=limit<=bar['high'] else None

def replay(ticker,policy,signal_source):
 prices=[p for p in histories[ticker] if p['date']<=end];sm={s['date']:s for s in signals[signal_source][ticker]};cash=1.;pos=None;trades=[];curve=[]
 for i,p in enumerate(prices):
  if p['date']<start:continue
  held=pos is not None
  if held:
   q=pos;exitprice=None
   if p['open']>=q['target']:exitprice=p['open'];q['targetHit']=True;q['mfe']=max(q['mfe'],exitprice/q['entry']-1)
   else:
    q['mae']=min(q['mae'],p['low']/q['entry']-1)
    if p['high']>=q['target']:exitprice=q['target'];q['targetHit']=True
    q['mfe']=max(q['mfe'],(exitprice if exitprice is not None else p['high'])/q['entry']-1)
   q['days']=i-q['entryIndex']
   if exitprice is None and policy['maxHold'] is not None and q['days']>=policy['maxHold']:exitprice=p['close'];q['exitReason']='timeout'
   if exitprice is not None:
    if q['targetHit']:q['exitReason']='target'
    q.update(closed=True,exit=exitprice,exitDate=p['date'],net=exitprice/q['entry']*(1-fee)/(1+fee)-1)
    cash=q['shares']*exitprice*(1-fee);trades.append(q);pos=None
  if not held:
   s=sm.get(prices[i-1]['date']) if i else None
   if s and s['score']>=70 and not(policy.get('excludeSingleBuy') and s['buyCandidateCount']==1):
    limit=s['buy'][policy['buy']];entry=limitfill(p,limit);target=s['sell'][policy['sell']]
    if entry is not None and target>entry:
     shares=cash/(entry*(1+fee));cash=0.;pos=dict(signalDate=s['date'],entryDate=p['date'],entryIndex=i,entry=entry,target=target,closed=False,targetHit=False,exitReason='open',exit=None,exitDate=None,mae=min(0.,p['low']/entry-1),mfe=max(0.,p['high']/entry-1) if p['open']<=limit else 0.,days=0,shares=shares,followupDays=len(prices)-1-i)
  invested=pos['shares']*p['close'] if pos else 0.
  curve.append(dict(date=p['date'],value=cash+invested,invested=invested))
 if pos:pos.update(days=len(prices)-1-pos['entryIndex'],net=prices[-1]['close']/pos['entry']/(1+fee)-1);trades.append(pos)
 return trades,curve

def horizon(t,h):
 p=histories[t['ticker']];i=t['entryIndex'];entry=t['entry'];target=t['target']
 if len(p)-1-i<h:return None
 if t['exitReason']=='timeout' and t['days']<=h:return dict(hit=False,mae=t['mae'],net=t['net'])
 low=min(entry,p[i]['low']);exit=p[i+h]['close'];hit=False
 for bar in p[i+1:i+h+1]:
  if bar['open']>=target:exit=bar['open'];hit=True;break
  low=min(low,bar['low'])
  if bar['high']>=target:exit=target;hit=True;break
 return dict(hit=hit,mae=low/entry-1,net=exit/entry*(1-fee)/(1+fee)-1)

for definition in full['definitions']:
 mid=definition['id'];alltrades=[];curves=[]
 for ticker,result in full['models'][mid].items():
  trades,curve=replay(ticker,definition['policy'],definition['source']);assert len(trades)==len(result['trades']),(mid,ticker)
  for e,a in zip(trades,result['trades']):
   for k,v in e.items():
    if k=='shares':continue
    if isinstance(v,float):eq(v,a[k])
    else:assert v==a[k],(mid,ticker,k,v,a[k])
   trade_checks+=1
  assert len(curve)==len(result['curve'])
  for e,a in zip(curve,result['curve']):assert e['date']==a['date'];eq(e['value'],a['value']);eq(e['invested'],a['invested'])
  alltrades.extend(result['trades']);curves.append(curve)
 m=full['summaries'][mid];closed=[t for t in alltrades if t['closed']]
 assert m['entries']==len(alltrades);assert m['closed']==len(closed);assert m['targetHits']==sum(t['targetHit'] for t in alltrades);assert m['timeouts']==sum(t['exitReason']=='timeout' for t in alltrades)
 eq(m['meanMae'],mean(t['mae'] for t in alltrades));eq(m['medianReturn'],median(t['net'] for t in closed))
 dates=sorted({x['date'] for c in curves for x in c});idx=[0]*len(curves);values=[1.]*len(curves);invested=[0.]*len(curves);peak=1.;mdd=0.;fractions=[]
 for d in dates:
  for j,c in enumerate(curves):
   while idx[j]<len(c) and c[idx[j]]['date']<=d:values[j]=c[idx[j]]['value'];invested[j]=c[idx[j]]['invested'];idx[j]+=1
  v=mean(values);peak=max(peak,v);mdd=min(mdd,v/peak-1);fractions.append(sum(invested)/sum(values))
 eq(m['equityMdd'],mdd);eq(m['cumulative'],v-1);eq(m['investedFraction'],mean(fractions))
 for h in [60,120]:
  vals=[v for t in alltrades if (v:=horizon(t,h)) is not None];a=m['h'+str(h)]
  assert a['n']==len(vals);assert a['hits']==sum(v['hit'] for v in vals);eq(a['meanMae'],mean(v['mae'] for v in vals));eq(a['medianReturn'],median(v['net'] for v in vals))

for ticker in signals['baseline']:
 annual={};refs={}
 for p in histories[ticker]:
  y=int(p['date'][:4]);r=annual.setdefault(y,dict(peak=0.,mdd=0.,count=0));r['peak']=max(r['peak'],p['close']);r['mdd']=max(r['mdd'],1-p['close']/r['peak']);r['count']+=1
  if all(yy in annual and annual[yy]['count']>=200 for yy in range(y-5,y)):
   vals=[annual[yy]['mdd'] for yy in range(y-5,y)];rolling=[annual[yy]['mdd'] for yy in range(y-4,y+1)]
   refs[p['date']]={'baseline':mean(vals),'noTrim':mean(vals),'completedMedian':median(vals),'rollingMedian':median(rolling)}
 for mode in signals:
  for s in signals[mode][ticker]:eq(s['reference'],refs[s['date']][mode]);ref_checks+=1
 a=signals['baseline'][ticker];b=signals['noTrim'][ticker];assert len(a)==len(b)
 for x,y in zip(a,b):
  assert x['date']==y['date'];assert x['score']==y['score'];assert x['sell']==y['sell'];assert y['trimmed']==False
  assert y['buyCandidateCount']==x['originalBuyCount']
  if not x['trimmed']:assert x['buy']==y['buy']
  else:assert y['buy']['low']<=x['buy']['low'] and y['buy']['high']>=x['buy']['high']
for p,h in full['oldHashes'].items():assert hashlib.sha256(Path(p).read_bytes()).hexdigest()==h,p
result={'status':'PASS','models':len(full['models']),'independentTradeReplays':trade_checks,'allDailyEquityCurves':'MATCH','horizonSummaries':len(full['models'])*2,'referenceMddChecks':ref_checks,'noTrimIsolation':'PASS','preservedFiles':len(full['oldHashes'])}
with (root/'independent-validation.json').open('x') as f:json.dump(result,f,indent=2)
print(json.dumps(result,indent=2))
