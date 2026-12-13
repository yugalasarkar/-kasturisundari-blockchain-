'use strict';

const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { canonical, digest, exactKeys, requireRule, uint } = require('./format.cjs');

const NANOS_PER_DAY = 86_400_000_000_000;
const NANOS_PER_DAY_BIG = 86_400_000_000_000n;
const VR_EPOCH_TT_DAY = 542_227n;
const VR_EPOCH_TT_NS = 52_034_721_209_457n;
const VR_CYCLE_DAYS = 18_262_110n;
const VR_CYCLE_YEARS = 50_000n;

const SITE_NAMES = ['Barsānā', 'Mathurā', 'Vṛndāvana', 'Kurukṣetra', 'Ujjain', 'Ayodhyā', 'Dvārakā'];
const NAKSHATRA_NAMES = [
  'Aśvinī', 'Bharaṇī', 'Kṛttikā', 'Rohiṇī', 'Mṛgaśīrṣa', 'Ārdrā', 'Punarvasu', 'Puṣya', 'Āśleṣā',
  'Maghā', 'Pūrva Phalgunī', 'Uttara Phalgunī', 'Hasta', 'Citrā', 'Svātī', 'Viśākhā', 'Anurādhā', 'Jyeṣṭhā',
  'Mūla', 'Pūrva Āṣāḍhā', 'Uttara Āṣāḍhā', 'Śravaṇa', 'Dhaniṣṭhā', 'Śatabhiṣaj', 'Pūrva Bhādrapadā', 'Uttara Bhādrapadā', 'Revatī',
];
const SAURA_MASAS = [
  '', 'Meṣa', 'Vṛṣabha', 'Mithuna', 'Karkaṭa', 'Siṃha', 'Kanyā',
  'Tulā', 'Vṛścika', 'Dhanu', 'Makara', 'Kumbha', 'Mīna',
];
const RITU_BY_SAURA = {
  'Meṣa': 'Vasanta', 'Vṛṣabha': 'Grīṣma', 'Mithuna': 'Grīṣma',
  'Karkaṭa': 'Varṣā', 'Siṃha': 'Varṣā', 'Kanyā': 'Śarad',
  'Tulā': 'Śarad', 'Vṛścika': 'Hemanta', 'Dhanu': 'Hemanta',
  'Makara': 'Śiśira', 'Kumbha': 'Śiśira', 'Mīna': 'Vasanta',
};

let wasmExports = null;
function wasm() {
  if (!wasmExports) {
    const bytes = readFileSync(join(__dirname, 'yugala_ephemeris.wasm'));
    const mod = new WebAssembly.Module(bytes);
    wasmExports = new WebAssembly.Instance(mod).exports;
  }
  return wasmExports;
}

function readResult(status) {
  const api = wasm();
  const len = api.yugala_result_len();
  const buf = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) buf[i] = api.yugala_result_byte(i);
  const parsed = JSON.parse(buf.toString('utf8'));
  if (status !== 0) {
    requireRule(false, 'VR_WASM_ERROR', parsed?.error || 'WASM error');
  }
  return parsed;
}

function ttFromUnixMs(unixMs) {
  const jdTt = 2440587.5 + Number(unixMs) / 86_400_000 + 69.184 / 86_400;
  let day = Math.floor(jdTt);
  let ns = BigInt(Math.round((jdTt - day) * NANOS_PER_DAY));
  if (ns >= NANOS_PER_DAY_BIG) {
    day += 1;
    ns -= NANOS_PER_DAY_BIG;
  }
  return { day, ns };
}

function splitToTotalNs(day, ns) {
  return BigInt(day) * NANOS_PER_DAY_BIG + BigInt(ns);
}

function vrElapsedNsFromTt(day, ns) {
  return splitToTotalNs(day, ns) - splitToTotalNs(VR_EPOCH_TT_DAY, VR_EPOCH_TT_NS);
}

