(() => {
  const A = globalThis.MonitoraAttendance;
  const turns = Object.keys(globalThis.MonitoraCore.turns);
  const palette = {
    ink:"#161616", rule:"#d6dae4", cobalt:"#002fa7",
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

  function render(canvas, school, {month,days}) {
    const width = 720;
    const margin = 24;
    const gridWidth = width - margin * 2;
    const cellWidth = gridWidth / 7;
    const cellHeight = 106;
    const dates = A.monthGrid(month);
    canvas.width = width;
    const measure = canvas.getContext("2d");
    measure.font = "bold 30px " + family;
    const name = wrapped(measure,school.name,gridWidth);
    const weekdayTop = 112 + name.length * 36;
    const gridTop = weekdayTop + 38;
    const gridBottom = gridTop + dates.length / 7 * cellHeight;
    canvas.height = gridBottom + 100;
    const context = canvas.getContext("2d");

    function fill(x,y,w,h,color) {
      context.fillStyle = color;
      context.fillRect(x,y,w,h);
    }
    function label(text,x,y,size,color = palette.ink,bold = false) {
      context.font = (bold ? "bold " : "") + size + "px " + family;
      context.fillStyle = color;
      context.fillText(text,x,y,gridWidth);
    }
    function badge(text,x,y,width,height,status,size) {
      fill(x,y,width,height,palette[status + "Fill"]);
      context.textAlign = "center";
      label(text,x + width / 2,y + (height + size * 0.72) / 2,size,palette[status],true);
      context.textAlign = "left";
    }
    fill(0,0,width,canvas.height,"#ffffff");
    fill(margin,16,gridWidth,4,palette.cobalt);
    label("Frequência para ajuste",margin,52,23,palette.cobalt,true);
    for (const [index,line] of name.entries()) label(line,margin,87 + index * 36,30,palette.ink,true);
    const caption = monthLabel.format(new Date(month + "-01T00:00:00Z"));
    label(caption.charAt(0).toUpperCase() + caption.slice(1),margin,weekdayTop - 13,36,palette.ink,true);

    fill(margin,weekdayTop,gridWidth,38,"#f0f2f7");
    context.textAlign = "center";
    weekdays.forEach((weekday,column) => label(weekday,margin + (column + 0.5) * cellWidth,weekdayTop + 26,21,palette.ink,true));
    context.textAlign = "left";
    dates.forEach((date,position) => {
      const x = margin + position % 7 * cellWidth;
      const y = gridTop + Math.floor(position / 7) * cellHeight;
      fill(x,y,cellWidth,cellHeight,date ? "#ffffff" : "#f7f7f8");
      fill(x,y,cellWidth,2,palette.rule);
      fill(x,y,2,cellHeight,palette.rule);
      if (position % 7 === 6) fill(x + cellWidth - 2,y,2,cellHeight,palette.rule);
      if (!date) return;
      label(String(Number(date.slice(-2))),x + 8,y + 30,28,palette.ink,true);
      const item = days[date];
      if (!item) return;
      const hasRelease = item.released.length > 0;
      const right = x + cellWidth - 5;
      if (item.pending.length) badge("P",right - (hasRelease ? 46 : 22),y + 8,22,24,"pending",18);
      if (hasRelease) badge("L",right - 22,y + 8,22,24,"released",18);

      turns.forEach((turn,slot) => {
        const status = item.pending.includes(turn) ? "pending"
          : item.ok?.includes(turn) ? "ok" : item.released.includes(turn) ? "released" : null;
        if (!status) return;
        const left = x + 8 + slot % 2 * 43;
        const top = y + 36 + Math.floor(slot / 2) * 32;
        if (status === "ok" && item.released.includes(turn)) {
          fill(left - 2,top - 2,41,32,palette.released);
        }
        badge(turn,left,top,37,28,status,23);
      });
    });
    fill(margin,gridBottom,gridWidth,2,palette.rule);
    badge("P",margin,gridBottom + 18,26,28,"pending",20);
    label("Pendente",margin + 34,gridBottom + 39,21);
    badge("L",margin + 148,gridBottom + 18,26,28,"released",20);
    label("Liberado para ajuste",margin + 182,gridBottom + 39,21);
    badge("OK",margin + 399,gridBottom + 18,38,28,"ok",18);
    label("Frequência enviada",margin + 445,gridBottom + 39,21);
    label("M Manhã     T Tarde     N Noite     I Integral",margin,gridBottom + 75,22,palette.ink);
  }

  globalThis.MonitoraCalendarImage = {render};
})();
