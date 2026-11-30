"use strict";

const BrewCharts = (() => {
  const colors = {mobile: "#2f7f93", retained: "#ad7833", drained: "#516fa1"};
  const layout = new WeakMap();

  function surface(canvas) {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return null;
    const scale = Math.min(window.devicePixelRatio || 1, 3);
    if (canvas.width !== Math.round(width * scale) || canvas.height !== Math.round(height * scale)) {
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
    }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, width, height);
    return {ctx, width, height};
  }

  function step(value) {
    const magnitude = 10 ** Math.floor(Math.log10(value));
    return [1, 2, 2.5, 5, 10].find(size => size * magnitude >= value) * magnitude;
  }

  function formatTime(seconds) {
    const whole = Math.round(seconds);
    return Math.floor(whole / 60) + ":" + String(whole % 60).padStart(2, "0");
  }

  function indexAt(times, time) {
    let low = 0, high = times.length - 1;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (times[mid] < time) low = mid + 1;
      else high = mid;
    }
    return low > 0 && time - times[low - 1] < times[low] - time ? low - 1 : low;
  }

  function valueAt(times, values, time) {
    const nearest = indexAt(times, time);
    const next = time < times[nearest] ? nearest - 1 : nearest + 1;
    if (next < 0 || next >= times.length) return values[nearest];
    const fraction = (time - times[nearest]) / (times[next] - times[nearest]);
    return values[nearest] + (values[next] - values[nearest]) * fraction;
  }

  function verticalScale(series, rect, limit) {
    const peak = limit ?? (series.reduce((maximum, {values}) =>
      values.reduce((m, value) => Math.max(m, value), maximum), 0) || 1);
    const gap = step(peak / 4);
    const maximum = limit ?? Math.ceil(peak / gap) * gap;
    const y = value => rect.bottom - value / maximum * (rect.bottom - rect.top);
    return {gap, maximum, y};
  }

  function plot(canvas, {times, series, unit, timeLabel, rightAxis, maxY, pours = [], cursor, stacked = false, reference}) {
    const surfaceData = surface(canvas);
    if (!surfaceData) return;
    const {ctx, width, height} = surfaceData;
    const rect = {left: 43, right: width - 45, top: 17, bottom: height - 29};
    const maxTime = times[times.length - 1];
    const timeGap = maxTime / (width < 370 ? 5 : 7);
    const xStep = [1, 2, 5, 10, 15, 20, 30, 60, 90].find(size => size >= timeGap) ?? 60 * step(timeGap / 60);
    let baseline = times.map(() => 0);
    const layers = stacked ? series.map(line => {
      const values = line.values.map((value, i) => value + baseline[i]);
      const layer = {...line, values, baseline};
      baseline = values;
      return layer;
    }) : series;
    const leftScale = verticalScale(layers.filter(line => !line.onRight), rect, maxY);
    const rightScale = rightAxis && verticalScale(layers.filter(line => line.onRight), rect);
    const x = time => rect.left + time / maxTime * (rect.right - rect.left);
    layout.set(canvas, {rect, maxTime});

    const style = getComputedStyle(canvas);
    const gridColor = style.getPropertyValue("--brew-border").trim();
    const accent = style.getPropertyValue("--brew-accent").trim();
    ctx.font = "11px " + style.fontFamily;
    ctx.lineWidth = 1;
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = style.color;
    ctx.textAlign = "left";
    ctx.fillText(unit, rect.left, 11);
    ctx.textBaseline = "middle";
    ctx.textAlign = "right";
    for (let tick = 0; tick <= Math.floor(leftScale.maximum / leftScale.gap + 1e-9); tick++) {
      const value = tick * leftScale.gap;
      const py = leftScale.y(value);
      ctx.strokeStyle = gridColor;
      ctx.beginPath(); ctx.moveTo(rect.left, py); ctx.lineTo(rect.right, py); ctx.stroke();
      ctx.fillText(Number(value.toPrecision(4)).toString(), rect.left - 6, py);
    }
    if (rightScale) {
      ctx.strokeStyle = rightAxis.color;
      ctx.textAlign = "right";
      ctx.textBaseline = "alphabetic";
      ctx.fillText(rightAxis.label, rect.right, 11);
      ctx.textBaseline = "middle";
      ctx.textAlign = "left";
      for (let tick = 0; tick <= Math.floor(rightScale.maximum / rightScale.gap + 1e-9); tick++) {
        const value = tick * rightScale.gap;
        const py = rightScale.y(value);
        ctx.beginPath(); ctx.moveTo(rect.right, py); ctx.lineTo(rect.right + 4, py); ctx.stroke();
        ctx.fillText(Number(value.toPrecision(4)).toString(), rect.right + 7, py);
      }
    }
    ctx.textAlign = "center";
    for (let tick = 0; tick <= Math.floor(maxTime / xStep + 1e-9); tick++) {
      const value = tick * xStep;
      const px = x(value);
      ctx.strokeStyle = gridColor;
      ctx.beginPath(); ctx.moveTo(px, rect.top); ctx.lineTo(px, rect.bottom); ctx.stroke();
      ctx.fillText(formatTime(value), px, rect.bottom + 12);
    }
    ctx.fillText(timeLabel, (rect.left + rect.right) / 2, height - 6);

    ctx.save();
    ctx.beginPath();
    ctx.rect(rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top + 1);
    ctx.clip();
    ctx.fillStyle = accent;
    ctx.globalAlpha = 0.10;
    for (const [start, finish] of pours) {
      ctx.fillRect(x(start), rect.top, x(finish) - x(start), rect.bottom - rect.top);
    }
    ctx.globalAlpha = 1;
    if (reference != null && reference <= leftScale.maximum) {
      const py = leftScale.y(reference);
      ctx.strokeStyle = style.color;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(rect.left, py); ctx.lineTo(rect.right, py); ctx.stroke();
      ctx.setLineDash([]);
    }
    for (const {values, color, onRight, baseline} of layers) {
      const {y} = onRight ? rightScale : leftScale;
      const top = new Path2D();
      top.moveTo(x(times[0]), y(values[0]));
      for (let i = 1; i < times.length; i++) top.lineTo(x(times[i]), y(values[i]));
      if (baseline) {
        const area = new Path2D(top);
        for (let i = times.length - 1; i >= 0; i--) area.lineTo(x(times[i]), y(baseline[i]));
        area.closePath();
        ctx.fillStyle = color;
        ctx.globalAlpha = 0.51;
        ctx.fill(area);
        ctx.globalAlpha = 1;
      }
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.7;
      ctx.stroke(top);
    }
    if (cursor != null) {
      const current = x(cursor);
      ctx.lineWidth = 1;
      ctx.strokeStyle = style.color;
      ctx.beginPath(); ctx.moveTo(current, rect.top); ctx.lineTo(current, rect.bottom); ctx.stroke();
      for (const line of layers) {
        const {y} = line.onRight ? rightScale : leftScale;
        ctx.fillStyle = line.color;
        ctx.beginPath(); ctx.arc(current, y(valueAt(times, line.values, cursor)), 3.4, 0, 2 * Math.PI); ctx.fill();
      }
    }
    ctx.restore();
  }

  function scrub(canvas, callback) {
    function point(event) {
      const info = layout.get(canvas);
      if (!info) return;
      const relative = event.clientX - canvas.getBoundingClientRect().left;
      const fraction = (relative - info.rect.left) / (info.rect.right - info.rect.left);
      callback(Math.max(0, Math.min(1, fraction)) * info.maxTime, null, event.type === "pointerdown");
    }
    canvas.addEventListener("pointerdown", point);
    canvas.addEventListener("pointermove", point);
    canvas.addEventListener("keydown", event => {
      const commands = {ArrowLeft: -1, ArrowRight: 1, Home: -Infinity, End: Infinity};
      if (!Object.hasOwn(commands, event.key) || !layout.has(canvas)) return;
      event.preventDefault();
      callback(null, commands[event.key]);
    });
  }

  function waterHistory(recipe, {tau, end}) {
    const times = [...new Set([...Array.from({length: 161}, (_, i) => i * end / 160),
      ...recipe.pours.flatMap(([a, b]) => [a, b]), end])].sort((a, b) => a - b);
    const pieces = BrewModel.segments(recipe);
    const history = times.map(time => BrewModel.waterAt(recipe, tau, time, pieces, end));
    const series = Object.fromEntries(Object.entries(colors).map(([key, color]) =>
      [key, {values: history.map(point => point[key]), color}]));
    return {times, series, pieces};
  }

  const peaks = [18, 55, 115];
  const heights = [.9, 1.1, 1.2];

  function dissolution(recipe, representative, pieces, peakTimes, peakHeights, mode) {
    const duringBrew = mode === "contact" || mode === "cumulative";
    const duration = duringBrew ? representative.end :
      Math.max(280, 2.4 * Math.max(...peakTimes), representative.end);
    const times = Array.from({length: 301}, (_, i) => duration * i / 300);
    const dt = times[1];
    const temperature = 1.3 ** ((recipe.temperature - 93) / 10);
    const meanDelay = 21.7 * (representative.diameter / 950) ** 2 / temperature;
    const scale = meanDelay / 1.55;
    const kernel = times.map((_, i) => {
      const x = (i + 0.5) * dt / scale;
      return x ** 0.55 * Math.exp(-x) / (0.888868 * scale);
    });
    if (mode === "kernel") return {times, series: [{values: kernel, color: colors.drained}]};
    const contact = duringBrew ? times.map(time => {
      const water = BrewModel.waterAt(recipe, representative.tau, time, pieces, representative.end);
      const wetting = Math.min(1, water.retained / (2 * recipe.dose));
      return wetting * (0.4 + 0.6 * water.mobile / (water.mobile + recipe.dose));
    }) : null;
    const series = peakTimes.map((peak, flavor) => {
      const shape = [2.1, 3.1, 4.8][flavor];
      const base = times.map(time => {
        const x = time * temperature / peak;
        return peakHeights[flavor] * x ** shape * Math.exp(shape * (1 - x));
      });
      const values = contact ? base.map((_, i) => {
        let sum = 0;
        for (let j = 0; j <= i; j++) sum += base[j] * contact[j] * kernel[i - j] * dt;
        return sum;
      }) : base;
      if (mode === "cumulative") {
        const dissolved = [0];
        for (let i = 1; i < values.length; i++) {
          dissolved.push(dissolved[i - 1] + (values[i - 1] + values[i]) * dt / 2);
        }
        return {values: dissolved, flavor};
      }
      return {values, flavor};
    });
    if (mode === "cumulative") {
      const fullBrew = series.reduce((total, line) => total + line.values[line.values.length - 1], 0);
      if (fullBrew > 0) {
        for (const line of series) line.values = line.values.map(amount => 100 * (amount / fullBrew));
      }
    }
    return {times, series};
  }

  return {plot, scrub, valueAt, formatTime, waterHistory, dissolution, peaks, heights};
})();
