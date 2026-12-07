(() => {
  const A = globalThis.MonitoraAttendance;
  const delay = ms => new Promise(resolve => setTimeout(resolve,ms));

  async function run(interval, {
    sourceId, findSource, tabMessage, navigate, load, persist,
    cancelled = () => false, onProgress = () => {}, scanId
  }) {
    let source = sourceId;
    let model = await load();
    async function send(type,details = {}) {
      const result = await tabMessage(source,{type:"MONITORA_ATTENDANCE_" + type,...details});
      if (result?.error) throw new Error(result.error);
      return result;
    }
    async function inventory() {
      if (!source) source = await findSource();
      if (!source) throw new Error("Abra a página inicial do Monitora em outra aba e tente novamente.");
      let data;
      try {
        data = await send("INVENTORY");
      } catch {
        source = await findSource();
        if (!source) throw new Error("Recarregue a página inicial do Monitora e tente novamente.");
        data = await send("INVENTORY").catch(() => null);
      }
      if (!data?.home || (!data.schools.length && !data.complete)) {
        throw new Error("Abra a página inicial do Monitora com a lista de escolas visível.");
      }
      if (data.schools.length) return data;
      await delay(750);
      const confirmed = await send("INVENTORY");
      if (!confirmed?.home || (!confirmed.schools.length && !confirmed.complete)) {
        throw new Error("A lista de escolas ainda está carregando. Aguarde e consulte novamente.");
      }
      return confirmed;
    }
    async function readSchool(school) {
      const entered = await send("OPEN_SCHOOL",{id:school.id});
      if (!entered?.opened) throw new Error("O link desta escola não foi encontrado na página inicial.");
      const start = Date.now();
      let lastSignature;
      let lastSnapshot;
      let opened = false;
      while (!cancelled() && Date.now() - start < 13000) {
        await delay(420);
        const snapshot = await send("CALENDAR",{id:school.id,from:interval.from,to:interval.to}).catch(() => null);
        if (!snapshot || snapshot.wrongSchool) continue;
        if (snapshot.calendarFound) {
          const signature = JSON.stringify(snapshot);
          if (snapshot.months.length && signature === lastSignature) return snapshot;
          lastSignature = signature;
          lastSnapshot = snapshot;
        } else if (!opened && Date.now() - start >= 900) {
          opened = (await send("OPEN_CALENDAR",{id:school.id}).catch(() => null))?.opened || false;
        }
      }
      if (lastSnapshot) return lastSnapshot;
      throw new Error("O calendário letivo não apareceu na página da escola.");
    }
    async function waitForHome(timeout) {
      const start = Date.now();
      while (Date.now() - start < timeout) {
        const result = await send("INVENTORY").catch(() => null);
        if (result?.home && (result.schools.length || result.complete)) return true;
        await delay(350);
      }
      return false;
    }
    async function returnHome(school,homeUrl) {
      const state = await send("BACK",{id:school.id});
      if (state?.home && await waitForHome(4000)) return;
      if (!state?.school) throw new Error("A aba do Monitora mudou. A consulta parou antes da próxima escola.");
      if (state.clicked && await waitForHome(4000)) return;
      const position = await send("INVENTORY").catch(() => null);
      if (!position?.home && position?.onSchool === school.id) await navigate(source,homeUrl);
      if (await waitForHome(5000)) return;
      throw new Error("A página inicial não voltou a carregar. A consulta parou antes da próxima escola.");
    }

    const data = await inventory();
    if (cancelled()) return;
    const schools = A.schoolQueue(data.schools);
    const complete = data.complete === true && data.count === schools.length;
    const roster = A.reconcileRoster(model.roster || [...Object.values(model.schools),...(model.run?.schools || [])],schools,complete);
    const run = {
      range:interval,schools,expected:data.count,complete,added:roster.added.length,removed:roster.removed.length,
      outcomes:{},startedAt:new Date().toISOString(),...(scanId ? {id:scanId} : {})
    };
    model = {...model,roster:roster.schools,run};
    await persist(model);
    await A.scanSchools(schools,{
      cancelled,
      read:async (school,index) => {
        await onProgress("Consultando " + (index + 1) + " de " + schools.length + " · " + school.name);
        return readSchool(school);
      },
      save:async (school,result) => {
        const records = {...model.schools};
        const missing = interval.months.filter(month => !result.months?.includes(month));
        let error = result.error;
        if (!error && missing.length === interval.months.length) {
          error = "O calendário aberto não contém os meses do período escolhido.";
        }
        if (!error) {
          const time = new Date().toISOString();
          const record = A.mergeScan(records[school.id],school,result.rows,time,interval);
          record.report = A.dailyReport(record,interval,time,missing);
          records[school.id] = record;
        }
        const outcome = error ? {error} : {missing};
        model = {...model,schools:records,run:{...model.run,outcomes:{...model.run.outcomes,[school.id]:outcome}}};
        await persist(model);
      },
      back:school => returnHome(school,data.url)
    });
    model = {...model,run:{...model.run,finishedAt:new Date().toISOString(),cancelled:cancelled()}};
    await persist(model);
    return model.run;
  }

  globalThis.MfsAttendanceScan = {run};
})();
