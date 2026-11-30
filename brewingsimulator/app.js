"use strict";

(() => {
  const byId = id => document.getElementById(id);
  const root = document.querySelector(".brewing");
  const form = byId("recipe-form");
  const modelError = byId("model-error");
  let language = "en";
  const t = (english, korean) => language === "ko" ? korean : english;

  function setupLanguage(onChange) {
    const button = byId("brew-language");
    const title = document.title;
    const elements = [root, ...root.querySelectorAll("[data-ko], [data-ko-label], [data-ko-title]")];
    const translations = [];
    for (const [marker, target] of [["data-ko", null], ["data-ko-label", "aria-label"], ["data-ko-title", "title"]]) {
      for (const element of elements) {
        if (!element.hasAttribute(marker)) continue;
        translations.push({element, target, english: target ? element.getAttribute(target) : element.textContent,
          korean: element.getAttribute(marker)});
      }
    }
    button.hidden = false;
    button.addEventListener("click", () => {
      language = language === "en" ? "ko" : "en";
      root.lang = language;
      document.title = t(title, title.replace("Brewing Simulator", "커피 추출 시뮬레이터"));
      button.setAttribute("aria-pressed", String(language === "ko"));
      for (const {element, target, english, korean} of translations) {
        if (target) element.setAttribute(target, t(english, korean));
        else element.textContent = t(english, korean);
      }
      onChange?.();
    });
  }

  if (typeof BREW_POSTERIOR === "undefined" || BREW_POSTERIOR.version !== 1) {
    modelError.hidden = false;
    setupLanguage();
    return;
  }

  const posterior = BREW_POSTERIOR;
  const {formatTime} = BrewCharts;
  const brewCharts = ["water", "flavor"];
  const diagnosticCharts = ["intrinsic", "kernel"];
  const charts = [...brewCharts, ...diagnosticCharts];
  const canvases = Object.fromEntries(charts.map(key => [key, byId(key + "-chart")]));
  const waterChecks = [...root.querySelectorAll("[data-water]")];
  const flavorButtons = [...root.querySelectorAll("[data-flavor]")];
  const targetReadouts = [...root.querySelectorAll("[data-tds-target]")];
  const curveType = byId("curve-type");
  const curveSettings = byId("curve-settings");
  const clearWaterTime = byId("clear-water-time");
  const {END_POOL} = BrewModel.constants;
  const flavorPeaks = [...BrewCharts.peaks];
  const flavorHeights = [...BrewCharts.heights];
  const flavorColors = ["--brew-acid", "--brew-sweet", "--brew-bitter"];
  let view, frame, recipeProblem;

  const percent = (value, digits = 2) => value.toFixed(digits) + "%";
  const isPressed = button => button.getAttribute("aria-pressed") === "true";
  const plot = (key, options) => BrewCharts.plot(canvases[key], {
    ...options, timeLabel: t("Elapsed time (min:sec)", "경과 시간 (분:초)")
  });

  function renderSummary({samples, ess}, recipe) {
    const median = key => BrewModel.interval(samples.map(sample => sample[key]))[1];
    const tds = median("tds");
    const ey = median("ey");
    const beverage = median("beverage");
    const [lowBypass, highBypass] = recipe.bypassRange ?? [0, 0];
    const bypass = (lowBypass + highBypass) / 2;
    const servedTds = bypass > 0 ? BrewModel.interval(samples.map(sample =>
      sample.tds * sample.beverage / (sample.beverage + bypass)))[1] : tds;
    byId("tds").textContent = percent(tds);
    byId("served-tds").textContent = t("After bypass ", "바이패스 후 ") + percent(servedTds);
    byId("served-tds").hidden = bypass === 0;
    byId("ey").textContent = percent(ey, 1);
    byId("end").textContent = formatTime(median("end"));

    const brew = {...view.representative, tds, beverage};
    for (const readout of targetReadouts) {
      const target = Number(readout.dataset.tdsTarget);
      let action = t("At target", "목표 도달");
      if (percent(tds) !== percent(target)) {
        if (tds > target) {
          const amount = (beverage * (tds / target - 1)).toFixed(1);
          action = t(`${amount} g bypass`, `바이패스 ${amount} g`);
        } else {
          const cut = BrewModel.cutTimeForTds(recipe, brew, target);
          action = cut == null ? t("Brew stronger", "더 진하게 추출") : t("Cut ≈", "추출 중단 ≈") + formatTime(cut);
        }
      }
      readout.textContent = percent(target) + " · " + action;
    }
    byId("recipe-ratio").textContent = "1:" + (recipe.water / recipe.dose).toFixed(1) + " · " + recipe.water.toFixed(0) + " g";

    const scores = BrewModel.sensory(servedTds, ey);
    for (let i = 0; i < 3; i++) {
      byId("sensory-" + i).textContent = scores ? Math.round(scores[i]) : "—";
    }
    const {diagnostics: d} = posterior;
    const notes = [
      t("Unspecified pour finishes use 5 g/s, capped at the start of the next pour.",
        "붓기 종료 시각을 생략하면 5 g/s로 계산하되 다음 붓기 시작 전에 끝나는 것으로 봅니다."),
      t("The TDS targets use the brew before bypass. Each suggested amount is the total water to add to the cup.",
        "목표 TDS는 바이패스 전 추출액을 기준으로 계산합니다. 표시된 양은 컵에 추가할 물의 총량입니다."),
      t("Cut times estimate when to stop collecting. They assume each gram of outflow extracts less as the grounds are depleted.",
        "중단 시간은 추출액을 받는 것을 멈출 시점의 추정값입니다. 추출이 진행될수록 흘러나오는 물 1 g당 녹아 나오는 성분이 줄어든다고 가정합니다."),
      t("Sensory scores estimate perceived intensity from served TDS and extraction yield. Use them to compare recipes for the same coffee.",
        "향미 점수는 마실 때의 TDS와 추출 수율을 바탕으로 맛의 강도를 추정합니다. 같은 원두의 레시피를 비교할 때 활용하세요."),
      t("Flavor curves use assumed peak times and strengths. Water contact and a grind-dependent delay shape the release during brewing. The dissolved percentages describe release from the grounds.",
        "향미 곡선은 용출이 가장 활발한 시점과 강도를 가정합니다. 추출 중 물과의 접촉 및 분쇄 크기에 따른 지연을 반영하며, 백분율은 원두에서 녹아 나온 양의 비율을 나타냅니다.")
    ];
    if (!scores) notes.push(t("Scores are available at 1.00–1.50% served TDS and 16–24% extraction yield.",
      "마실 때의 TDS가 1.00–1.50%, 추출 수율이 16–24%일 때 점수를 표시합니다."));
    if (!d.measured && d.assumed) notes.push(t("Extraction is calibrated from assumed TDS labels and priors.",
      "추출 모델은 가정한 TDS 값과 사전분포를 이용해 보정했습니다."));
    if (d.missingBypass) notes.push(t(`TDS calibration omitted ${d.missingBypass} recipes with unknown bypass amounts.`,
      `TDS 보정에서 바이패스 양을 알 수 없는 레시피 ${d.missingBypass}개를 제외했습니다.`));
    if (d.skipped) notes.push(t(`${d.skipped} assumed TDS labels fell outside the model’s yield range.`,
      `가정한 TDS 값 ${d.skipped}개에 해당하는 추출 수율이 모델 범위를 벗어났습니다.`));
    if (!d.endpoints) notes.push(t("Hydraulics use the prior.", "물 흐름 모델은 사전분포를 사용합니다."));
    if (!d.measured && !d.assumed) notes.push(t("Extraction uses the prior.", "추출 모델은 사전분포를 사용합니다."));
    if (d.rhat > 1.05) notes.push(t("Calibration split R̂ exceeds 1.05.", "모델 보정의 분할 R̂ 값이 1.05를 초과합니다."));
    if (recipe.endpoint) notes.push(t("Observed drawdown conditions the prediction.", "실제로 측정한 물 빠짐 시간을 예측에 반영합니다."));
    if (ess < samples.length * .1) notes.push(t("Drawdown conditioning has a low effective sample size.",
      "입력한 물 빠짐 시간을 반영한 뒤 유효 표본 크기가 작습니다."));
    if (d.boundary > .01 || samples.filter(sample => sample.gridBoundary).length / samples.length > .01) {
      notes.push(t("Some drainage draws reach the model grid boundary.", "일부 물 빠짐 예측값이 모델의 계산 범위 경계에 도달했습니다."));
    }
    const waterName = recipe.water_name.toLowerCase();
    if (waterName && !posterior.h.names.includes("water_name:" + waterName)) {
      notes.push(t("This water name uses the prior for unfamiliar water.", "등록되지 않은 물이므로 사전분포를 사용합니다."));
    }
    byId("model-notes").replaceChildren(...notes.map(note => {
      const li = document.createElement("li");
      li.textContent = note;
      return li;
    }));
  }

  function renderWater() {
    if (!view) return;
    const {recipe, representative, water} = view;
    const enabled = waterChecks.filter(check => check.checked);
    const cup = enabled.some(check => check.dataset.water === "drained");
    const split = cup && enabled.length > 1;
    const cupUnit = t("Cup water (g)", "컵에 모인 물 (g)");
    const rightAxis = split ? {label: cupUnit, color: water.series.drained.color} : null;
    const series = enabled.map(({dataset: {water: key}}) =>
      ({...water.series[key], onRight: split && key === "drained"}));
    const unit = cup && !split ? cupUnit : t("Dripper water (g)", "드리퍼 속 물 (g)");
    const cursor = view.cursors.brew ?? view.pin;
    const freeWater = enabled.some(check => check.dataset.water === "mobile");
    clearWaterTime.hidden = view.pin == null;
    plot("water", {times: water.times, series, unit, rightAxis,
      pours: recipe.pours, cursor: enabled.length ? cursor : null, reference: freeWater ? END_POOL : null});
    const readout = byId("water-readout");
    if (!enabled.length) {
      readout.textContent = t("Select a water curve.", "표시할 물의 양 곡선을 선택하세요.");
      return;
    }
    if (cursor == null) {
      readout.textContent = freeWater ? t(`Click to pin a time. The dashed line marks ${END_POOL} g of free water.`,
        `그래프를 클릭하면 시점이 고정됩니다. 점선은 드리퍼에 고인 물 ${END_POOL} g을 나타냅니다.`) :
        t("Click the graph to pin a time.", "그래프를 클릭하면 시점이 고정됩니다.");
      return;
    }
    const point = BrewModel.waterAt(recipe, representative.tau, cursor, water.pieces, representative.end);
    const values = enabled.map(check => check.labels[0].textContent.trim() + " " + point[check.dataset.water].toFixed(1) + " g");
    const time = view.pin === cursor ? t("Pinned ", "고정 ") + formatTime(cursor) + " (" + Math.round(cursor) + t(" s)", "초)") : formatTime(cursor);
    readout.textContent = [time, ...values, t("Outflow ≈ ", "유출 속도 ≈ ") + point.flow.toFixed(1) + " g/s"].join(" · ");
  }

  function visibleFlavorLines(series) {
    const style = getComputedStyle(root);
    return series.filter(line => isPressed(flavorButtons[line.flavor]))
      .map(line => ({...line, color: style.getPropertyValue(flavorColors[line.flavor]).trim()}));
  }

  function flavorReadout(key, times, lines, cursor, cumulative = false) {
    const readout = byId(key + "-readout");
    if (cursor == null) {
      readout.textContent = "";
      return;
    }
    const values = lines.map(line => {
      const value = BrewCharts.valueAt(times, line.values, cursor);
      const name = flavorButtons[line.flavor]?.textContent ?? t("Delay density", "지연 확률밀도");
      return name + " " + (cumulative ? percent(value, 1) : value.toFixed(3));
    });
    readout.textContent = [formatTime(cursor), ...values].join(" · ");
  }

  function renderFlavor() {
    if (!view) return;
    const mode = curveType.value;
    const cumulative = mode === "cumulative";
    view.flavor ??= BrewCharts.dissolution(view.recipe, view.representative, view.water.pieces, flavorPeaks, flavorHeights, mode);
    const {times, series} = view.flavor;
    const lines = visibleFlavorLines(series);
    const cursor = view.cursors.brew ?? view.pin;
    byId("flavor-total").hidden = !cumulative;
    plot("flavor", {times, series: lines, unit: cumulative ? t("Dissolved (%)", "용출량 (%)") : t("Relative rate", "상대 용출 속도"),
      maxY: cumulative ? 100 : undefined, stacked: cumulative, pours: view.recipe.pours, cursor});
    flavorReadout("flavor", times, lines, cursor, cumulative);
  }

  function renderDiagnostic(key) {
    if (!view || !curveSettings.open) return;
    view[key] ??= BrewCharts.dissolution(view.recipe, view.representative, view.water.pieces, flavorPeaks, flavorHeights, key);
    const {times, series} = view[key];
    const kernel = key === "kernel";
    const lines = kernel ? series : visibleFlavorLines(series);
    const cursor = view.cursors[key];
    plot(key, {times, series: lines, unit: kernel ? t("Density (1/s)", "확률밀도 (1/s)") : t("Relative rate", "상대 용출 속도"), cursor});
    flavorReadout(key, times, lines, cursor);
  }

  function renderBrew() {
    renderWater();
    renderFlavor();
  }

  function renderCharts() {
    renderBrew();
    diagnosticCharts.forEach(renderDiagnostic);
  }

  function update() {
    frame = null;
    try {
      const recipe = BrewRecipes.recipe(Object.fromEntries(new FormData(form)), [], byId("cumulative").checked);
      const prediction = BrewModel.predict(posterior, recipe);
      const {samples} = prediction;
      const medianTau = BrewModel.interval(samples.map(sample => sample.tau))[1];
      const representative = samples.reduce((best, sample) =>
        Math.abs(sample.tau - medianTau) < Math.abs(best.tau - medianTau) ? sample : best);
      const pin = view?.pin == null ? null : Math.min(view.pin, representative.end);
      view = {recipe, prediction, representative, water: BrewCharts.waterHistory(recipe, representative), cursors: {}, pin};
      renderSummary(prediction, recipe);
      renderCharts();
      recipeProblem = null;
    } catch (problem) {
      recipeProblem = problem;
    }
    renderRecipeError();
  }

  function renderRecipeError() {
    const error = byId("recipe-error");
    error.hidden = !recipeProblem;
    if (recipeProblem) error.textContent = t(recipeProblem.message, recipeProblem.korean ?? "레시피를 계산할 수 없습니다.");
  }

  function syncControls() {
    for (const toggle of form.querySelectorAll("[data-enable]")) byId(toggle.dataset.enable).disabled = !toggle.checked;
    for (const name of ["filter", "grinder"]) {
      byId(name + "-confidence").disabled = !form.elements.namedItem(name).value.trim();
    }
    for (const output of form.querySelectorAll("output[for]")) {
      const input = byId(output.getAttribute("for"));
      const value = output.dataset.format === "time" ? formatTime(input.value) : input.value + (output.dataset.unit ?? "");
      output.value = input.disabled ? "—" : value;
      if (!input.disabled) input.setAttribute("aria-valuetext", output.value);
    }
    if (frame == null) frame = requestAnimationFrame(update);
  }

  form.addEventListener("input", syncControls);
  form.addEventListener("submit", event => event.preventDefault());

  function pinWaterTime(time) {
    view.pin = Math.min(Math.round(time), view.representative.end);
    view.cursors.brew = view.pin;
    renderBrew();
  }

  function clearPin() {
    if (!view) return;
    view.pin = null;
    delete view.cursors.brew;
    renderBrew();
  }

  clearWaterTime.addEventListener("click", clearPin);
  canvases.water.addEventListener("keydown", event => {
    if (!view) return;
    if (event.key === "Enter" && view.cursors.brew != null) {
      event.preventDefault();
      pinWaterTime(view.cursors.brew);
    } else if (event.key === "Escape") {
      event.preventDefault();
      clearPin();
    }
  });

  for (const key of charts) {
    const canvas = canvases[key];
    const duringBrew = brewCharts.includes(key);
    const position = duringBrew ? "brew" : key;
    const render = duringBrew ? renderBrew : () => renderDiagnostic(key);
    BrewCharts.scrub(canvas, (time, direction, pointerDown) => {
      if (!view?.[key]) return;
      if (key === "water" && pointerDown) {
        pinWaterTime(time);
        return;
      }
      const times = view[key].times;
      const max = times[times.length - 1];
      const step = duringBrew ? 1 : max / 100;
      const current = view.cursors[position] ?? (duringBrew ? view.pin : null) ?? 0;
      view.cursors[position] = Math.max(0, Math.min(max, time ?? current + direction * step));
      render();
    });
    canvas.addEventListener("pointerleave", event => {
      if (!view || event.pointerType === "touch") return;
      delete view.cursors[position];
      render();
    });
  }

  for (const check of waterChecks) check.addEventListener("change", renderWater);
  for (const button of flavorButtons) {
    button.addEventListener("click", () => {
      const pressed = isPressed(button);
      if (pressed && flavorButtons.filter(isPressed).length === 1) return;
      button.setAttribute("aria-pressed", String(!pressed));
      renderFlavor();
      renderDiagnostic("intrinsic");
    });
  }

  function updateFlavorSettings() {
    if (!view) return;
    view.flavor = null;
    for (const key of diagnosticCharts) view[key] = null;
    renderFlavor();
    diagnosticCharts.forEach(renderDiagnostic);
  }
  curveType.addEventListener("change", () => {
    if (!view) return;
    view.flavor = null;
    renderFlavor();
  });
  curveSettings.addEventListener("toggle", () => {
    if (curveSettings.open) diagnosticCharts.forEach(renderDiagnostic);
  });

  for (const [kind, label, korean, values, min, max, step] of [
    ["peak", "peak time", "최대 용출 시점", flavorPeaks, 1, 240, 1], ["height", "height", "최대 강도", flavorHeights, .1, 3, .1]
  ]) {
    values.forEach((value, i) => {
      const field = document.createElement("label");
      const caption = document.createElement("span");
      caption.textContent = `${flavorButtons[i].textContent} ${label} `;
      caption.dataset.ko = `${flavorButtons[i].dataset.ko} ${korean} `;
      const input = document.createElement("input");
      const output = document.createElement("output");
      const id = "flavor-" + kind + "-" + i;
      Object.assign(input, {id, type: "range", min, max, step, value});
      output.setAttribute("for", id);
      const refresh = () => {
        output.value = values === flavorPeaks ? formatTime(input.value) : input.value;
        input.setAttribute("aria-valuetext", output.value);
      };
      refresh();
      input.addEventListener("input", () => {
        values[i] = Number(input.value);
        refresh();
        updateFlavorSettings();
      });
      field.append(caption, output, input);
      byId("flavor-controls").append(field);
    });
  }

  for (const [id, group] of [["drippers", "dripper"], ["filters", "filter"], ["waters", "water_name"], ["grinders", "grinder"]]) {
    const prefix = group + ":";
    const names = posterior.h.names.filter(name => name.startsWith(prefix));
    byId(id).replaceChildren(...names.map(name => new Option(name.slice(prefix.length))));
  }
  setupLanguage(() => {
    if (view) {
      renderSummary(view.prediction, view.recipe);
      renderCharts();
    }
    renderRecipeError();
  });
  new ResizeObserver(renderCharts).observe(byId("water-chart"));
  new MutationObserver(renderCharts).observe(document.documentElement, {attributes: true, attributeFilter: ["data-theme"]});
  syncControls();
})();
