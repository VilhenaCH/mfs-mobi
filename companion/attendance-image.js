(() => {
  const A = globalThis.MonitoraAttendance;
  const turns = Object.keys(globalThis.MonitoraCore.turns);
  const palette = {
    ink:"#161616", muted:"#55585f", rule:"#dce0e8", cobalt:"#002fa7",
    pending:"#a70029", pendingFill:"#fae8ed", released:"#002fa7", releasedFill:"#e7edff",
    ok:"#0f5b40", okFill:"#e0f3e9"
  };
  const monthLabel = new Intl.DateTimeFormat("pt-BR",{month:"long",year:"numeric",timeZone:"UTC"});
  const weekdays = ["DOM","SEG","TER","QUA","QUI","SEX","SÁB"];
  const family = '"Helvetica Neue", Arial, sans-serif';

  function wrapped(context, text, width) {
    const lines = [];
    let line = "";
    for (const word of text.split(/\s+/)) {
      const next = line ? line + " " + word : word;
      if (line && context.measureText(next).width > width) {
        lines.push(line);
        line = word;
      } else {
        line = next;
      }
    }
    if (line) lines.push(line);
    return lines;
  }

  function render(canvas, school, months) {
    const columns = months.length === 1 ? 1 : 2;
    const width = columns === 1 ? 720 : 1040;
    const margin = 28;
    const gutter = 20;
    const monthWidth = (width - 2 * margin - (columns - 1) * gutter) / columns;
    const cellWidth = monthWidth / 7;
    const cellHeight = 58;
    const layouts = months.map(entry => ({...entry,dates:A.monthGrid(entry.month)}));
    const groupHeights = [];
    layouts.forEach(({dates},index) => {
      const row = Math.floor(index / columns);
      groupHeights[row] = Math.max(groupHeights[row] || 0,dates.length / 7 * cellHeight + 60);
    });
    canvas.width = width;
    const measure = canvas.getContext("2d");
    measure.font = "bold 25px " + family;
    const name = wrapped(measure,school.name,width - 2 * margin);
    const header = 127 + name.length * 31;
    canvas.height = header + groupHeights.reduce((total,height) => total + height + gutter,0) + 28;
    const context = canvas.getContext("2d");
    function fill(x,y,w,h,color) {
      context.fillStyle = color;
      context.fillRect(x,y,w,h);
    }
    function label(text,x,y,size,color = palette.ink,bold = false) {
      context.font = (bold ? "bold " : "") + size + "px " + family;
      context.fillStyle = color;
      context.fillText(text,x,y);
    }
    function badge(text,x,y,width,height,status,size) {
      fill(x,y,width,height,palette[status + "Fill"]);
      context.textAlign = "center";
      label(text,x + width / 2,y + (height + size * 0.72) / 2,size,palette[status],true);
      context.textAlign = "left";
    }
    fill(0,0,width,canvas.height,"#ffffff");
    fill(margin,25,width - 2 * margin,4,palette.cobalt);
    label("Frequência para ajuste",margin,68,30,palette.ink,true);
    for (const [index,line] of name.entries()) label(line,margin,105 + index * 31,25,palette.ink,true);
    const legendY = header - 22;
    badge("P",margin,legendY - 15,27,21,"pending",13);
    label("Pendente",margin + 36,legendY,15,palette.ink);
    badge("L",margin + 126,legendY - 15,27,21,"released",13);
    label("Liberado para ajuste",margin + 162,legendY,15,palette.ink);
    badge("OK",margin + 324,legendY - 15,30,21,"ok",12);
    label("Frequência enviada",margin + 363,legendY,15,palette.ink);

    layouts.forEach(({month,days,dates},index) => {
      const left = margin + index % columns * (monthWidth + gutter);
      const top = header + groupHeights.slice(0,Math.floor(index / columns)).reduce((total,height) => total + height + gutter,0);
      const caption = monthLabel.format(new Date(month + "-01T00:00:00Z"));
      label(caption.charAt(0).toUpperCase() + caption.slice(1),left,top + 22,22,palette.ink,true);
      fill(left,top + 33,monthWidth,26,"#f7f7f8");
      weekdays.forEach((weekday,col) => label(weekday,left + col * cellWidth + 6,top + 50,11,palette.muted,true));
      dates.forEach((date,position) => {
        const x = left + position % 7 * cellWidth;
        const y = top + 59 + Math.floor(position / 7) * cellHeight;
        fill(x,y,cellWidth,cellHeight,date ? "#ffffff" : "#f7f7f8");
        fill(x,y,cellWidth,1,palette.rule);
        fill(x,y,1,cellHeight,palette.rule);
        if (position % 7 === 6) fill(x + cellWidth - 1,y,1,cellHeight,palette.rule);
        label(date ? String(Number(date.slice(-2))) : "",x + 6,y + 16,13,palette.ink,true);
        const item = date && days[date];
        if (!item) return;
        const hasRelease = item.released.length > 0;
        const right = x + cellWidth - 4;
        if (item.pending.length) badge("P",right - (hasRelease ? 30 : 14),y + 4,14,15,"pending",10);
        if (hasRelease) badge("L",right - 14,y + 4,14,15,"released",10);
        const slotWidth = (cellWidth - 10) / turns.length;
        turns.forEach((turn,slot) => {
          const status = item.pending.includes(turn) ? "pending"
            : item.ok?.includes(turn) ? "ok" : item.released.includes(turn) ? "released" : null;
          if (!status) return;
          const left = x + 5 + slot * slotWidth;
          if (status === "ok" && item.released.includes(turn)) {
            fill(left - 1,y + 28,slotWidth,20,palette.released);
          }
          badge(turn,left,y + 29,slotWidth - 2,18,status,11);
        });
      });
      fill(left,top + 59 + dates.length / 7 * cellHeight,monthWidth,1,palette.rule);
    });
    label("M Manhã     T Tarde     N Noite     I Integral",margin,canvas.height - 23,14,palette.muted);
  }

  globalThis.MonitoraCalendarImage = {render};
})();