function vrYearDayFromTt(day, ns) {
  const elapsed = vrElapsedNsFromTt(day, ns);
  const totalDays = elapsed >= 0n ? elapsed / NANOS_PER_DAY_BIG : -((-elapsed + NANOS_PER_DAY_BIG - 1n) / NANOS_PER_DAY_BIG);
  const cycle = totalDays >= 0n ? totalDays / VR_CYCLE_DAYS : -((-totalDays + VR_CYCLE_DAYS - 1n) / VR_CYCLE_DAYS);
  const remDays = totalDays - cycle * VR_CYCLE_DAYS;
  const yearInCycle = ((remDays + 1n) * VR_CYCLE_YEARS - 1n) / VR_CYCLE_DAYS;
  const yearStart = (yearInCycle * VR_CYCLE_DAYS) / VR_CYCLE_YEARS;
  return {
    vrYear: cycle * VR_CYCLE_YEARS + yearInCycle,
    vrDay: remDays - yearStart,
    aharganaVr: totalDays,
    vrElapsedNs: elapsed,
  };
}

function panchangaAtTt(day, ns, siteIdx = 1) {
  const d = Number(day);
  const n = BigInt(ns);
  requireRule(Number.isSafeInteger(d) && n >= 0n && n < NANOS_PER_DAY_BIG, 'VR_TT_BOUNDS');
  requireRule(Number.isInteger(siteIdx) && siteIdx >= 0 && siteIdx <= 6, 'VR_SITE');
  return readResult(wasm().yugala_panchanga(d, n, siteIdx));
}

function kundaliAtTt(day, ns, siteIdx = 1) {
  const d = Number(day);
  const n = BigInt(ns);
  requireRule(Number.isSafeInteger(d) && n >= 0n && n < NANOS_PER_DAY_BIG, 'VR_TT_BOUNDS');
  requireRule(Number.isInteger(siteIdx) && siteIdx >= 0 && siteIdx <= 6, 'VR_SITE');
  return readResult(wasm().yugala_kundali(d, n, siteIdx));
}

function calendarAtVrNs(vrElapsedNs) {
  const v = BigInt(vrElapsedNs);
  const high = BigInt.asIntN(64, v >> 64n);
  const low = BigInt.asUintN(64, v);
  return readResult(wasm().yugala_calendar(high, low));
}

function formatGhatiFromFraction(frac) {
  const clamped = ((frac % 1) + 1) % 1;
  const gFrac = clamped * 60;
  const g = Math.floor(gFrac);
  const pFrac = (gFrac - g) * 60;
  const p = Math.floor(pFrac);
  const v = Math.floor((pFrac - p) * 60);
  return `${String(g).padStart(2, '0')}:${String(p).padStart(2, '0')}:${String(v).padStart(2, '0')}`;
}

function formatGhati(vc) {
  const g = vc?.sunrise_to_sunrise_ghati;
  if (!g) return '00:00:00';
  return `${String(g.ghati).padStart(2, '0')}:${String(g.pala).padStart(2, '0')}:${String(g.vipala).padStart(2, '0')}`;
}

