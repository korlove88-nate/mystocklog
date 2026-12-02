"""Build a compact, append-only app report from the independently checked run."""
import json
from datetime import datetime, timezone
from pathlib import Path

folder = sorted(Path('backtest/results').glob('phase6_4-*/phase6_4-full.json'))[-1].parent
full = json.loads((folder / 'phase6_4-full.json').read_text())
audit = json.loads((folder / 'independent-validation.json').read_text())
assert audit['status'] == 'PASS'
ranked = full['ranked']
assert [row['id'] for row in ranked[:3]] == ['hybrid25', 'hybrid50', 'photoLadder']

won = lambda n: f'{n:,.0f}원'
pct = lambda n: f'{n * 100:+.2f}%'
plain_pct = lambda n: f'{n * 100:.2f}%'
name = {
    'hybrid25': 'Fixed 25% 매도 + 잔량 종가고점 -15% 종료',
    'hybrid50': 'Fixed 50% 매도 + 잔량 종가고점 -15% 종료',
    'photoLadder': '사진식 단계매도',
    'hybrid75': 'Fixed 75% 매도 + 잔량 종가고점 -15% 종료',
    'current': '현행 Fixed 전량매도',
}
top = ranked[:3]
table = [{
    '순위': str(i), '방식': name[r['id']], '최종자산': won(r['finalValue']),
    '누적수익': pct(r['cumulative']), '연복리': pct(r['cagr']),
    '최대낙폭': pct(r['mdd']), '진입/완결': f"{r['entries']}/{r['closed']}",
} for i, r in enumerate(top, 1)]
current = next(r for r in ranked if r['id'] == 'current')
table.append({'순위': '참고', '방식': name['current'], '최종자산': won(current['finalValue']),
              '누적수익': pct(current['cumulative']), '연복리': pct(current['cagr']),
              '최대낙폭': pct(current['mdd']), '진입/완결': f"{current['entries']}/{current['closed']}"})
annual = []
for year in range(2020, 2026):
    annual.append({'연도': str(year), **{
        name[k]: pct(next(row for row in full['annual'][k] if row['year'] == year)['cumulative'])
        for k in ('hybrid25', 'hybrid50', 'photoLadder', 'current')
    }})
sections = [
    ('수익률 상위 3개', '2020~2025년, 초기 1,000만원. 최종 평가액 기준 순위이며 미청산 포지션은 말일 종가로 평가합니다.', table),
    ('연도별 계좌 수익률', '각 연도 말 계좌 평가액 대비 수익률. 이전 연도 보유 포지션을 이어가며 현금도 포함합니다.', annual),
    ('위험과 견고성', '연복리는 기간 전체 수익률의 연환산 값입니다. 과거 구간에서 선택한 1위가 미래에도 1위라는 뜻은 아닙니다.', [
        {'항목': '1위 2022년', '결과': pct(full['annual']['hybrid25'][2]['cumulative'])},
        {'항목': '현행 2022년', '결과': pct(full['annual']['current'][2]['cumulative'])},
        {'항목': '1위 최대낙폭', '결과': pct(top[0]['mdd'])},
        {'항목': '현행 최대낙폭', '결과': pct(current['mdd'])},
        {'항목': '종목 하나 제외 시 1위 유지', '결과': f"{sum(max(['current','photoLadder','hybrid25','hybrid50','hybrid75'], key=lambda k: item[k]['finalValue']) == 'hybrid25' for item in full['loo'])}/16"},
        {'항목': '왕복 체결 수수료', '결과': '매수·매도 각각 0.05%'},
        {'항목': '독립 검산', '결과': '5개 모델·720 체결·30,195개 일별/연별 검산 PASS'},
    ]),
]
created = datetime.now(timezone.utc).isoformat()
report = {
    'id': full['id'], 'runDate': datetime.now().astimezone().date().isoformat(),
    'phase': '6.4차 · Fixed 일부매도·잔여분 추적종료 비교',
    'title': '6.4차 · Fixed 일부매도·잔여분 추적종료 비교',
    'algorithmVersion': 'unchanged-production-diagnostic-partial-fixed',
    'periodStart': '2020-01-01', 'periodEnd': '2025-12-31',
    'universe': '동일 16종목 / 초기 1,000만원',
    'config': {
        'source': full['source'], 'sourceHash': full['sourceHash'],
        'method': '매수·점수·가격대·종목별 한도는 고정. Fixed 목표 전량/25%/50%/75% 매도와 사진식 단계매도만 비교.',
        'trail': 'Fixed 일부매도 다음 거래일부터 전일까지 확인된 종가 최고점 대비 15% 하락 시 잔량 종료.',
        'fees': '매수/매도 체결금액 각각 0.05%, 배당·세금·환율 변동 미반영',
        'operatingChanges': 0, 'liveOrders': 0,
    },
    'summary': {'top3': top, 'annual': annual, 'current': current,
                'validation': audit, 'feeStress': full['feeStress'], 'loo': full['loo']},
    'conclusion': '사전 지정한 5개 매도 규칙 중 Fixed 25% 매도 후 잔량 종가고점 -15% 종료가 최종자산 40,473,437원·연복리 26.23%로 1위입니다. 다만 2022년 -10.95%, 계좌 최대낙폭 -21.40%로 현행보다 위험이 컸고 종목 하나 제외 시 16개 중 7개만 1위를 유지해 운영 채택은 보류합니다. 기존 16종목 단순 장기보유 참고군의 최종자산 65,058,219원보다 낮습니다.',
    'createdAt': created,
    'sections': [{'id': f"{full['id']}-{i}", 'parentId': None,
                  'sectionType': 'report', 'title': title, 'summary': summary,
                  'reportData': {'rows': rows}, 'sortOrder': i}
                 for i, (title, summary, rows) in enumerate(sections)],
}
out = folder / 'phase6_4-summary.json'
out.write_text(json.dumps(report, ensure_ascii=False, indent=2))
print(out)
