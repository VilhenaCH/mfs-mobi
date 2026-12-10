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
      let page = source && await send("INVENTORY").catch(() => null);
      if (!page?.home) {
        source = await findSource() || (page ? null : source);
        if (!source) throw new Error("Abra a página inicial do Monitora em outra aba e tente novamente.");
        page = await send("INVENTORY").catch(() => null);
      }
      let signature;
      while (!cancelled()) {
        if (page && !page.home) throw new Error("Volte à página inicial do Monitora para consultar todas as escolas.");
        const schools = page?.home ? A.schoolQueue(page.schools) : [];
        const complete = page?.complete === true && page.count === schools.length;
        const current = complete ? JSON.stringify(schools.map(school => school.id)) : undefined;
        if (current !== undefined && current === signature) return {...page,schools};
        signature = current;
        const count = page?.count == null ? "" : " " + schools.length + " de " + page.count + " escolas visíveis.";
        await onProgress("Aguardando a lista completa do Monitora." + count + " Deixe a busca e o filtro de GRE livres.");
        await delay(900);
        page = await send("INVENTORY").catch(() => null);
      }
    }

    async function readSchool(school,timeout) {
      const entered = await send("OPEN_SCHOOL",{id:school.id});
      if (!entered?.opened) throw new Error("O link da escola ainda não está disponível na página inicial.");
      const start = Date.now();
      let lastSignature;
      let stable = 0;
      let latest;
      let opened = false;
      while (!cancelled() && Date.now() - start < timeout) {
        await delay(600);
        if (cancelled()) break;
        const snapshot = await send("CALENDAR",{id:school.id,from:interval.from,to:interval.to}).catch(() => null);
        if (snapshot?.calendarFound) latest = snapshot;
        const full = snapshot?.calendarFound && interval.months.every(month => snapshot.months.includes(month));
        const signature = full ? JSON.stringify(snapshot) : undefined;
        stable = full ? (signature === lastSignature ? stable + 1 : 1) : 0;
        lastSignature = signature;
        if (stable >= 3) return snapshot;
        if (snapshot && !snapshot.wrongSchool && !snapshot.calendarFound && !opened && Date.now() - start >= 1200) {
          opened = (await send("OPEN_CALENDAR",{id:school.id}).catch(() => null))?.opened || false;
        }
      }
      return {
        months:latest?.months,
        error: latest ? "O calendário ainda não carregou todos os dados do período."
          : "O calendário letivo da escola ainda não apareceu."
      };
    }

    async function returnHome(school,homeUrl) {
      const back = await send("BACK",{id:school.id}).catch(() => null);
      if (back?.wrongPage) throw new Error("A aba do Monitora mudou. Abra a página inicial para consultar novamente.");
      if (back?.home || cancelled()) return;
      let recoverAt = Date.now() + (back?.clicked ? 5000 : 0);
      while (!cancelled()) {
        const page = await send("INVENTORY").catch(() => null);
        if (page?.home) return;
        if (page && page.onSchool !== school.id) {
          throw new Error("A aba do Monitora mudou. Abra a página inicial para consultar novamente.");
        }
        if (Date.now() >= recoverAt) {
          await onProgress("Aguardando a página inicial do Monitora para continuar…");
          if (page?.onSchool === school.id) await navigate(source,homeUrl).catch(() => null);
          recoverAt = Date.now() + 10000;
        }
        await delay(450);
      }
    }

    const data = await inventory();
    if (!data || cancelled()) return;
    const excluded = A.syncExclusions(model);
    const schools = data.schools.filter(school => !excluded.has(school.id));
    const roster = A.reconcileRoster(model.roster || [...Object.values(model.schools),...(model.run?.schools || [])],data.schools,true);
    const run = {
      range:interval,schools,expected:data.count,complete:true,added:roster.added.length,removed:roster.removed.length,
      skipped:data.schools.length - schools.length,outcomes:{},startedAt:new Date().toISOString(),...(scanId ? {id:scanId} : {})
    };
    model = {...model,roster:roster.schools,run};
    await persist(model);

    let remaining = schools;
    let confirmed = 0;
    for (let attempt = 1; remaining.length && !cancelled(); attempt++) {
      const timeout = Math.min(attempt * 15000,90000);
      await A.scanSchools(remaining,{
        cancelled,
        read:async school => {
          const prefix = attempt === 1 ? "Consultando" : "Nova tentativa " + attempt + " para";
          await onProgress(prefix + " " + school.name + " · " + confirmed + " de " + schools.length + " escolas confirmadas.");
          return readSchool(school,timeout);
        },
        save:async (school,result) => {
          const missing = interval.months.filter(month => !result.months?.includes(month));
          let error = result.error || (missing.length ? "Há meses do período ainda sem leitura." : null);
          let record;
          if (!error) {
            const time = new Date().toISOString();
            record = A.mergeScan(model.schools[school.id],school,result.rows,time,interval);
            if (record.lastScan.unknown) error = "Ainda há marcações sem classificação no calendário.";
            else record.report = A.dailyReport(record,interval,time,[]);
          }
          const outcome = error ? {error,missing,attempt} : {missing:[]};
          model = {
            ...model,
            schools:error ? model.schools : {...model.schools,[school.id]:record},
            run:{...model.run,outcomes:{...model.run.outcomes,[school.id]:outcome}}
          };
          await persist(model);
          if (!error) confirmed++;
        },
        back:school => returnHome(school,data.url)
      });
      remaining = remaining.filter(school => !A.schoolReadComplete(model.run.outcomes[school.id]));
      if (remaining.length && !cancelled()) {
        const seconds = Math.min(attempt * 3,15);
        await onProgress("Faltam " + remaining.length + " de " + schools.length
          + " escolas. Nova tentativa em " + seconds + " s.");
        for (let second = 0; second < seconds && !cancelled(); second++) await delay(1000);
      }
    }
    model = {...model,run:{...model.run,finishedAt:new Date().toISOString(),cancelled:cancelled()}};
    await persist(model);
    return model.run;
  }

  globalThis.MfsAttendanceScan = {run};
})();