// Fast non-blocking cache for api-bridge block/tx indexing (<0.1ms per block after warm-up)
const snapshotCache = new Map();
function vrSnapshotCached(unixMs, siteIdx = 1) {
  const { day, ns } = ttFromUnixMs(unixMs);
  const totalNs = splitToTotalNs(day, ns);
  const cached = snapshotCache.get(siteIdx);
  if (cached) {
    const sr = splitToTotalNs(cached.sunrise.integer_jd, cached.sunrise.nanoseconds_after_noon);
    const nsr = splitToTotalNs(cached.nextSunrise.integer_jd, cached.nextSunrise.nanoseconds_after_noon);
    if (totalNs >= sr && totalNs < nsr && (unixMs - cached.fetchedAtMs) < 120_000) {
      const span = Number(nsr - sr);
      const frac = Number(totalNs - sr) / span;
      const elapsedSec = Number(totalNs - cached.ttTotalNs) / 1e9;
      const baseClockParts = cached.baseClockSec + elapsedSec;
      const daySec = ((baseClockParts % 86400) + 86400) % 86400;
      const hh = Math.floor(daySec / 3600);
      const mm = Math.floor((daySec % 3600) / 60);
      const ss = Math.floor(daySec % 60);
      return {
        ...cached.snapshot,
        ghati: formatGhatiFromFraction(frac),
        vrMt: `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`,
        ttDay: String(day),
        ttNs: ns.toString(),
      };
    }
  }

  const res = panchangaAtTt(day, ns, siteIdx);
  const p = res.payload;
  const vc = p.vedic_clock;
  const vrMt = vc?.local_mean_solar?.time ? vc.local_mean_solar.time.slice(0, 8) : '00:00:00';
  const [bh, bm, bs] = vrMt.split(':').map(Number);
  const snapshot = {
    vrYear: Number(p.vr_year),
    chandraMasa: p.chandra_masa,
    solarMasa: p.solar_masa,
    paksha: p.paksha,
    tithi: Number(p.tithi),
    nakshatra: p.nakshatra,
    pada: Number(p.pada),
    vara: p.vara,
    ghati: formatGhati(vc),
    vrMt,
    site: SITE_NAMES[siteIdx] || 'Mathurā',
    ritu: RITU_BY_SAURA[p.solar_masa] || 'Saura',
    ttDay: String(day),
    ttNs: ns.toString(),
    proofSha256: res.sha256,
  };
  if (vc?.sunrise && vc?.next_sunrise) {
    snapshotCache.set(siteIdx, {
      fetchedAtMs: unixMs,
      sunrise: vc.sunrise,
      nextSunrise: vc.next_sunrise,
      ttTotalNs: totalNs,
      baseClockSec: bh * 3600 + bm * 60 + bs,
      snapshot,
    });
  }
  return snapshot;
}

const SEAL_KEYS = [
  'ttDay', 'ttNs', 'siteIndex', 'site', 'vrYear', 'vrElapsedNs',
  'solarMasa', 'ritu', 'paksha', 'tithi', 'nakshatra', 'pada',
  'vara', 'ghati', 'vrMt', 'lagnaRasi', 'lagnaDeg', 'grahas',
  'kundaliSha256', 'sealSha256',
];

const sealCache = new Map();
function buildVrSkySeal(day, ns, siteIdx = 1) {
  const key = `${day}:${ns}:${siteIdx}`;
  if (sealCache.has(key)) return sealCache.get(key);

  const kRes = kundaliAtTt(day, ns, siteIdx);
  const k = kRes.payload;
  const vc = k.vedic_clock;
  const sun = k.grahas[0];
  const moon = k.grahas[1];
  const sunDeg = Number(sun.position.longitude_deg);
  const moonDeg = Number(moon.position.longitude_deg);
  const elong = ((moonDeg - sunDeg) % 360 + 360) % 360;
  const tithiNum = Math.floor(elong / 12) + 1;
  const paksha = tithiNum <= 15 ? 'Śukla' : 'Kṛṣṇa';
  const solarMasa = SAURA_MASAS[Number(sun.position.rasi)] || 'Saura';
  const vrInfo = vrYearDayFromTt(day, ns);

  const body = {
    ttDay: String(day),
    ttNs: BigInt(ns).toString(),
    siteIndex: String(siteIdx),
    site: SITE_NAMES[siteIdx] || 'Mathurā',
    vrYear: vrInfo.vrYear.toString(),
    vrElapsedNs: vrInfo.vrElapsedNs.toString(),
    solarMasa,
    ritu: RITU_BY_SAURA[solarMasa] || 'Saura',
    paksha,
    tithi: String(tithiNum),
    nakshatra: moon.nakshatra,
    pada: String(moon.pada),
    vara: vc.vara,
    ghati: formatGhati(vc),
    vrMt: vc?.local_mean_solar?.time ? vc.local_mean_solar.time.slice(0, 8) : '00:00:00',
    lagnaRasi: String(k.houses?.lagna?.rasi ?? ''),
    lagnaDeg: Number(k.houses?.lagna?.longitude_deg ?? 0).toFixed(6),
    grahas: (k.grahas || []).map(g => ({
      graha: g.graha,
      rasi: String(g.position?.rasi ?? ''),
      deg: Number(g.position?.longitude_deg ?? 0).toFixed(6),
      nakshatra: g.nakshatra,
      pada: String(g.pada),
      motion: g.motion,
    })),
    kundaliSha256: kRes.sha256,
  };
  const seal = { ...body, sealSha256: digest('Mantra/VR/sky-seal/v1', body) };
  if (sealCache.size >= 128) sealCache.clear();
  sealCache.set(key, seal);
  return seal;
}

