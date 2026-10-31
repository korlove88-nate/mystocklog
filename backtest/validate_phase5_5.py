"""Independent Python check of emitted cohorts against the frozen TOSS candles."""
import sys, json, math, hashlib
from pathlib import Path
from statistics import mean
root=Path(sys.argv[1]); full=json.loads((root/'full.json').read_text()); checkpoint=json.loads((root/'signals.json').read_text())
checked=0
for cohort in ('primary','diagnostic'):
    seen=set(); previous={}
    for obs in sorted(full[cohort],key=lambda x:(x['ticker'],x['entryDate'])):
        ticker=obs['ticker']; prices=checkpoint['histories'][ticker]
        idx=next(i for i,p in enumerate(prices) if p['date']==obs['entryDate'])
        key=(ticker,obs['entryDate']); assert key not in seen; seen.add(key)
        if cohort=='diagnostic' and ticker in previous: assert idx-previous[ticker]>120
        previous[ticker]=idx
        assert prices[idx-1]['date']==obs['signalDate']
        sig=next(s for s in checkpoint['signals'][ticker] if s['date']==obs['signalDate'])
        assert obs['confidence']==sig['buy']['confidence']; assert obs['target']==sig['sell']['midpoint']
        limit=sig['buy']['midpoint']; b=prices[idx]
        assert obs['entry']==(b['open'] if b['open']<=limit else limit)
        assert b['open']<=limit or b['low']<=limit<=b['high']
        if cohort=='primary': assert sig['score']>=70
        for h in (60,120):
            actual=obs['horizons'][str(h)]
            enough=len(prices)-1-idx>=h; assert actual['eligible']==enough
            if not enough: continue
            entry=obs['entry']; target=obs['target']; lows=[entry,b['low']]; highs=[entry]+([b['high']] if b['open']<=entry else [])
            hit=False; day=None; exit_price=prices[idx+h]['close']
            for j in range(1,h+1):
                b=prices[idx+j]
                if b['open']>=target:
                    hit=True; day=j; exit_price=b['open']; highs.append(exit_price); break
                lows.append(b['low'])
                if b['high']>=target:
                    hit=True; day=j; exit_price=target; highs.append(target); break
                highs.append(b['high'])
            expected={'hit':hit,'days':day,'mae':min(lows)/entry-1,'mfe':max(highs)/entry-1,'netReturn':exit_price/entry*.9995/1.0005-1}
            for k,v in expected.items():
                if isinstance(v,(float,)):
                    assert math.isclose(actual[k],v,abs_tol=1e-12),(cohort,key,h,k,actual[k],v)
                else: assert actual[k]==v
            checked+=1
            b=prices[idx]
# Independent rank-correlation computation, including ties.
def ranks(vals):
    s=sorted(vals)
    return [mean(i+1 for i,x in enumerate(s) if x==v) for v in vals]
def rho(xs,ys):
    a=ranks(xs); b=ranks(ys); am=mean(a); bm=mean(b)
    va=sum((x-am)**2 for x in a); vb=sum((y-bm)**2 for y in b)
    return sum((x-am)*(y-bm) for x,y in zip(a,b))/math.sqrt(va*vb) if va and vb else None
for t in full['run']['summary']['tests']:
    h=str(t['horizon']); rows=[o for o in full['primary'] if o['horizons'][h]['eligible']]
    for key,ys in [('success',[int(o['horizons'][h]['hit']) for o in rows]),('adverseMagnitude',[-o['horizons'][h]['mae'] for o in rows])]:
        assert math.isclose(rho([o['confidence'] for o in rows],ys),t['correlation'][key],abs_tol=1e-12)
for p,expected in checkpoint['oldHashes'].items(): assert hashlib.sha256(Path(p).read_bytes()).hexdigest()==expected,p
report={'status':'PASS','independentHorizonChecks':checked,'primaryEntries':len(full['primary']),'diagnosticNonOverlappingEntries':len(full['diagnostic']),'rankCorrelationChecks':4,'protectedFilesUnchanged':len(checkpoint['oldHashes'])}
with (root/'independent-validation.json').open('x') as f:json.dump(report,f,indent=2)
print(json.dumps(report,indent=2))
