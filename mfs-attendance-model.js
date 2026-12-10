(() => {
  const shifts = Object.freeze({M:"manha",T:"tarde",N:"noite",I:"integral"});
  const shiftOrder = Object.values(shifts);
  const markers = Object.freeze({ok:"G",red:"R",bell:"B",amber:"J",gray:"X"});
  const validMonth = month => typeof month === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(month);
  const normalizedName = value => String(value || "").normalize("NFD").replace(/\p{Diacritic}/gu,"")
    .toLowerCase().trim().replace(/\s+/g," ");

  function daysInMonth(month) {
    const last = new Date(month + "-01T00:00:00Z");
    last.setUTCMonth(last.getUTCMonth() + 1, 0);
    return last.getUTCDate();
  }

  function parseEntry(key) {
    const match = /^(\d{4}-(?:0[1-9]|1[0-2]))-(0[1-9]|[12]\d|3[01])\|([MTNI])$/.exec(key);
    if (!match) return null;
    const [,month,date,turn] = match;
    const day = Number(date);
    return day <= daysInMonth(month) ? {month,day,date:month + "-" + date,shift:shifts[turn]} : null;
  }

  function inRange(date, range) {
    return typeof range?.from === "string" && typeof range?.to === "string"
      && date >= range.from && date <= range.to;
  }

  function formatDate(date) {
    return date.split("-").reverse().join("/");
  }

  function ensureRecord(recordsByMonth, month, schoolId) {
    const monthRecords = recordsByMonth[month] ||= {};
    return monthRecords[schoolId] ||= {schoolId,month,s:{},r:{},n:{},releases:{},source:"monitora-companion"};
  }

  function putStatus(record, date, status) {
    const empty = ".".repeat(daysInMonth(record.month));
    const encoded = record.s[date.shift] || empty;
    record.s[date.shift] = encoded.slice(0,date.day - 1) + status + encoded.slice(date.day);
  }

  function matchCatalog(catalog, id, name) {
    if (Object.hasOwn(catalog,id)) return [id,catalog[id]];
    const normalized = normalizedName(name);
    if (!normalized) return [];
    const matches = Object.entries(catalog).filter(([,meta]) => normalizedName(meta?.name) === normalized);
    return matches.length === 1 ? matches[0] : [];
  }

  function project(snapshot, catalog = {}) {
    const run = snapshot?.run;
    const roster = Array.isArray(snapshot?.roster) ? snapshot.roster : run?.schools;
    if (!Array.isArray(roster)) return null;

    const schools = {};
    const months = {};
    const recordsByMonth = {};
    const changes = [];
    let latest = null;
    const targets = new Set(Array.isArray(run?.schools) ? run.schools.map(school => String(school?.id)) : []);
    const requestedMonths = run?.range?.months;
    if (Array.isArray(requestedMonths) && (targets.size || !run.skipped)) {
      for (const month of requestedMonths.filter(validMonth)) recordsByMonth[month] = {};
    }

    for (const school of roster) {
      const id = String(school?.id || "");
      if (!/^\d+$/.test(id) || Object.hasOwn(schools,id)) continue;
      const ledger = snapshot?.schools?.[id];
      const lastScan = ledger?.lastScan;
      const [catalogId,meta] = matchCatalog(catalog,id,school.name);
      const observedShifts = new Set();
      const attempted = targets.has(id);
      const outcome = run?.outcomes?.[id];
      const scanFreshness = Date.parse(lastScan?.time);
      if (Number.isFinite(scanFreshness) && (!latest || scanFreshness > Date.parse(latest.time))) latest = lastScan;

      for (const [key,item] of Object.entries(ledger?.entries || {})) {
        const date = parseEntry(key);
        if (!date || !Object.hasOwn(markers,item?.status)) continue;
        const record = ensureRecord(recordsByMonth,date.month,id);
        observedShifts.add(date.shift);
        const stale = (inRange(date.date,lastScan) && item.seenAt !== lastScan.time)
          || (attempted && inRange(date.date,run?.range) && (!outcome || outcome.error));
        putStatus(record,date,stale ? "." : markers[item.status]);
        const before = Object.hasOwn(markers,item.previousStatus) && markers[item.previousStatus];
        const after = markers[item.status];
        if (!stale && before && before !== after && Number.isFinite(Date.parse(item.changedAt))) {
          changes.push({date:date.date,month:date.month,schoolId:id,schoolName:school.name || meta?.name || id,
            shift:date.shift,before,after,changedAt:item.changedAt});
        }
      }

      for (const [key,releasedAt] of Object.entries(ledger?.releases || {})) {
        const date = parseEntry(key);
        if (!date || !Number.isFinite(Date.parse(releasedAt))) continue;
        const record = ensureRecord(recordsByMonth,date.month,id);
        const releases = record.releases[date.day] ||= {};
        releases[date.shift] = releasedAt;
      }
      schools[id] = {...meta,id,name:school.name || meta?.name || id,url:school.url,active:true,
        ...(catalogId ? {catalogId} : {}),expectedShiftSource:"companion",
        expectedShifts:shiftOrder.filter(shift => observedShifts.has(shift))};
    }

    for (const [month,records] of Object.entries(recordsByMonth)) {
      for (const id of Object.keys(schools)) {
        if (!records[id]) ensureRecord(recordsByMonth,month,id);
      }
      months[month] = {id:month,lastSource:"monitora-companion"};
      if (typeof latest?.from === "string" && typeof latest?.to === "string"
          && month >= latest.from.slice(0,7) && month <= latest.to.slice(0,7)) {
        months[month].lastCompanionSyncAt = latest.time;
        months[month].lastCompanionRange = formatDate(latest.from) + " até " + formatDate(latest.to);
      }
    }
    changes.sort((a,b) => Date.parse(b.changedAt) - Date.parse(a.changedAt)
      || b.date.localeCompare(a.date) || Number(a.schoolId) - Number(b.schoolId));
    const syncRuns = latest ? [{createdAt:latest.time,rangeStart:latest.from,rangeEnd:latest.to,changes,
      source:"monitora-companion"}] : [];
    return {schools,months,recordsByMonth,syncRuns};
  }

  const api = {project};
  globalThis.MfsAttendanceModel = api;
  if (typeof module !== "undefined") module.exports = api;
})();
