export function annotate(report,full){
 const m=full.summaries,b=m.base,s=m.split,v=m.inverseVol,pct=x=>(x*100).toFixed(2)+'%',won=x=>Math.round(x).toLocaleString('en-US')+'원'
 const loo=full.leaveOneOut,up=loo.split.filter((x,i)=>x.cumulative>loo.base[i].cumulative).length,risk=loo.split.filter((x,i)=>x.mdd>loo.base[i].mdd).length,exceptions=loo.split.filter((x,i)=>x.cumulative<=loo.base[i].cumulative).map(x=>x.excluded)
 const text=`이번 동일연구표본에서 50/50 분할은 일괄 대비 최종자산 ${won(b.finalValue)}→${won(s.finalValue)}, 계좌MDD ${pct(b.mdd)}→${pct(s.mdd)}였습니다. ${s.entries}개 포지션 중 ${s.adds}건 추가매수, ${s.expiredAdds}건 추가기한만료, ${s.targetBeforeAdd}건 추가 전 목표도달입니다. 종목 하나씩 제외한 재실행에서 수익개선 ${up}/16, MDD개선 ${risk}/16; ${exceptions.join('/')} 제외 시 수익우위는 유지되지 않습니다. 분할은 모의운용 검토 후보이며 자동 적용하지 않습니다. 종목15%는 최종자산 ${won(m.weight15.finalValue)}으로 높지만 표본 ${m.weight15.entries}건·보유집중이 커 최적비중으로 확정하지 않습니다. 종목5%는 MDD ${pct(m.weight5.mdd)}로 가장 얕지만 최종자산 ${won(m.weight5.finalValue)}입니다. 변동성배분은 MDD ${pct(v.mdd)}로 완화되나 최종자산 ${won(v.finalValue)}으로 감소했습니다. 현금0% 한도도 실제 평균현금 ${pct(m.cash0.averageCashRatio)}로, 항상 전액투자한 결과가 아닙니다. 운영 변경/실제주문0건.`
 report.conclusion=`기준 일괄매수의 최종자산 ${won(b.finalValue)}, 최대낙폭 ${pct(b.mdd)} 대비 50/50 분할은 ${won(s.finalValue)}, ${pct(s.mdd)}였습니다. 이번 표본에서는 분할의 수익·계좌위험이 함께 개선돼 모의운용 검토 후보로 봅니다. 운영 변경과 실제 주문은 없습니다.`
 report.config.presentationInterpretation=`분할은 ${s.entries}개 포지션 중 ${s.adds}건 추가체결됐습니다. 종목 하나씩 제외했을 때 수익개선 ${up}/16, 낙폭개선 ${risk}/16이며 ${exceptions.join('/')} 제외 시 수익우위가 사라졌습니다. 종목5%는 낙폭이 가장 작고, 15%는 최종자산이 가장 높았지만 최적비중으로 확정할 근거는 부족합니다. 현금0% 조건도 실제 평균현금은 ${pct(m.cash0.averageCashRatio)}였습니다.`
 report.config.methodNote='실제 TOSS 일봉·동일16종목·2020~2025, 초기1,000만원 환산계좌입니다. 현금/비중/분할을 각각 비교했습니다. 환율손익·세금·실제 체결단위는 제외했으며, 이미 연구한 과거표본의 결과입니다.'
 report.config.extendedInterpretation=text
 const method=report.sections.find(x=>x.title==='검증 조건과 자금 규칙');method.summary='전일 확정 신호·다음 거래일 지정가, 공용현금 예약, 최초 Fixed 유지. 자세한 가정과 한계는 펼쳐서 확인합니다.'
 method.reportData.rows=[...method.reportData.rows.filter(x=>x.항목&&!x.항목.startsWith('상세 규칙')),...full.limitations.map((내용,i)=>({항목:`상세 규칙 ${i+1}`,내용}))]
 const sec=report.sections.find(x=>x.title==='최종 해석');sec.summary='분할의 수익·낙폭 개선과 종목 의존성을 함께 확인했습니다. 운영에 자동 반영하지 않습니다.'
 sec.reportData.rows=[
  {항목:'현금비중',해석:`유보60/40/20/0% 최종자산 ${['cash60','base','cash20','cash0'].map(k=>won(m[k].finalValue)).join(' / ')}. 높은 현금비중이 모든 시점에서 낙폭을 줄이지는 않았고 선택 거래가 달라짐.`},
  {항목:'종목별배분',해석:`5%는 낮은 낙폭·낮은 수익, 15%는 높은 수익·집중위험. 변동성조절은 수익감소와 계좌위험완화의 교환관계.`},
  {항목:'분할매수',해석:`기준 대비 ${won(s.finalValue-b.finalValue)} 증가, 최대낙폭 ${(100*(s.mdd-b.mdd)).toFixed(2)}%p 완화. 추가20일·하단·전일점수70·총예산고정 조건에 한정.`},
  {항목:'종목의존',해석:`LOSO 수익개선 ${up}/16, 낙폭개선 ${risk}/16. ${exceptions.join('/')} 제외 시 수익우위 없음.`},
  {항목:'해석 한계',해석:'동일한 과거 연구표본의 탐색적 비교. 현금예약과 주문우선순위가 진입 종목/시점을 바꿔 단순 평균단가 효과로 분리되지 않음. 환율·체결단위·실제미체결·세금 미반영.'},
  {항목:'운영 반영',해석:'기존 알고리즘·실제 자동매매 변경 없음. 손실허용도 미지정으로 최적현금/종목비중 확정하지 않음.'}
 ]
 const splitSection=report.sections.find(x=>x.title==='일괄 vs 50/50 분할')
 splitSection.reportData.rows=['base','split'].map(id=>{const x=m[id];return{조건:full.definitions.find(p=>p.id===id).label,최종자산:won(x.finalValue),누적:pct(x.cumulative),계좌MDD:pct(x.mdd),'진입/완결':`${x.entries}/${x.closed}`,추가매수:String(x.adds),추가기한만료:String(x.expiredAdds),추가전목표도달:String(x.targetBeforeAdd),평균현금:pct(x.averageCashRatio)}})
 const cost=report.sections.find(x=>x.title==='비용 민감도')
 cost.reportData.rows=Object.entries(full.feeStress).flatMap(([fee,models])=>full.definitions.map(p=>{const x=models[p.id];return{조건:p.label,편도비용:pct(Number(fee)),최종자산:won(x.finalValue),누적:pct(x.cumulative),계좌MDD:pct(x.mdd),'진입/완결':`${x.entries}/${x.closed}`,총비용:won(x.fees)}}))
 if(!report.sections.some(x=>x.title==='거래 단위 위험과 보유'))report.sections.splice(4,0,{title:'거래 단위 위험과 보유',summary:'수익률은 완결거래, MAE/MFE는 미종료 포함. 분할의 위험은 누적투입원금 대비 일별 평가손익 기준입니다.',parentId:null,sectionType:'report',reportData:{rows:full.definitions.map(p=>{const x=m[p.id];return{조건:p.label,완결중앙수익:pct(x.medianReturn),평균MAE:pct(x.meanMae),중앙MAE:pct(x.medianMae),평균MFE:pct(x.meanMfe),중앙보유:`${x.medianDays}일`,미종료:String(x.open),목표도달:pct(x.targetRate)}})}})
 report.sections.forEach((section,i)=>{section.id=`${report.id}-${i}`;section.sortOrder=i})
 return report
}
