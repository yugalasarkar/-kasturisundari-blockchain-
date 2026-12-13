const NANOS_PER_DAY = 86_400_000_000_000n;
const VR_EPOCH_TT_DAY = 542_227n;
const VR_EPOCH_TT_NS = 52_034_721_209_457n;
const VR_CYCLE_DAYS = 18_262_110n;
const VR_CYCLE_YEARS = 50_000n;
const MATHURA_OFFSET_SEC = 18_641; // 77.67 deg E = 5h 10m 40.8s

export function vrFromUnixSeconds(unixSec) {
  const sec = Number(BigInt(unixSec ?? 0));
  if (!Number.isFinite(sec)) return null;
  const jdTt = 2440587.5 + sec / 86_400 + 69.184 / 86_400;
  let day = BigInt(Math.floor(jdTt));
  let ns = BigInt(Math.round((jdTt - Number(day)) * 86_400_000_000_000));
  if (ns >= NANOS_PER_DAY) {
    day += 1n;
    ns -= NANOS_PER_DAY;
  }
  const elapsed = day * NANOS_PER_DAY + ns - (VR_EPOCH_TT_DAY * NANOS_PER_DAY + VR_EPOCH_TT_NS);
  const totalDays = elapsed >= 0n
    ? elapsed / NANOS_PER_DAY
    : -((-elapsed + NANOS_PER_DAY - 1n) / NANOS_PER_DAY);
  const cycle = totalDays >= 0n
    ? totalDays / VR_CYCLE_DAYS
    : -((-totalDays + VR_CYCLE_DAYS - 1n) / VR_CYCLE_DAYS);
  const remDays = totalDays - cycle * VR_CYCLE_DAYS;
  const yearInCycle = ((remDays + 1n) * VR_CYCLE_YEARS - 1n) / VR_CYCLE_DAYS;
  const yearStart = (yearInCycle * VR_CYCLE_DAYS) / VR_CYCLE_YEARS;
  const vrYear = Number(cycle * VR_CYCLE_YEARS + yearInCycle);
  const vrDay = Number(remDays - yearStart) + 1;
  const mtSec = (((Math.floor(sec) + MATHURA_OFFSET_SEC) % 86_400) + 86_400) % 86_400;
  const hh = String(Math.floor(mtSec / 3600)).padStart(2, '0');
  const mm = String(Math.floor((mtSec % 3600) / 60)).padStart(2, '0');
  const ss = String(mtSec % 60).padStart(2, '0');
  return { vrYear, vrDay, vrMt: `${hh}:${mm}:${ss}` };
}

export function formatVrTimestamp(unixSec) {
  const vr = vrFromUnixSeconds(unixSec);
  if (!vr) return 'VR —';
  return `VR ${vr.vrYear} · Day ${vr.vrDay} · ${vr.vrMt} VR-MT`;
}

export function formatVrDateShort(unixSec) {
  const vr = vrFromUnixSeconds(unixSec);
  if (!vr) return 'VR —';
  return `VR ${vr.vrYear} · Day ${vr.vrDay}`;
}

export function formatVrCalendarShort(vc) {
  if (!vc || vc.vrYear == null) return '—';
  return `VR ${vc.vrYear} · ${vc.chandraMasa} ${vc.paksha} ${vc.tithi} · Ghaṭī ${vc.ghati}`;
}

export function formatVrCalendarFull(vc) {
  if (!vc || vc.vrYear == null) return '—';
  return `VR ${vc.vrYear} · ${vc.chandraMasa} (${vc.solarMasa}) · ${vc.paksha} ${vc.tithi} · ${vc.nakshatra} P${vc.pada} · ${vc.vara} · Ghaṭī ${vc.ghati} · ${vc.vrMt} VR-MT`;
}
