// Períodos sem uso na linha do tempo: o da conta antes de ela existir e os dias parados.
const rose = (p) => Object.values(p?.byPlan ?? {}).some((v) => v > 0);

// Vazio = nenhum token, nenhum aumento do % (oficial ou estimado) e nenhum uso extra. O sub desconhecido (null) é
// o dia incompleto, em que o stats-cache viu uso que os transcripts não têm: esse fica.
export function isEmptyPeriod(p) {
  return p.sub === 0 && !p.complete && !p.stat && !rose(p.pct) && !rose(p.pctEst) && !p.extraUsage;
}

export const visiblePoints = (points, hideEmpty) => (hideEmpty ? points.filter((p) => !isEmptyPeriod(p)) : points);
