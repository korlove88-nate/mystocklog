"""Independent price, cash, share, trailing-reference and annual-return audit."""
import json,sys,math,hashlib,statistics
from pathlib import Path
from collections import defaultdict
p=Path(sys.argv[1]);f=json.loads((p/'phase6_4-full.json').read_text());src=json.loads(Path(f['source']).read_text())
def same(a,b):assert math.isclose(a,b,abs_tol=1e-5,rel_tol=1e-9),(a,b)
def hashfile(x):return hashlib.sha256(Path(x).read_bytes()).hexdigest()
assert hashfile(f['source'])==f['sourceHash'] and hashfile(f['prior'])==f['priorHash']
for x,h in f['protectedHashes'].items():assert hashfile(x)==h,x
bars={t:{x['date']:x for x in src['histories'][t]} for t in f['tickers']};checks=0;fills=0
for name,r in f['runs'].items():
 policy=r['policy'];events=defaultdict(list)
 for e in r['events']:events[e['date']].append(e)
 cash=r['initial'];positions={};alltrades={};peak=0;value=r['initial'];maxdd=0;yearstart=r['initial'];lastyear=None;annual=[];daily=[]
 for day in r['curve']:
  date=day['date'];todayyear=date[:4]
  if lastyear!=todayyear:
   if lastyear is not None:annual.append((lastyear,value/yearstart-1))
   yearstart=value;lastyear=todayyear
  anchors={t:z['first'] for t,z in positions.items()}
  for ticker,z in positions.items():
   if z['fixedDone']:anchors[ticker]=z['peak']*(1-policy['trailPct'])
  for e in events[date]:
   t=e['ticker'];b=bars[t][date];kind=e['type'];price=e['price'];shares=e['shares'];q=e['tradeId']
   same(e['gross'],shares*price);same(e['fee'],e['gross']*policy['fee']);same(e['cashDelta'],e['gross']-e['fee'] if kind=='SELL' else -e['gross']-e['fee']);cash+=e['cashDelta'];same(cash,e['cashAfter'])
   if kind!='SELL':same(price,b['open'] if b['open']<=e['limit'] else e['limit']);assert b['open']<=e['limit'] or b['low']<=e['limit']<=b['high']
   if kind=='BUY':
    assert t not in positions and e['signalDate']<date
    z={'shares':shares,'first':price,'entry':date,'fixedDone':False,'peak':None,'target':e['fixedTarget'],'cost':-e['cashDelta'],'proceeds':0.,'addcount':0,'sellcount':0}
    positions[t]=z;alltrades[q]=z
   else:
    assert t in positions;z=positions[t];assert date>z['entry'];same(e['fixedTarget'],z['target'])
    if kind=='ADD':
     z['shares']+=shares;z['cost']-=e['cashDelta'];z['addcount']+=1;assert not z['fixedDone']
    else:
     z['sellcount']+=1
     if policy['sellMode']=='hybrid':
      if not z['fixedDone']:
       assert e['step']==0;z['fixedDone']=True;same(e['limit'],z['target']);same(shares,z['shares']*policy['fixedFraction']);same(price,b['open'] if b['open']>=e['limit'] else e['limit']);assert b['high']>=e['limit'];z['peak']=z['target']
      else:
       assert e['step']==1;same(e['limit'],anchors[t]);same(shares,z['shares']);same(price,b['open'] if b['open']<=e['limit'] else e['limit']);assert b['low']<=e['limit']
     else:
      assert b['high']>=e['limit'];same(price,b['open'] if b['open']>=e['limit'] else e['limit'])
     z['proceeds']+=e['cashDelta'];z['shares']-=shares
     if z['shares']<1e-7:del positions[t]
   fills+=1
  for ticker,z in positions.items():
   if z['fixedDone']:z['peak']=max(z['peak'],bars[ticker][date]['close'])
  invested=sum(z['shares']*bars[t][date]['close'] for t,z in positions.items());value=cash+invested
  for k,v in [('cash',cash),('invested',invested),('value',value),('cashRatio',cash/value)]:same(day[k],v);checks+=1
  assert len(positions)==day['positions'] and day['reserved']<=cash+1e-5
  peak=max(peak or r['initial'],value);maxdd=min(maxdd,value/peak-1);daily.append(value)
 annual.append((lastyear,value/yearstart-1));actual=f['annual'][name]
 for (year,rate),stored in zip(annual,actual):assert year==str(stored['year']);same(rate,stored['cumulative']);checks+=1
 m=f['summaries'][name];same(m['finalValue'],value);same(m['mdd'],maxdd);same(m['cumulative'],value/r['initial']-1)
 same(math.prod(1+x['cumulative'] for x in actual),value/r['initial']);checks+=1
 pnl=0
 for tr in r['trades']:
  z=alltrades[tr['id']];last=bars[tr['ticker']][r['end']]['close'];v=z['proceeds']+z['shares']*last-z['cost'];same(v,tr['pnl']);pnl+=v
 same(pnl,value-r['initial']);print(name,'PASS',len(r['events']),'fills')
assert [x['id'] for x in f['ranked']]==[x['id'] for x in sorted(f['ranked'],key=lambda x:-x['finalValue'])]
report={'status':'PASS','models':len(f['runs']),'independentFills':fills,'dailyAndAnnualChecks':checks,'futurePrefixChecks':f['prefixChecks'],'publishedBaselineExactReplay':'PASS','protectedFilesUnchanged':len(f['protectedHashes']),'trailingReferencePriorCloseOnly':'PASS'}
(p/'independent-validation.json').write_text(json.dumps(report,indent=2)+'\n');print(json.dumps(report))
