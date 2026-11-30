"use strict";

const BrewRecipes = (() => {
  const text = value => String(value ?? "").trim();
  const empty = value => text(value) === "";

  class RecipeError extends Error {
    constructor(message, korean) {
      super(message);
      this.korean = korean;
    }
  }

  function number(value, label, { min = -Infinity, max = Infinity, optional = false, exclusive = false, korean = label } = {}) {
    if (optional && empty(value)) return null;
    const result = empty(value) ? NaN : Number(value);
    if (!Number.isFinite(result) || (exclusive ? result <= min : result < min) || result > max) {
      throw new RecipeError(`${label} needs a valid number in its stated range.`, `${korean} 항목에 허용 범위 내의 숫자를 입력하세요.`);
    }
    return result;
  }

  function seconds(value, optional = false) {
    if (optional && empty(value)) return null;
    const parts = text(value).split(":");
    if (parts.length === 1) return number(value, "Time", { min: 0, korean: "시간" });
    if (parts.length > 3 || !parts.every(part => /^\d+(\.\d+)?$/.test(part)) ||
        parts.slice(1).some(part => Number(part) >= 60)) {
      throw new RecipeError(`Invalid time “${value}”. Use seconds or m:ss.`, `“${value}”은 올바른 시간이 아닙니다. 초 또는 분:초 형식으로 입력하세요.`);
    }
    return parts.reduce((total, part) => total * 60 + Number(part), 0);
  }

  function parseSchedule(value) {
    if (empty(value)) return [];
    return text(value).split(/[,;\n]/).filter(token => token.trim()).map(token => {
      const separator = token.lastIndexOf(":");
      const timing = token.slice(0, separator).trim().split(/\s*[-–]\s*/);
      if (separator < 1 || timing.length > 2) {
        throw new RecipeError(`Invalid pour “${token.trim()}”. Use 30:70 or 30-44:70.`,
          `“${token.trim()}”의 붓기 형식이 올바르지 않습니다. 30:70 또는 30-44:70처럼 입력하세요.`);
      }
      return [timing[0], timing[1], token.slice(separator + 1)];
    });
  }

  function confidence(identity, value) {
    if (!identity && !empty(value) && Number(value) !== 0) {
      throw new RecipeError("Equipment confidence needs an equipment name.", "신뢰도를 입력하려면 장비 이름이 필요합니다.");
    }
    return identity ? (number(value, "Equipment confidence", { min: 0, max: 1, optional: true, korean: "장비 정보 신뢰도" }) ?? 1) : 0;
  }

  const TARGETS = Object.freeze({ standard: 1.25, "tea-like": 1.15, juicy: 1.35 });
  function targetFor(recipe, targets = TARGETS) {
    return recipe.targetOverride ?? targets[recipe.goal];
  }

  function bypassRange(value) {
    const entered = text(value);
    if (entered.toLowerCase() === "unknown") return null;
    const range = entered.match(/^(\d*\.?\d+)\s*[-–—~〜～]\s*(\d*\.?\d+)$/);
    if (range) {
      const low = number(range[1], "Bypass water (g)", { min: 0, korean: "바이패스 물 (g)" });
      const high = number(range[2], "Bypass water (g)", { min: low, korean: "바이패스 물 (g)" });
      return [low, high];
    }
    const grams = number(entered, "Bypass water (g)", { min: 0, optional: true, korean: "바이패스 물 (g)" }) ?? 0;
    return [grams, grams];
  }

  function recipe(row, pourRows = [], cumulative = false) {
    if (pourRows.length && !empty(row.pour_schedule)) {
      throw new RecipeError("Use either Pour schedule or the pours sheet for this recipe.", "푸어링 일정 입력란과 pours 시트 중 하나만 사용하세요.");
    }
    const raw = pourRows.length ? pourRows : parseSchedule(row.pour_schedule);
    const pours = raw.map(([start, end, mass]) => [
      seconds(start), seconds(end, true), number(mass, "Pour water", { min: 0, exclusive: true, korean: "붓는 물의 양" })
    ]).sort((a, b) => a[0] - b[0]);
    if (!pours.length) throw new RecipeError("Enter at least one pour.", "붓기 단계를 한 개 이상 입력하세요.");
    const origin = pours[0][0];
    let previousMass = 0;
    let imputed = 0;
    for (let i = 0; i < pours.length; i++) {
      const [start, end, mass] = pours[i];
      const added = cumulative ? mass - previousMass : mass;
      previousMass = mass;
      const next = pours[i + 1]?.[0] ?? Infinity;
      const finish = end ?? Math.min(start + added / 5, next);
      if (added <= 0 || finish <= start || finish > next + 1e-9) {
        throw new RecipeError("Pours need increasing start times, positive added mass and no overlap.",
          "붓기 시작 시각은 순서대로 입력하세요. 각 단계의 물 양은 0보다 커야 하고 붓는 시간이 서로 겹치면 안 됩니다.");
      }
      if (end == null) imputed++;
      pours[i] = [start - origin, finish - origin, added];
    }

    const dose = number(row.dose_g, "Coffee dose", { min: 0, exclusive: true, korean: "커피 사용량" });
    const temperature = number(row.water_temp_c, "Water temperature", { min: 0, max: 100, exclusive: true, korean: "물 온도" });
    const age = number(row.degassing_days, "Days off roast", { min: 0, korean: "로스팅 후 경과일" });
    const water = pours.reduce((sum, pour) => sum + pour[2], 0);
    if (!Number.isFinite(water) || water <= 2 * dose + 1) {
      throw new RecipeError("Increase the water to exceed the model’s retained water plus 1 g.",
        "총 물 양이 모델에서 커피가 머금는 물의 양에 1 g을 더한 값보다 커야 합니다.");
    }
    const dripper = text(row.dripper);
    if (!dripper) throw new RecipeError("Enter a dripper model.", "드리퍼 모델을 입력하세요.");
    const grind = text(row.grind_um).replace(/(?:µm|μm|um)/gi, "")
      .match(/^\s*(\d+(?:\.\d+)?)\s*(?:[~〜～–—-]\s*(\d+(?:\.\d+)?))?\s*$/);
    const low = number(row.grind_min_um, "Minimum grind", { min: 0, exclusive: true, optional: true, korean: "최소 분쇄 입자 크기" });
    const high = number(row.grind_max_um, "Maximum grind", { min: 0, exclusive: true, optional: true, korean: "최대 분쇄 입자 크기" });
    const grindLow = low ?? high ?? Number(grind?.[1]);
    const grindHigh = high ?? low ?? Number(grind?.[2] ?? grind?.[1]);
    if (!(grindLow > 0 && grindHigh >= grindLow && Number.isFinite(grindHigh))) {
      throw new RecipeError("Enter a positive grind size in µm and put the lower value first.",
        "분쇄 입자 크기는 µm 단위의 양수로 입력하고 범위를 입력할 때는 작은 값을 먼저 쓰세요.");
    }

    const exact = seconds(row.brew_end_s, true);
    const endMin = seconds(row.brew_end_min_s, true);
    const endMax = seconds(row.brew_end_max_s, true);
    if (exact != null && (endMin != null || endMax != null)) {
      throw new RecipeError("Enter either an exact drawdown or a drawdown range.", "물 빠짐 완료 시간은 단일 값과 범위 중 하나만 입력하세요.");
    }
    const bounds = [exact ?? endMin ?? endMax, exact ?? endMax ?? endMin];
    const endpoint = bounds[0] == null ? null : bounds.map(value => value - origin);
    if (endpoint && (endpoint[0] < pours[pours.length - 1][1] - 1e-9 || endpoint[0] > endpoint[1])) {
      throw new RecipeError("Drawdown must follow the final pour, with the lower bound first.",
        "물 빠짐 완료 시간은 마지막 붓기가 끝난 이후여야 합니다. 범위는 빠른 시각을 먼저 입력하세요.");
    }

    const basis = text(row.agtron_basis).toLowerCase() || "unknown";
    const scale = text(row.agtron_scale).toLowerCase() || "unknown";
    if (!["whole", "ground", "unknown"].includes(basis) || !["gourmet", "commercial", "unknown"].includes(scale)) {
      throw new RecipeError("Use whole, ground or unknown for Agtron basis, and gourmet, commercial or unknown for its scale.",
        "Agtron 측정 대상은 whole, ground, unknown 중에서, 척도는 gourmet, commercial, unknown 중에서 선택하세요.");
    }
    const agtron = {
      whole: number(row.agtron_whole, "Whole-bean Agtron", { min: 0, max: 150, optional: true, korean: "통원두 Agtron" }),
      ground: number(row.agtron_ground, "Ground Agtron", { min: 0, max: 150, optional: true, korean: "분쇄 원두 Agtron" }),
      unspecified: number(row.agtron, "Agtron", { min: 0, max: 150, optional: true })
    };
    if (agtron.unspecified != null && basis !== "unknown") {
      if (agtron[basis] != null && agtron[basis] !== agtron.unspecified) {
        throw new RecipeError("Conflicting Agtron values.", "같은 측정 대상에 서로 다른 Agtron 값이 입력되었습니다.");
      }
      agtron[basis] = agtron.unspecified;
      agtron.unspecified = null;
    }
    if (agtron.unspecified != null && (agtron.whole != null || agtron.ground != null)) {
      throw new RecipeError("Identify the basis of Agtron when supplying a second reading.", "Agtron 값을 두 개 입력할 때는 각각의 측정 대상을 지정하세요.");
    }

    const goal = text(row.brew_goal).toLowerCase().replace(/\s+/g, "-") || "standard";
    if (!Object.hasOwn(TARGETS, goal)) {
      throw new RecipeError("Brew goal must be standard, tea-like or juicy.", "추출 목표는 standard, tea-like, juicy 중에서 입력하세요.");
    }
    const paper = text(row.filter);
    const grinder = text(row.grinder);
    return {
      id: text(row.recipe_id) || "Custom recipe", dripper, dose, temperature, age, water, grindLow, grindHigh,
      pours, imputed, endpoint, grinder, agtron, scale, goal,
      filter: paper, filterConfidence: confidence(paper, row.filter_confidence),
      grinderConfidence: confidence(grinder, row.grinder_confidence),
      roastery: text(row.roastery), bean: text(row.bean_id), water_name: text(row.water_name),
      targetOverride: number(row.target_tds_pct, "TDS target (%)", { min: 0, max: 5, exclusive: true, optional: true, korean: "목표 TDS (%)" }),
      tds: number(row.tds_pct, "Measured TDS (%)", { min: 0, max: 99.99, exclusive: true, optional: true, korean: "측정 TDS (%)" }),
      tdsSD: number(row.tds_sd_pct, "TDS measurement SD", { min: 0, exclusive: true, optional: true, korean: "TDS 측정 표준편차" }),
      bypassRange: bypassRange(row.bypass_water_g),
      beverage: number(row.beverage_g, "Measured beverage mass", { min: 0, max: water + dose, exclusive: true, optional: true, korean: "실제 추출액 무게" })
    };
  }

  function fromTables(rows, pourRows) {
    const groups = new Map();
    for (const row of rows) {
      const id = text(row.recipe_id);
      if (!id || groups.has(id)) throw new Error("Each recipe needs a unique recipe_id.");
      groups.set(id, []);
    }
    for (const row of pourRows) {
      const id = text(row.recipe_id);
      if (!groups.has(id)) throw new Error(`Pour refers to unknown recipe “${id || "(blank)"}”.`);
      groups.get(id).push(row);
    }
    if (!rows.length) throw new Error("Add at least one recipe before fitting the model.");
    return rows.map(row => {
      const items = groups.get(text(row.recipe_id));
      const hasIncremental = items.every(pour => !empty(pour.water_g));
      const hasCumulative = items.every(pour => !empty(pour.water_cumulative_g));
      if (!hasIncremental && !hasCumulative) {
        throw new Error(`${row.recipe_id}: Use the same water column for all pours in one recipe.`);
      }
      const column = hasIncremental ? "water_g" : "water_cumulative_g";
      try {
        return recipe(row, items.map(pour => [pour.start_s, pour.end_s, pour[column]]), !hasIncremental);
      } catch (error) {
        throw new Error(`${row.recipe_id}: ${error.message}`);
      }
    });
  }

  return { recipe, fromTables, targetFor, TARGETS, number };
})();