function verifyVrSkySeal(seal) {
  requireRule(seal && typeof seal === 'object' && !Array.isArray(seal), 'VR_SKY_SEAL');
  exactKeys(seal, SEAL_KEYS);
  requireRule(/^-?[0-9]{1,10}$/.test(seal.ttDay), 'VR_SKY_SEAL');
  const ns = uint(seal.ttNs, NANOS_PER_DAY_BIG - 1n);
  const siteIdx = Number(uint(seal.siteIndex, 6n));
  const expected = buildVrSkySeal(Number(seal.ttDay), ns, siteIdx);
  requireRule(canonical(expected) === canonical(seal), 'VR_SKY_SEAL_MISMATCH');
  return expected;
}

function rtaAstronomicalSeason(height, anchorUnixMs, blockPeriodMs = 4000, anchorHeight = 0n) {
  const hDelta = Number(BigInt(height) - BigInt(anchorHeight));
  const unixMs = Number(anchorUnixMs) + hDelta * Number(blockPeriodMs);
  return vrSnapshotCached(unixMs, 1);
}

function nakshatraNumber(name) {
  const idx = NAKSHATRA_NAMES.indexOf(name);
  return idx >= 0 ? idx + 1 : 17;
}

function ayanaFromSaura(saura) {
  return ['Makara', 'Kumbha', 'Mīna', 'Meṣa', 'Vṛṣabha', 'Mithuna'].includes(saura)
    ? 'Uttarāyaṇa'
    : 'Dakṣiṇāyana';
}

function sutraVrContext(anchor) {
  const seal = anchor?.seal ?? anchor;
  if (!seal) {
    return { vrYear: 0n, tithi: 8n, nakshatraIndex: 17n, ahargana: 0n };
  }
  const { vrYear, aharganaVr } = vrYearDayFromTt(Number(seal.ttDay), BigInt(seal.ttNs));
  return {
    vrYear: vrYear >= 0n ? vrYear : 0n,
    tithi: BigInt(seal.tithi),
    nakshatraIndex: BigInt(nakshatraNumber(seal.nakshatra)),
    ahargana: aharganaVr >= 0n ? aharganaVr : 0n,
  };
}

module.exports = {
  SITE_NAMES,
  NAKSHATRA_NAMES,
  SAURA_MASAS,
  RITU_BY_SAURA,
  SEAL_KEYS,
  VR_EPOCH_TT_DAY,
  VR_EPOCH_TT_NS,
  NANOS_PER_DAY_BIG,
  ttFromUnixMs,
  splitToTotalNs,
  vrElapsedNsFromTt,
  vrYearDayFromTt,
  panchangaAtTt,
  kundaliAtTt,
  calendarAtVrNs,
  vrSnapshotCached,
  buildVrSkySeal,
  verifyVrSkySeal,
  rtaAstronomicalSeason,
  nakshatraNumber,
  ayanaFromSaura,
  sutraVrContext,
};
