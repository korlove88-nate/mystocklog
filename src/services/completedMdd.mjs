/** Completed-year MDD v1: same close-based formula and >=200-session gate as phase5_0.
 * Values are positive drawdown magnitudes. Never include the evaluation year.
 * Compact annual summaries let the daily collector retain older years without fetching them again.
 */
/** @typedef {{year:number,count:number,firstDate:string,lastDate:string,mdd:number,source:string}} AnnualMdd */
/** @param {{date:string,close:number}[]} prices @param {number} evaluationYear @returns {AnnualMdd[]} */
export function summarizeCompletedMdd(prices, evaluationYear) {
  const unique = new Map(prices.filter(p => /^\d{4}-\d{2}-\d{2}$/.test(p.date) && Number.isFinite(p.close) && p.close > 0).map(p => [p.date, p]))
  const groups = new Map()
  for (const p of [...unique.values()].sort((a,b) => a.date.localeCompare(b.date))) {
    const year = Number(p.date.slice(0,4))
    if (year >= evaluationYear) continue
    const rows = groups.get(year) ?? []; rows.push(p); groups.set(year, rows)
  }
  return [...groups.entries()].map(([year, rows]) => {
    let peak = -Infinity, mdd = 0
    for (const p of rows) { peak = Math.max(peak, p.close); mdd = Math.min(mdd, p.close / peak - 1) }
    return {year, count:rows.length, firstDate:rows[0].date, lastDate:rows.at(-1).date, mdd:Math.abs(mdd), source:'TOSS'}
  })
}
/** @param {AnnualMdd[]} stored @param {AnnualMdd[]} calculated @returns {AnnualMdd[]} */
export function mergeAnnualMdd(stored = [], calculated = []) {
  const years = new Map()
  for (const row of [...stored, ...calculated]) {
    if (!Number.isInteger(row.year) || row.count < 1 || !Number.isFinite(row.mdd) || row.mdd < 0 || row.mdd >= 1) continue
    const old = years.get(row.year)
    if (!old || row.count >= old.count) years.set(row.year, row)
  }
  return [...years.values()].sort((a,b) => a.year-b.year)
}
/** @param {{date:string,close:number}[]} prices @param {AnnualMdd[]} stored @param {string} asOf */
export function completedMddReference(prices, stored = [], asOf = prices.at(-1)?.date ?? new Date().toISOString().slice(0,10)) {
  const year = Number(asOf.slice(0,4)), years = Array.from({length:5},(_,i)=>year-5+i)
  const annual = mergeAnnualMdd(stored, summarizeCompletedMdd(prices.filter(p=>p.date<=asOf), year))
  const rows = years.map(y=>annual.find(row=>row.year===y && row.lastDate < `${year}-01-01` && row.count>=200))
  const missingYears = years.filter((_,i)=>!rows[i])
  return {years, rows, missingYears, value:missingYears.length ? null : rows.reduce((sum,row)=>sum+row.mdd,0)/5}
}
