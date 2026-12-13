const NANOS_PER_DAY = 86_400_000_000_000n;
const VR_EPOCH_TT_DAY = 542_227n;
const VR_EPOCH_TT_NS = 52_034_721_209_457n;
const VR_CYCLE_DAYS = 18_262_110n;
const VR_CYCLE_YEARS = 50_000n;
const MATHURA_OFFSET_SEC = 18_641; // 77.67 deg E = 5h 10m 40.8s

const TITHI_SANSKRIT = [
  '',
  'Pratipadā', 'Dvitīyā', 'Tṛtīyā', 'Caturthī', 'Pañcamī',
  'Ṣaṣṭhī', 'Saptamī', 'Aṣṭamī', 'Navamī', 'Daśamī',
  'Ekādaśī', 'Dvādaśī', 'Trayodaśī', 'Caturdaśī', 'Pūrṇimā',
];

export function formatTithiLabel(tithi, paksha) {
  const n = Number(tithi);
  if (!Number.isFinite(n) || n < 1 || n > 15) return String(tithi ?? '—');
  if (n === 15 && String(paksha).toLowerCase() === 'krishna') return 'Amāvāsyā (15)';
  return `${TITHI_SANSKRIT[n]} (${n})`;
}

export function formatPakshaLabel(paksha) {
  if (!paksha) return '—';
  const low = String(paksha).toLowerCase();
  if (low === 'shukla' || low === 'śukla') return 'Śukla';
  if (low === 'krishna' || low === 'kṛṣṇa') return 'Kṛṣṇa';
  return paksha;
}

export function vrFromUnixMs(unixMs = Date.now()) {
  const secFloat = Number(unixMs) / 1000;
  if (!Number.isFinite(secFloat)) return null;
  const jdTt = 2440587.5 + secFloat / 86_400 + 69.184 / 86_400;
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
  const mtSec = (((Math.floor(secFloat) + MATHURA_OFFSET_SEC) % 86_400) + 86_400) % 86_400;
  const hh = String(Math.floor(mtSec / 3600)).padStart(2, '0');
  const mm = String(Math.floor((mtSec % 3600) / 60)).padStart(2, '0');
  const ss = String(mtSec % 60).padStart(2, '0');
  return { vrYear, vrDay, vrMt: `${hh}:${mm}:${ss}`, ttDay: String(day), ttNs: String(ns) };
}

function advanceClockHms(hms, deltaSec, baseMod = 86_400) {
  const parts = String(hms || '').split(':').map(Number);
  if (parts.length !== 3 || parts.some(v => !Number.isFinite(v))) return hms || '00:00:00';
  let total;
  if (baseMod === 216_000) {
    const baseVipala = parts[0] * 3600 + parts[1] * 60 + parts[2];
    total = (((Math.floor(baseVipala + deltaSec * 2.5) % 216_000) + 216_000) % 216_000);
  } else {
    const baseSec = parts[0] * 3600 + parts[1] * 60 + parts[2];
    total = (((Math.floor(baseSec + deltaSec) % 86_400) + 86_400) % 86_400);
  }
  const a = String(Math.floor(total / 3600)).padStart(2, '0');
  const b = String(Math.floor((total % 3600) / 60)).padStart(2, '0');
  const c = String(total % 60).padStart(2, '0');
  return `${a}:${b}:${c}`;
}

export function liveVrSnapshot(snap, fetchedAtMs, nowMs = Date.now()) {
  const base = vrFromUnixMs(nowMs);
  if (!snap || snap.vrYear == null) {
    return {
      vrYear: base?.vrYear ?? 5254,
      vrDay: base?.vrDay ?? null,
      vrMt: base?.vrMt ?? '00:00:00',
      ghati: null,
      chandraMasa: null,
      solarMasa: null,
      paksha: null,
      tithi: null,
      nakshatra: null,
      pada: null,
      vara: null,
      ritu: null,
      site: 'Mathurā',
      ttDay: base?.ttDay ?? null,
      ttNs: base?.ttNs ?? null,
      proofSha256: null,
      synced: false,
    };
  }
  const dtSec = fetchedAtMs ? Math.max(0, (nowMs - fetchedAtMs) / 1000) : 0;
  return {
    ...snap,
    vrDay: base?.vrDay ?? null,
    vrMt: advanceClockHms(snap.vrMt, dtSec, 86_400),
    ghati: snap.ghati ? advanceClockHms(snap.ghati, dtSec, 216_000) : null,
    synced: true,
  };
}

export function formatVrStripText(live) {
  if (!live) return 'Viśākhā Sakhī Saṁvat · —';
  if (!live.synced || !live.chandraMasa) {
    return `Viśākhā Sakhī Saṁvat · VR ${live.vrYear}${live.vrDay ? ` · Day ${live.vrDay}` : ''} · ${live.vrMt} VR-MT`;
  }
  const paksha = formatPakshaLabel(live.paksha);
  return `VR ${live.vrYear} · ${live.chandraMasa} ${paksha} ${live.tithi} · ${live.nakshatra} · ${live.vara} · ${live.vrMt} VR-MT`;
}

export function formatVrTxLabel(vrCalendar) {
  if (!vrCalendar || vrCalendar.vrYear == null) return null;
  const paksha = formatPakshaLabel(vrCalendar.paksha);
  const ghati = vrCalendar.ghati ? ` · Ghaṭī ${vrCalendar.ghati}` : '';
  return `VR ${vrCalendar.vrYear} · ${vrCalendar.chandraMasa} ${paksha} ${vrCalendar.tithi}${ghati}`;
}
