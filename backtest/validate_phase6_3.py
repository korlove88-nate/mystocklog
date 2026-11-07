"""Independent Python replay of diagnostic fills, reservations, risk and daily equity."""
import json,sys,math,hashlib,statistics
from pathlib import Path
from collections import defaultdict
out=Path(sys.argv[1]); f=json.loads((out/'phase6_3-full.json').read_text()); src=json.loads(Path(f['source']).read_text())
def same(a,b):
    assert math.isclose(a,b,rel_tol=1e-9,abs_tol=1e-6),(a,b)
def digest(p):return hashlib.sha256(Path(p).read_bytes()).hexdigest()
assert digest(f['source'])==f['sourceHash'] and digest(f['prior'])==f['priorHash']
for p,h in f['protectedHashes'].items():assert digest(p)==h,p
hist={t:{b['date']:(i,b) for i,b in enumerate(src['histories'][t])} for t in f['tickers']}
signals={t:{s['date']:s for s in src['signals'][t]} for t in f['tickers']}
checked=0;fills=0
for name,r in f['runs'].items():
    policy=r['policy'];cash=r['initial'];alltrades={};held={};events=defaultdict(list);decision=defaultdict(list);peak=cash;mdd=0;previous_value=cash;returns=[]
    for e in r['events']:events[e['date']].append(e)
    for d in r['decisions']:decision[d['date']].append(d)
    def risk(t,price,up):
        value=(t['proceeds']+t['shares']*price)/t['cost']-1
        t['mfe' if up else 'mae']=(max if up else min)(t['mfe' if up else 'mae'],value)
    for c in r['curve']:
        date=c['date']; prev={t:src['histories'][t][hist[t][date][0]-1]['close'] for t in f['tickers']}
        for ticker,t in held.items():
            if policy['buyMode']=='zone' and hist[ticker][date][0]-t['entryIndex']>20:t['pending']=0
        marked=sum(t['shares']*prev[ticker] for ticker,t in held.items()); eq=cash+marked;reserved=sum(t['pending'] for t in held.values());committed=marked+reserved;available=cash-reserved;slots=len(held)
        sectors=defaultdict(float)
        for ticker,t in held.items():sectors[f['sectors'][ticker]]+=t['shares']*prev[ticker]+t['pending']
        anchors={ticker:t['firstPrice'] if policy['anchor']=='first' else t['buyGross']/t['boughtShares'] for ticker,t in held.items()}
        for d in decision[date]:
            sector=f['sectors'][d['ticker']];s=signals[d['ticker']][d['signalDate']]
            assert d['signalDate']<date and s['score']>=70 and d['ticker'] not in held
            same(d['budget'],eq*.15);same(d['equity'],eq);same(d['available'],available);same(d['committed'],committed);same(d['sectorUsed'],sectors[sector])
            reason=('invalid' if s['sell']['midpoint']<=0 or s['buy']['midpoint']<=0 else 'positions' if slots>=policy['maxPositions'] else 'cash' if available+1e-7<d['budget'] else 'exposure' if committed+d['budget']>eq*policy['exposure']+1e-7 else 'sector' if sectors[sector]+d['budget']>eq*policy['sectorCap']+1e-7 else 'submitted')
            assert d['status']==reason,(name,date,d['ticker'],reason)
            if reason=='submitted':available-=d['budget'];committed+=d['budget'];sectors[sector]+=d['budget'];slots+=1
        intraday_add=set();intraday_sell=set()
        for e in events[date]:
            ticker=e['ticker'];index,bar=hist[ticker][date];kind=e['type'];step=e['step'];price=e['price'];shares=e['shares'];identifier=e['tradeId']
            assert e['signalDate']<date
            same(e['gross'],price*shares);same(e['fee'],e['gross']*policy['fee']);same(e['cashDelta'],(e['gross']-e['fee']) if kind=='SELL' else -(e['gross']+e['fee']))
            cash+=e['cashDelta'];same(cash,e['cashAfter']);assert cash>=-1e-7
            if kind!='SELL':
                expected=bar['open'] if bar['open']<=e['limit'] else e['limit'];assert bar['open']<=e['limit'] or bar['low']<=e['limit']<=bar['high'];same(price,expected)
            else:
                expected=bar['open'] if bar['open']>=e['limit'] else e['limit'];assert bar['high']>=e['limit'];same(price,expected)
            if kind=='BUY':
                assert ticker not in held and identifier not in alltrades
                d=next(d for d in decision[date] if d['ticker']==ticker);assert d['status']=='submitted';same(-e['cashDelta'],d['budget']*policy['first'])
                s=signals[ticker][e['signalDate']];same(e['limit'],s['buy']['midpoint']);same(e['fixedTarget'],s['sell']['midpoint']);assert e['fixedTarget']>price
                t={'shares':shares,'initialShares':shares,'boughtShares':shares,'cost':-e['cashDelta'],'buyGross':e['gross'],'proceeds':0.,'firstPrice':price,'target':e['fixedTarget'],'addLimit':s['buy']['low'],'entryIndex':index,'entryDate':date,'pending':d['budget']+e['cashDelta'],'budget':d['budget'],'adds':set(),'sells':set(),'sellBase':None,'mae':0.,'mfe':0.,'closed':False,'ticker':ticker}
                held[ticker]=t;alltrades[identifier]=t;same(e['anchor'],price)
            else:
                assert ticker in held;t=held[ticker];assert index>t['entryIndex'];same(e['anchor'],anchors[ticker]);same(e['fixedTarget'],t['target'])
                if kind=='ADD':
                    assert step not in t['adds'] and (not t['sells'] or policy['allowAfterSell'])
                    expected_cost=t['pending'] if policy['buyMode']=='zone' else t['budget']*[.1,.25][step]
                    limit=t['addLimit'] if policy['buyMode']=='zone' else anchors[ticker]*(1-[.15,.25][step])
                    same(e['limit'],limit);same(-e['cashDelta'],expected_cost);assert expected_cost<=t['pending']+1e-6
                    if policy['buyMode']=='zone':assert index-t['entryIndex']<=20 and signals[ticker][e['signalDate']]['score']>=70
                    t['cost']-=e['cashDelta'];t['buyGross']+=e['gross'];t['shares']+=shares;t['boughtShares']+=shares;t['pending']=max(0,t['pending']-expected_cost);t['adds'].add(step)
                else:
                    assert step not in t['sells']
                    risk(t,price if bar['open']>=e['limit'] else bar['low'],False);risk(t,price,True)
                    if t['sellBase'] is None:t['sellBase']=t['shares']
                    limit=t['target'] if policy['sellMode']=='fixed' else anchors[ticker]*(1+[.25,.35,.45,.6,1][step]);same(e['limit'],limit)
                    base=t['shares'] if policy['quantity']=='remaining' else t['initialShares'] if policy['quantity']=='initial' else t['sellBase']
                    expected_shares=t['shares'] if policy['sellMode']=='fixed' or step==4 else min(t['shares'],base*[.1,.2,.3,.4,1][step]);same(shares,expected_shares)
                    t['proceeds']+=e['cashDelta'];t['shares']-=shares;t['sells'].add(step)
                    if not policy['allowAfterSell']:t['pending']=0
                    if t['shares']<=1e-7:t['shares']=0;t['pending']=0;t['closed']=True;t['exitDate']=date;del held[ticker]
                    if bar['open']<e['limit']:intraday_sell.add(ticker)
            if kind!='SELL' and bar['open']>e['limit']:intraday_add.add(ticker)
            fills+=1
        for ticker,t in held.items():
            bar=hist[ticker][date][1];risk(t,bar['low'],False)
            high=(0 if t['entryDate']==date else bar['close']) if ticker in intraday_add else bar['close'] if ticker in intraday_sell else bar['high']
            if high>0:risk(t,high,True)
        invested=sum(t['shares']*hist[ticker][date][1]['close'] for ticker,t in held.items());value=cash+invested;reserved=sum(t['pending'] for t in held.values())
        for k,v in [('cash',cash),('invested',invested),('reserved',reserved),('value',value),('cashRatio',cash/value)]:same(c[k],v);checked+=1
        assert c['positions']==len(held) and reserved<=cash+1e-6
        peak=max(peak,value);mdd=min(mdd,value/peak-1);returns.append(value/previous_value-1);previous_value=value
    pnl=0
    for stored in r['trades']:
        t=alltrades[stored['id']];bar=hist[t['ticker']][r['end']][1];profit=t['proceeds']+t['shares']*bar['close']-t['cost'];pnl+=profit
        same(profit,stored['pnl']);same(profit/t['cost'],stored['net']);same(t['mae'],stored['mae']);same(t['mfe'],stored['mfe']);same(t['pending'],stored['pending']);assert stored['closed']==t['closed']
    same(pnl,value-r['initial']);m=f['summaries'][name];same(m['finalValue'],value);same(m['mdd'],mdd);same(m['cumulative'],value/r['initial']-1);same(m['volatility'],statistics.stdev(returns)*math.sqrt(252));same(m['fees'],sum(e['fee'] for e in r['events']))
    print(name,'PASS',len(r['events']),'fills',len(r['trades']),'episodes')
report={'status':'PASS','models':len(f['runs']),'independentFills':fills,'dailyAccountChecks':checked,'allEpisodeMAE_MFE':'independently replayed','reservationsAndOneShotStages':'PASS','entryBudgetsAndLimits':'PASS','priorStrategyReproduced':f['controlReplay'],'futurePrefixChecks':f['prefixChecks'],'protectedFilesUnchanged':len(f['protectedHashes'])}
(out/'independent-validation.json').write_text(json.dumps(report,indent=2)+'\n');print(json.dumps(report))
