"""Render the average-price anchor A/B as a compact append-only app record."""
import json
from datetime import datetime, timezone
from pathlib import Path

folder = sorted(Path('backtest/results').glob('phase6_5-*/phase6_5-full.json'))[-1].parent
full = json.loads((folder / 'phase6_5-full.json').read_text())
audit = json.loads((folder / 'independent-validation.json').read_text())
assert audit['status'] == 'PASS'
first, average = full['summaries']['both'], full['summaries']['average']
assert first['finalValue'] > average['finalValue']
won = lambda value: f'{value:,.0f}원'
pct = lambda value: f'{value*100:+.2f}%'
rows = []
for key, label in [('both', '사진식 단계매수·매도 / 최초 매수가 기준'),
                   ('average', '사진식 단계매수·매도 / 갱신 평균매수가 기준')]:
    data = full['summaries'][key]
    rows.append({'기준': label, '최종자산': won(data['finalValue']),
                 '누적수익': pct(data['cumulative']), '연복리': pct(data['cagr']),
                 '계좌MDD': pct(data['mdd']), '진입/완결': f"{data['entries']}/{data['closed']}",
                 '평균MAE': pct(data['meanMae']), '중앙보유기간': f"{data['medianDays']:.0f}거래일"})
years = [{'연도': str(year),
          '최초 매수가': pct(next(row for row in full['annual']['both'] if row['year'] == year)['cumulative']),
          '갱신 평균매수가': pct(next(row for row in full['annual']['average'] if row['year'] == year)['cumulative'])}
         for year in range(2020, 2026)]
loo_wins = sum(row['average']['finalValue'] > row['both']['finalValue'] for row in full['loo'])
observations = [
    {'항목': '평균매수가 방식 최종자산 차이', '결과': won(average['finalValue']-first['finalValue'])},
    {'항목': '종목 하나 제외 시 평균매수가 우위', '결과': f'{loo_wins}/16'},
    {'항목': '수수료 0.10% 시 우위', '결과': '최초 매수가 기준'},
    {'항목': '수수료 0.25% 시 우위', '결과': '최초 매수가 기준'},
    {'항목': '독립 검산', '결과': f"{audit['fills']}체결·{audit['dailyAndAnnualChecks']:,}개 일별/연별 확인 PASS"},
]
sections = [
    ('최초 매수가 vs 갱신 평균매수가', '매수·매도 비율의 기준가격만 변경했습니다. 같은 과거 데이터에서 각각 처음부터 재시뮬레이션했습니다.', rows),
    ('연도별 계좌 수익률', '연도 말 현금과 보유 주식을 합한 평가액 기준이며, 전년 보유 포지션을 이어갑니다.', years),
    ('견고성 확인', '사진식 하락 -15/-25%, 상승 +25/+35/+45/+60/+100% 규칙에 한정된 검증입니다.', observations),
]
created = datetime.now(timezone.utc).isoformat()
record = {
    'id': full['id'], 'runDate': datetime.now().astimezone().date().isoformat(),
    'phase': '6.5차 · 평균매수가 기준 분할매수·매도 검증',
    'title': '6.5차 · 평균매수가 기준 분할매수·매도 검증',
    'algorithmVersion': 'unchanged-production-diagnostic-average-anchor',
    'periodStart': '2020-01-01', 'periodEnd': '2025-12-31',
    'universe': '동일 16종목 / 초기 1,000만원',
    'config': {
        'source': full['source'], 'sourceHash': full['sourceHash'],
        'method': '동일 사진식 65/10/25 단계매수와 잔량 기준 10/20/30/40/전량 단계매도. 첫 매수가 vs 실제 체결로 매일 갱신된 평균매수가만 비교.',
        'methodNote': '사진식 백분율 목표의 기준만 변경합니다. 최초 Fixed 목표는 기록하지만 이 사진식 단계매도에서 사용하지 않습니다. 50/50+Fixed 50%+잔량 추적종료의 검증 결과와 구분해야 합니다.',
        'sameBar': '당일 모든 한도는 전일 확정된 보유 상태로 계획, 매도 우선. 당일 추가매수 후 평균단가 변경은 다음 거래일부터 적용.',
        'fees': '매수·매도 각각 0.05%, 배당·세금·환율 변동 미반영',
        'operatingChanges': 0, 'liveOrders': 0,
    },
    'summary': {'models': full['summaries'], 'annual': years, 'looAverageWins': loo_wins,
                'feeStress': full['feeStress'], 'validation': audit},
    'conclusion': f"사진식 비율 매수·매도를 갱신 평균매수가 기준으로 바꾸자 최종자산은 {won(first['finalValue'])}에서 {won(average['finalValue'])}으로 {won(first['finalValue']-average['finalValue'])} 감소했습니다. 계좌 MDD는 {pct(first['mdd'])}와 {pct(average['mdd'])}로 거의 같고 16종목 Leave-One-Stock-Out에서 평균매수가 우위는 {loo_wins}건입니다. 평균단가 표시·실제 손익 계산에는 평균매수가를 사용하되 사진식 비율 주문 기준으로 자동 변경하는 것은 권장하지 않습니다. Fixed 목표·잔량 추적종료 전략의 우열은 이 결과에서 판단할 수 없습니다.",
    'createdAt': created,
    'sections': [{'id': f"{full['id']}-{index}", 'parentId': None, 'sectionType': 'report',
                  'title': title, 'summary': summary, 'reportData': {'rows': content}, 'sortOrder': index}
                 for index, (title, summary, content) in enumerate(sections)],
}
path = folder / 'phase6_5-summary.json'
path.write_text(json.dumps(record, ensure_ascii=False, indent=2))
print(path)
