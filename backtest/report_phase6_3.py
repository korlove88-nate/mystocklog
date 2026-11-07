"""Append-only report assembly from independently verified numerical outputs."""
import json,sys,datetime,statistics
from pathlib import Path
p=Path(sys.argv[1]);f=json.loads((p/'phase6_3-full.json').read_text());validation=json.loads((p/'independent-validation.json').read_text());assert validation['status']=='PASS'
defs={d['id']:d for d in f['definitions']};m=f['summaries'];core=['current','bridge','buyOnly','sellOnly','both']
def pct(x):return '—' if x is None else f'{x*100:.2f}%'
def won(x):return f'{round(x):,}원'
def count(x):return f'{x}건'
def days(x):return '—' if x is None else f'{x:g}거래일'
sections=[]
def section(title,summary,rows):
    assert all(len(r)<=9 for r in rows)
    sections.append({'id':f['id']+'-'+str(len(sections)),'parentId':None,'sectionType':'report','title':title,'summary':summary,'reportData':{'rows':rows},'sortOrder':len(sections)})
lo_return=sum(x['both']['finalValue']>x['current']['finalValue'] for x in f['leaveOneOut']);lo_risk=sum(x['both']['mdd']>=x['current']['mdd'] for x in f['leaveOneOut'])
late=[x for x in f['drawdownCases'] if x['postLastAddLowReturn'] is not None];late30=sum(x['postLastAddLowReturn']<=-.3 for x in late)
sales=[x for x in f['afterSale'] if x['observedDays']==60];rise20=sum(x['maxRise60']>=.2 for x in sales)
conclusion=f"사진 규칙 전체는 최종 {won(m['both']['finalValue'])}, 누적 {pct(m['both']['cumulative'])}, 계좌 MDD {pct(m['both']['mdd'])}입니다. 기존 전략은 {won(m['current']['finalValue'])}, MDD {pct(m['current']['mdd'])}입니다. 수익은 증가했지만 낙폭과 보유기간이 증가했습니다. 사진식 하락 추가매수의 채택 근거는 약하며 분할매도는 수익·위험의 교환관계입니다. 운영 자동 반영 없이 보류합니다."
interpretation='\n\n'.join([
 f"초기 1,000만원에서 사진 규칙 전체의 최종자산은 {won(m['both']['finalValue'])}로 기존보다 {won(m['both']['finalValue']-m['current']['finalValue'])} 많았습니다. 다만 계좌 최대낙폭은 {pct(m['current']['mdd'])}에서 {pct(m['both']['mdd'])}로 커졌고, 완결 거래의 중앙 보유기간은 {days(m['current']['medianDays'])}에서 {days(m['both']['medianDays'])}로 늘었습니다.",
 f"최초 매수 비중 효과를 구분하기 위해 통제군을 65/35로 맞췄습니다. 통제군 {won(m['bridge']['finalValue'])} 대비 사진식 추가매수만 적용하면 {won(m['buyOnly']['finalValue'])}, 사진식 분할매도만 적용하면 {won(m['sellOnly']['finalValue'])}입니다. 여기서 추가매수 변경은 가격 기준뿐 아니라 점수 재확인·20일 만료를 없앤 패키지 변경입니다.",
 f"2022년 계좌수익은 기존 {pct(f['periods']['current'][1]['cumulative'])}, 사진 전체 {pct(f['periods']['both'][1]['cumulative'])}입니다. 마지막 -25% 추가매수를 실행한 {len(late)}개 거래 중 {late30}개는 그 추가체결가에서 이후 30% 이상 더 하락했습니다. 평균단가를 낮춘다는 것이 이후 손실을 막아준다는 뜻은 아닙니다.",
 f"사진 전체의 진입/완결은 {m['both']['entries']}/{m['both']['closed']}이며 {m['both']['open']}개는 미종료입니다. 미종료 거래의 평가손익도 최종자산에 포함했습니다. 부분매도 후 남은 수량의 보유기간은 길 수 있으므로 Fixed 완결률과 +100% 전량종료율을 동일한 신호 품질로 비교하면 안 됩니다.",
 f"한 종목씩 제외한 16회에서 사진 전체가 기존보다 수익이 높은 경우 {lo_return}회, MDD가 같거나 작은 경우 {lo_risk}회입니다. MU 제외 시 수익 우위가 사라졌습니다. 종목 제외는 현재 선택된 종목 집합의 민감도 확인이지 새로운 외부검증은 아닙니다.",
 f"평균단가 기준으로 해석하면 최종 {won(m['average']['finalValue'])}, 최초 매수수량 비율이면 {won(m['initialQty']['finalValue'])}, 매도 시작수량 비율이면 {won(m['sellStartQty']['finalValue'])}로 결과가 달라집니다. 이 중 최고값을 사후 선택하지 않습니다.",
 f"60거래일을 온전히 관찰한 부분/전량 매도 {len(sales)}건 중 {rise20}건은 이후 고가가 매도가보다 20% 이상 높았습니다. 동일 거래에서 여러 번 센 매도 건수이며 독립 기회 수가 아닙니다. 매도대금 재활용과 이후 하락도 있으므로 이를 그대로 놓친 순이익으로 계산하지 않습니다.",
 "판정: 사진 전체 규칙을 현행보다 우월하다고 채택하기는 어렵습니다. 하락 추가매수는 위험 축소 효과가 없었고, 분할매도·장기 잔여보유는 더 큰 낙폭과 긴 자금 묶임을 동반했습니다. 기존 운영값을 유지하며 이번 결과는 진단 기록으로만 보존합니다.",
])
rules=[
 '초기 1,000만원, 2020-01-01~2025-12-31(실제 1,508거래일). 기존 TOSS 데이터와 확정 운영 신호를 재사용하고 각 전략을 독립 재실행. 기회점수70, 완료연도5Y MDD Mean Dual, MA 방향성, ATR1.25/1.5~8%, min~max와 TRIM은 변경하지 않음.',
 '첫 진입은 전일 확정 점수70 이상+매수 midpoint 지정가를 다음 거래일에 사용. 최초 진입일 매도/추가매수 없음. 전량 종료한 당일 재진입 없음. 다음날 새 신호가 유효하면 새 거래로 시작하고 단계 상태를 초기화.',
 '종목 총예산은 최초 주문 전 계좌평가자산의15%. 첫 계좌라면 150만원 중 97.5만원 최초매수, -15%에서15만원, -25%에서37.5만원. 모든 금액은 수수료 포함. 최초 매수 이후 예산을 다시 늘리지 않으며 종목별15%는 매일 리밸런싱 비율이 아님.',
 '가격 변동률은 실제 최초 체결가 기준. 사진 추가매수는 단계별1회만, 최초 진입 다음날 이후에 실행. 추가 점수70 조건이나20일 만료는 적용하지 않고 예약 현금을 유지. 기존 zone 방식은 매수구간 하단·직전점수70·20일 만료를 유지.',
 '사진 분할매도는 +25/+35/+45/+60%에서 각각 당시 남은 수량의10/20/30/40%, +100%에서 잔량 전부. 마지막 단계 전에는 시간청산/손절 없음. +60%까지 체결하면 추가매수 이후 매도 시작수량의30.24%가 남음. 매도가 시작되면 기본형은 미실행 추가매수를 취소하고 예약금을 해제.',
 '사진 분할매도는 Fixed 종료를 대체하는 진단 규칙. Fixed 가격을 먼저 만나도 강제 종료하지 않음. 통제군/추가매수만 비교군은 최초 Fixed midpoint 종료를 그대로 유지. 단순한 매도 수량 분할뿐 아니라 목표가격·보유기간 변경이 포함됨.',
 '10개 진단: 현재50/50, 통제65/35, 사진추가매수만, 사진분할매도만, 사진둘다, 평균단가기준, 최초수량기준, 매도시작수량기준, 부분매도후추가허용, 동일봉추가우선. 세부 임계값 최적화나 최고값 자동선택 없음.',
 '평균단가는 매입원금(매수수수료 제외)/누적매수수량이며 전일까지 완료된 체결로만 다음날 가격을 결정. 부분매도로 원가 기준이 변하지 않음. 최초수량기준은 추가매수수량을 비율 기준에 넣지 않으므로 +60% 이후 추가수량은 남음. 매도시작수량기준은 +60%에서 잔량 전부 소진.',
 '기존 최대10포지션·신규주문 종목20%/업종30%·투자+예약100% 한도 유지. 실제 가격 상승으로 한도를 초과해도 강제 리밸런싱 없음. 주문 예산은 장전 순위로 확보하며 당일 매도대금을 당일 다른 신규주문에 재사용하지 않음. 현금 부족 시 차입/추가납입하지 않음.',
 '갭으로 여러 단계를 넘으면 이미 활성화된 각 단계 주문을 같은 시가에 체결. 한 단계는 재실행하지 않음. 전일 기준 주문만 사용하며 일봉의 고가/저가 순서는 알 수 없어 매수·매도 양쪽 접촉일은 기존과 같이 매도 우선, 추가 우선은 별도 순서 가정 민감도. 실제 표본에서는 양쪽 동시접촉0건.',
 '계좌 MDD는 종가 기준 총자산 고점 대비 낙폭. 거래 MAE/MFE는 부분매도 순수입+잔여수량 평가금 대비 누적 납입원가 기준. 일중 매도일 저가 순서는 불명확하므로 보수적 저가 가정. 부분매도 전략의 거래 위험은 단순 주가 낙폭과 같지 않음.',
 '편도0.05% 모든 체결에 적용, 추가로0.10/0.25% 비용 민감도. 고정환율·소수 가상단위. 배당·세금·현금이자·거래량제한·별도슬리피지 제외. 기간말 잔여주식 평가손익 포함이며 강제청산은 주표에 넣지 않음.',
 '현재 관심종목16개를 과거로 소급한 생존·선정편향, 반복검증편향, 2020~2025 단일기간 한계. 미종료 거래를 제외한 중앙수익/중앙보유일은 종료 표본 편향이 있으므로 전체 평가금·계좌MDD·미종료를 함께 해석.',
 '공통 시작일/종목으로 계좌를 재실행하지만 포지션 보유와 현금 흐름 차이로 이후 진입일과 거래 수가 달라짐. 같은 최초 진입일/가격의 짝지은 거래도 별도 제공하되 예산·후속 경로가 달라 완전한 단일 거래 인과효과는 아님.',
 '운영 알고리즘 변경0건, 실제 주문0건. 기존 결과 파일과 DB 기록 덮어쓰기 없음. 비교용 SPY/16종목 장기보유 수치는 같은 조건의6.2차 결과 참고이며 이번 주검증군에 섞지 않음.',
]
section('핵심 5개 비교군','동일 1,000만원. 사진 전체는 최초 매수가·남은 수량 기준이며 배당 미반영입니다.',[{'방식':defs[k]['label'],'최종자산':won(m[k]['finalValue']),'누적수익':pct(m[k]['cumulative']),'연복리':pct(m[k]['cagr']),'계좌MDD':pct(m[k]['mdd']),'진입/완결':f"{m[k]['entries']}/{m[k]['closed']}",'미종료':count(m[k]['open']),'평균현금':pct(m[k]['averageCashRatio'])} for k in core])
section('거래 위험과 자금 묶임','MAE/MFE는 부분매도 현금을 포함한 거래 납입원가 기준. 완결 중앙과 미종료 중앙을 구분합니다.',[{'방식':defs[k]['label'],'평균MAE':pct(m[k]['meanMae']),'중앙MAE':pct(m[k]['medianMae']),'평균MFE':pct(m[k]['meanMfe']),'완결중앙수익':pct(m[k]['medianReturn']),'완결중앙보유':days(m[k]['medianDays']),'미종료중앙보유':days(m[k]['openMedianDays']),'총비용':won(m[k]['fees']),'기간말청산가정':won(m[k]['liquidationValue'])} for k in core])
section('기준가격·매도수량 해석','사전에 정한 해석별 재실행입니다. 최고값을 운영값으로 자동 선택하지 않습니다.',[{'방식':defs[k]['label'],'최종자산':won(m[k]['finalValue']),'누적수익':pct(m[k]['cumulative']),'계좌MDD':pct(m[k]['mdd']),'진입/완결':f"{m[k]['entries']}/{m[k]['closed']}",'중앙보유':days(m[k]['medianDays'])} for k in ['both','average','initialQty','sellStartQty','afterSell','buyFirst']])
section('단계별 실행','사진 전체 22개 진입 거래의 실행 단계입니다. 같은 거래가 여러 단계에 포함됩니다.',[{'구분':'추가매수','단계':['-15%: 예산10%','-25%: 예산25%'][x['step']],'실행':count(x['count'])} for x in f['stageStats']['both']['buy']]+[{'구분':'분할매도','단계':['+25%: 잔량10%','+35%: 잔량20%','+45%: 잔량30%','+60%: 잔량40%','+100%: 전량'][x['step']],'실행':count(x['count'])} for x in f['stageStats']['both']['sell']])
section('마지막 추가매수 후 하락','-25% 추가매수 다음 거래일부터 종료/기간말까지의 저가. 추가매수한 날 저가는 제외했습니다.',[{'종목':x['ticker'],'첫진입':x['entry'],'마지막추가':x['lastAdd'],'추가후저가':pct(x['postLastAddLowReturn']),'거래MAE':pct(x['mae']),'거래손익':won(x['pnl']),'거래수익':pct(x['net']),'완결':'완결' if x['closed'] else '미종료','보유':days(x['days'])} for x in f['drawdownCases']])
section('매도 이후 상승 참고','매도 후 상승이 곧 잃은 순이익은 아닙니다. 반복 부분매도 포함 건수이며 매도대금의 재투자 효과는 분리하지 않았습니다.',[{'항목':'60일 관찰 가능한 매도','값':count(len(sales))},{'항목':'이후60일 고가 +20% 이상','값':count(rise20)},{'항목':'비율','값':pct(rise20/len(sales))},{'항목':'양쪽 주문 동시접촉일','값':count(len(f['runs']['both']['ambiguous']))}])
section('종목별 결과','기존과 사진 전체 비교. 손익 합계는 각 계좌 전체 손익과 일치합니다.',[{'방식':defs[k]['label'],'종목':x['ticker'],'진입/완결':f"{x['entries']}/{x['closed']}",'손익':won(x['pnl']),'평균MAE':pct(x['meanMae']),'완결중앙수익':pct(x['medianReturn']),'완결중앙보유':days(x['medianDays'])} for k in ['current','both'] for x in f['byTicker'][k]])
section('기간별 비교','이월 포지션을 포함한 계좌 구간수익과 구간MDD입니다.',[{'방식':defs[k]['label'],'기간':x['label'],'기간수익':pct(x['cumulative']),'기간MDD':pct(x['mdd']),'평균현금':pct(x['averageCashRatio'])} for k in core for x in f['periods'][k]])
section('한 종목씩 제외','16회 모두 공용 현금계좌를 새로 실행했습니다. 현재 집합 내부 민감도이며 외부검증은 아닙니다.',[{'제외':x['excluded'],'기존최종자산':won(x['current']['finalValue']),'사진최종자산':won(x['both']['finalValue']),'기존MDD':pct(x['current']['mdd']),'사진MDD':pct(x['both']['mdd']),'기존평균MAE':pct(x['current']['meanMae']),'사진평균MAE':pct(x['both']['meanMae'])} for x in f['leaveOneOut']])
section('비용 민감도','편도 비용만 바꾸어 각 계좌를 처음부터 다시 실행합니다.',[{'편도비용':pct(x['fee']),'방식':defs[k]['label'],'최종자산':won(x[k]['finalValue']),'계좌MDD':pct(x[k]['mdd'])} for x in f['feeStress'] for k in core])
section('장기보유 참고','6.2차의 동일기간·비용·배당제외 비교 결과를 그대로 참조합니다.',[{'방식':label,'최종자산':won(f['referenceBenchmarks'][k]['finalValue']),'계좌MDD':pct(f['referenceBenchmarks'][k]['mdd'])} for k,label in [('spy','SPY 장기보유'),('hold16','동일16종목 균등 장기보유')]])
section('실행 규칙과 한계','모호한 부분을 아래처럼 고정했습니다. 실제 운영 설정으로 반영한 것이 아닙니다.',[{'항목':f'조건{i+1}','내용':v} for i,v in enumerate(rules)]+[{'항목':'종목','내용':', '.join(f['tickers'])},{'항목':'독립 검증','내용':f"{validation['independentFills']}체결 / {validation['dailyAccountChecks']}개 일별 대조 / 미래차단{f['prefixChecks']} / 기존자료{len(f['protectedHashes'])}개 보존"}])
section('최종 판단','사진 규칙 전체 운영 적용은 보류. 수익과 위험의 교환관계를 기록합니다.',[{'항목':'하락 추가매수','판정':'운영 채택 근거 부족','이유':'65/35 통제군 대비 수익 감소·계좌MDD 악화. -25% 추가 이후에도 큰 추가하락 존재.'},{'항목':'분할매도','판정':'위험을 동반한 수익 개선','이유':'Fixed를 대체해 더 오래 보유한 결과. 모든 기간·위험지표가 좋아진 것은 아님.'},{'항목':'사진 전체','판정':'자동 운영 반영 보류','이유':conclusion},{'항목':'기존 운영','판정':'유지','이유':'이번 작업은 진단만 수행. 기존 결과/알고리즘/실제 거래 변경 없음.'}])
now=datetime.datetime.now(datetime.timezone.utc);title='6.3차 · 하락 추가매수·상승 분할매도 종합 검증'
report={'id':f['id'],'runDate':now.astimezone(datetime.timezone(datetime.timedelta(hours=9))).date().isoformat(),'phase':title,'title':title,'algorithmVersion':'unchanged-production-diagnostic-price-ladder','periodStart':'2020-01-01','periodEnd':'2025-12-31','universe':'동일16종목 / 초기1,000만원','config':{'methodNote':'2020~2025·초기1,000만원·편도0.05%·고정환율·배당제외. 사진 기본형: 예산65/10/25·최초 매수가·남은 수량·단계별1회.','presentationInterpretation':interpretation,'source':f['source'],'sourceHash':f['sourceHash'],'definitions':f['definitions'],'rules':rules,'operatingChanges':0,'liveOrders':0},'summary':{'models':m,'periods':f['periods'],'byTicker':f['byTicker'],'leaveOneOut':f['leaveOneOut'],'feeStress':f['feeStress']},'conclusion':conclusion,'createdAt':now.isoformat(),'sections':sections}
with (p/'phase6_3-summary.json').open('x') as fp:json.dump(report,fp,ensure_ascii=False,indent=2)
print(json.dumps({'id':f['id'],'sections':len(sections),'conclusion':conclusion},ensure_ascii=False))
