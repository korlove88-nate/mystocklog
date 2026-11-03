"""Independent Python replay of shared-account planning, fills, cash and equity.
No JS engine/helper imports. Also reconstruct per-position risk from fill logs.
"""
import json,sys,math,statistics,hashlib,pathlib
out=pathlib.Path(sys.argv[1]);full=json.loads((out/(sys.argv[2] if len(sys.argv)>2 else 'phase6_0-full.json')).read_text());source=json.loads(pathlib.Path(full['source']).read_text())
assert hashlib.sha256(pathlib.Path(full['source']).read_bytes()).hexdigest()==full['sourceHash']
tickers=sorted(full['tickers']);hist=source['histories'];signals={t:{s['date']:s for s in source['signals'][t]} for t in tickers}
bars={t:{p['date']:(i,p) for i,p in enumerate(hist[t])} for t in tickers};sectors=full['sectors']
dates=sorted({p['date'] for t in tickers for p in hist[t] if '2020-01-01'<=p['date']<='2025-12-31'})
def near(a,b,label):
 assert abs(a-b)<=max(1e-6,abs(b)*1e-10),(label,a,b)
def fill(b,limit):
 return b['open'] if b['open']<=limit else limit if b['low']<=limit<=b['high'] else None
checks=0;fills=0
for policy in full['definitions']:
 run=full['runs'][policy['id']];cash=10_000_000.;pos={};ledger=[];curves=[];counter=0
 def event(date,t,kind,price,units,signal_date,limit):
  global cash
  gross=price*units;fee=gross*policy['fee'];delta=gross-fee if kind=='SELL' else -gross-fee
  cash+=delta;assert cash>=-1e-7
  ledger.append(dict(date=date,ticker=t,tradeId=pos[t]['id'],type=kind,price=price,shares=units,gross=gross,fee=fee,cashDelta=delta,cashAfter=cash,signalDate=signal_date,limit=limit,fixedTarget=pos[t]['target']))
 for date in dates:
  before=set(pos);prev={t:hist[t][bars[t][date][0]-1]['close'] for t in tickers}
  for t,p in pos.items():
   if bars[t][date][0]-p['i']>20:p['pending']=0
  marked=sum(p['units']*prev[t] for t,p in pos.items());equity=cash+marked
  reserved=sum(p['pending'] for p in pos.values());committed=marked+reserved;available=cash-reserved;slots=len(pos);sector_used={}
  for t,p in pos.items():sector_used[sectors[t]]=sector_used.get(sectors[t],0)+p['units']*prev[t]+p['pending']
  additions=[]
  for t,p in pos.items():
   i=bars[t][date][0];sig=signals[t].get(hist[t][i-1]['date'])
   if p['pending']>0 and i>p['i'] and sig and sig['score']>=70 and committed<=equity*policy['exposure']+1e-7 and sector_used[sectors[t]]<=equity*policy['sectorCap']+1e-7 and p['units']*prev[t]+p['pending']<=equity*policy['positionCap']+1e-7:additions.append((t,sig))
  inverse={}
  for t in tickers:
   i=bars[t][date][0]-1
   rr=[math.log(hist[t][j]['close']/hist[t][j-1]['close']) for j in range(i-59,i+1)]
   v=statistics.stdev(rr)
   if v>0:inverse[t]=1/v
  avg=statistics.mean(inverse.values());candidates=[]
  for t in tickers:
   sig=signals[t].get(hist[t][bars[t][date][0]-1]['date'])
   if t not in before and sig and sig['score']>=70:candidates.append((t,sig))
  candidates.sort(key=lambda x:(-x[1]['score'],x[0]));plans=[]
  for t,sig in candidates:
   weight=policy['positionWeight']
   if policy['allocation']=='inverse-vol':weight*=min(1.5,max(.5,inverse[t]/avg))
   weight=min(weight,policy['positionCap']);budget=equity*weight;sector=sectors[t]
   if sig['sell']['midpoint']<=0 or sig['buy']['midpoint']<=0 or slots>=policy['maxPositions'] or available+1e-7<budget or committed+budget>equity*policy['exposure']+1e-7 or sector_used.get(sector,0)+budget>equity*policy['sectorCap']+1e-7:continue
   plans.append((t,sig,budget));available-=budget;committed+=budget;sector_used[sector]=sector_used.get(sector,0)+budget;slots+=1
  for t,p in list(pos.items()):
   b=bars[t][date][1];exit=b['open'] if b['open']>=p['target'] else p['target'] if b['high']>=p['target'] else None
   if exit is not None:event(date,t,'SELL',exit,p['units'],p['signal'],p['target']);del pos[t]
  for t,sig in additions:
   if t not in pos:continue
   p=pos[t];price=fill(bars[t][date][1],p['add'])
   if price is not None:
    units=p['pending']/(price*(1+policy['fee']));event(date,t,'ADD',price,units,sig['date'],p['add']);p['units']+=units;p['pending']=0
  for t,sig,budget in plans:
   price=fill(bars[t][date][1],sig['buy']['midpoint'])
   if price is None or sig['sell']['midpoint']<=price:continue
   cost=budget*(.5 if policy['split'] else 1);units=cost/(price*(1+policy['fee']));counter+=1
   pos[t]={'id':f"{policy['id']}-{counter}",'i':bars[t][date][0],'units':units,'pending':budget-cost,'target':sig['sell']['midpoint'],'add':sig['buy']['low'],'signal':sig['date']}
   event(date,t,'BUY',price,units,sig['date'],sig['buy']['midpoint'])
  invested=sum(p['units']*bars[t][date][1]['close'] for t,p in pos.items());curves.append(dict(date=date,value=cash+invested,cash=cash,invested=invested,reserved=sum(p['pending'] for p in pos.values())))
 assert len(ledger)==len(run['events']),(policy['id'],len(ledger),len(run['events']))
 for a,b in zip(ledger,run['events']):
  for k,v in a.items():
   if isinstance(v,(int,float)):near(v,b[k],f"{policy['id']}:event:{k}")
   else:assert v==b[k],(policy['id'],k,v,b[k])
  fills+=1
 for a,b in zip(curves,run['curve']):
  for k in ['value','cash','invested','reserved']:near(a[k],b[k],f"{policy['id']}:curve:{k}");checks+=1
 peak=10_000_000.;mdd=0
 for c in curves:peak=max(peak,c['value']);mdd=min(mdd,c['value']/peak-1)
 summary=full['summaries'][policy['id']];near(mdd,summary['mdd'],'MDD');near(curves[-1]['value'],summary['finalValue'],'final')
 near(sum(t['pnl'] for t in run['trades']),curves[-1]['value']-10_000_000,'PnL reconciliation')
 for tr in run['trades']:
  ticker=tr['ticker'];es=[e for e in ledger if e['tradeId']==tr['id']];units=cost=0.;mae=mfe=0.
  for d in dates:
   if d<tr['entryDate'] or tr['exitDate'] and d>tr['exitDate']:continue
   today=[e for e in es if e['date']==d];b=bars[ticker][d][1];sold=next((e for e in today if e['type']=='SELL'),None)
   if sold:
    low=sold['price'] if b['open']>=tr['target'] else b['low'];high=sold['price']
   else:
    buys=[e for e in today if e['type']!='SELL']
    for e in buys:units+=e['shares'];cost+=e['gross']+e['fee']
    low=b['low'];intraday=any(b['open']>e['limit'] for e in buys)
    high=(0 if d==tr['entryDate'] else b['close']) if intraday else b['high']
   mae=min(mae,units*low/cost-1)
   if high:mfe=max(mfe,units*high/cost-1)
  near(mae,tr['mae'],'MAE');near(mfe,tr['mfe'],'MFE');near(cost,tr['cost'],'invested cost')
 print(policy['id'],'PASS',len(ledger),'fills',len(curves),'days')
for p,h in full['protectedHashes'].items():assert hashlib.sha256(pathlib.Path(p).read_bytes()).hexdigest()==h,p
result={'status':'PASS','models':len(full['definitions']),'independentFillReplays':fills,'dailyCashEquityChecks':checks,'perPositionRisk':'all MAE/MFE and cost verified from fills','pnlReconciliation':'PASS','protectedFiles':len(full['protectedHashes']),'futurePrefixChecks':full['prefixChecks']}
(out/'independent-validation.json').write_text(json.dumps(result,indent=2)+'\n');print(json.dumps(result))
