"use strict";

// Browser port of coffee_model.py from coffee_simulator_v3.zip.
const BrewModel = (() => {
  const RETENTION = 2;
  const END_POOL = 1;
  const END_SD = 8;
  const HYDRAULIC_SD = 0.35;
  const EXTRACTION_SD = 0.20;
  const MAX_YIELD = 0.40;
  const TAU_NODES = 101;
  const LOG_TAU = Array.from({length: TAU_NODES}, (_, i) =>
    Math.log(0.5) + i * Math.log(300 / 0.5) / (TAU_NODES - 1));
  const TAU = LOG_TAU.map(Math.exp);
  const GROUPS = {
    dripper: [0.40, 0.32], filter: [0.30, 0.22], grinder: [0.25, 0.25],
    roastery: [0.22, 0.22], bean: [0.22, 0.32], water_name: [0.08, 0.28], dripper_filter: [0.18, 0.15]
  };
  const H_NAMES = ["intercept", "log_grind", "log_dose", "temperature", "log_age"];
  const E_NAMES = [...H_NAMES, "log_ratio", "exposure", "peak_pool", "bloom_ratio", "bloom_pause", "pour_rate", "pour_count"];
  const H_MEAN = [Math.log(18), -0.35, 0.25, -0.08, 0];
  const E_MEAN = [0, -0.20, 0, 0.15, 0, 0.10, 0.20, 0, 0, 0, 0, 0];
  const H_SD = [0.65, 0.55, 0.50, 0.35, 0.35];
  const E_SD = [0.60, 0.40, 0.30, 0.30, 0.25, 0.35, 0.40, 0.30, 0.25, 0.25, 0.25, 0.25];

  function rng(seed) {
    let saved;
    function uniform() {
      let x = seed = (seed + 0x6D2B79F5) | 0;
      x = Math.imul(x ^ x >>> 15, x | 1);
      x ^= x + Math.imul(x ^ x >>> 7, x | 61);
      return ((x ^ x >>> 14) >>> 0) / 4294967296;
    }
    function normal() {
      if (saved !== undefined) {
        const value = saved;
        saved = undefined;
        return value;
      }
      const radius = Math.sqrt(-2 * Math.log(1 - uniform()));
      const angle = 2 * Math.PI * uniform();
      saved = radius * Math.sin(angle);
      return radius * Math.cos(angle);
    }
    return {uniform, normal};
  }

  function segments(recipe) {
    const pieces = [];
    let remaining = RETENTION * recipe.dose;
    let last = 0;
    for (const [start, end, mass] of recipe.pours) {
      if (start > last) pieces.push([last, start, 0, 0]);
      const rate = mass / (end - start);
      const absorbed = Math.min(remaining, mass);
      const wetEnd = start + absorbed / rate;
      if (absorbed > 0) pieces.push([start, wetEnd, 0, rate]);
      if (wetEnd < end - 1e-10) pieces.push([wetEnd, end, rate, 0]);
      remaining -= absorbed;
      last = end;
    }
    return pieces;
  }

  function reservoir(pool, tau, duration, inflow) {
    return Math.max(pool + (inflow * tau - pool) * -Math.expm1(-duration / tau), 0);
  }

  function hydraulics(recipe, tau, pieces = segments(recipe)) {
    let pool = 0, exposure = 0, peak = 0;
    function step(duration, inflow) {
      const next = reservoir(pool, tau, duration, inflow);
      const area = duration - recipe.dose / (recipe.dose + inflow * tau) *
        (duration + tau * Math.log((recipe.dose + next) / (recipe.dose + pool)));
      exposure += Math.min(duration, Math.max(0, area));
      pool = next;
      peak = Math.max(peak, pool);
    }
    for (const [start, end, inflow] of pieces) step(end - start, inflow);
    const tail = tau * Math.max(0, Math.log(Math.max(pool, 1e-100) / END_POOL));
    step(tail, 0);
    return {end: recipe.pours[recipe.pours.length - 1][1] + tail, exposure, peak, pool};
  }

  function waterAt(recipe, tau, time, pieces = segments(recipe), end = hydraulics(recipe, tau, pieces).end) {
    const limit = Math.min(time, end);
    let mobile = 0, retained = 0, poured = 0;
    for (const [start, finish, inflow, absorbed] of pieces) {
      if (start >= limit) break;
      const duration = Math.min(limit, finish) - start;
      mobile = reservoir(mobile, tau, duration, inflow);
      retained += absorbed * duration;
      poured += (inflow + absorbed) * duration;
    }
    const finalPour = pieces[pieces.length - 1][1];
    if (limit > finalPour) mobile = reservoir(mobile, tau, limit - finalPour, 0);
    return {mobile, retained, poured, drained: Math.max(0, poured - retained - mobile),
      flow: time <= end ? mobile / tau : 0};
  }

  function cutTimeForTds(recipe, {tau, end, tds, beverage}, target) {
    if (!(tds > 0 && tds < target && target < 100 && beverage > 0)) return null;
    const pieces = segments(recipe);
    const collected = time => waterAt(recipe, tau, time, pieces, end).drained;
    const fullWater = collected(end);
    if (!(fullWater > 0)) return null;

    // Assume the solids released per gram of outflow decline with the remaining
    // extractable mass. Anchor the integrated curve at the full-brew TDS.
    const fullSolids = beverage * tds / 100;
    if (!(fullSolids > 0)) return null;
    const solidsFraction = Math.min(fullSolids / (recipe.dose * MAX_YIELD), 1 - Number.EPSILON);
    const logRemaining = Math.log1p(-solidsFraction);
    const fullRatio = fullSolids / (beverage - fullSolids);
    function strength(fraction) {
      const decay = fraction > 0 ? -Math.expm1(logRemaining * fraction) / fraction : -logRemaining;
      const ratio = fullRatio * decay / solidsFraction;
      return 100 * ratio / (1 + ratio);
    }
    if (target >= strength(0)) return null;

    let low = 0, high = end;
    for (let i = 0; i < 36; i++) {
      const time = (low + high) / 2;
      if (strength(collected(time) / fullWater) > target) low = time;
      else high = time;
    }
    return (low + high) / 2;
  }

  function category(recipe, group, grinder = true, paper = true) {
    if ((group === "grinder" && !grinder) || (group === "filter" && !paper)) return "";
    if (group === "dripper_filter") {
      return paper && recipe.filter ? `${recipe.dripper} | ${recipe.filter}`.toLowerCase() : "";
    }
    return recipe[group].toLowerCase();
  }

  function features(recipes) {
    const extras = new Map();
    for (const recipe of recipes) {
      for (const [basis, reading] of Object.entries(recipe.agtron)) {
        if (reading != null) extras.set(`agtron:${recipe.scale}:${basis}`, [0.22, 0.30]);
      }
      for (const [group, sd] of Object.entries(GROUPS)) {
        const value = category(recipe, group);
        if (value) extras.set(`${group}:${value}`, sd);
      }
      const grinder = category(recipe, "grinder");
      if (grinder) extras.set(`grind_slope:${grinder}`, [0.22, 0.22]);
    }
    const names = [...extras.keys()].sort();
    function spec(basic, mean, sd, side) {
      const namesAll = [...basic, ...names];
      return {
        names: namesAll, index: new Map(namesAll.map((name, i) => [name, i])),
        mean: [...mean, ...names.map(() => 0)],
        sd: [...sd, ...names.map(name => extras.get(name)[side])]
      };
    }
    return {h: spec(H_NAMES, H_MEAN, H_SD, 0), e: spec(E_NAMES, E_MEAN, E_SD, 1)};
  }

  function featureState(recipe, diameter, useGrinder, usePaper, specs) {
    const grind = Math.log(diameter / 950) / 0.25;
    const base = [1, grind, Math.log(recipe.dose / 15) / 0.25,
      (recipe.temperature - 93) / 5, Math.log((recipe.age + 1) / 11)];
    const extra = [];
    for (const [basis, reading] of Object.entries(recipe.agtron)) {
      if (reading != null) extra.push([`agtron:${recipe.scale}:${basis}`, (reading - 65) / 15]);
    }
    for (const group of Object.keys(GROUPS)) {
      const value = category(recipe, group, useGrinder, usePaper);
      if (value) extra.push([`${group}:${value}`, 1]);
    }
    const grinder = category(recipe, "grinder", useGrinder, usePaper);
    if (grinder) extra.push([`grind_slope:${grinder}`, grind]);
    function rowFor(values, spec) {
      const basic = values.map((value, i) => [i, value]);
      const terms = extra.map(([name, value]) => [spec.index.get(name), value]);
      terms.sort((a, b) => a[0] - b[0]);
      return basic.concat(terms);
    }
    const pause = recipe.pours.length > 1 ? recipe.pours[1][0] - recipe.pours[0][1] : 0;
    const duration = recipe.pours.reduce((sum, [start, end]) => sum + end - start, 0);
    return {
      h: rowFor(base, specs.h),
      e(water) {
        const values = [...base, Math.log(recipe.water / recipe.dose / 16) / 0.25,
          Math.log1p(water.exposure / 40) - Math.log(2), Math.log1p(water.peak / recipe.dose) - Math.log(3),
          Math.log(recipe.pours[0][2] / recipe.dose / 3), Math.log1p(pause / 20) - Math.log(2),
          Math.log(recipe.water / duration / 5), Math.log(recipe.pours.length / 3)];
        return rowFor(values, specs.e);
      }
    };
  }

  // Log Gaussian upper tail for x >= 0, using a scaled erfc approximation.
  function logTail(x) {
    const z = x / Math.SQRT2;
    const t = 1 / (1 + 0.5 * z);
    const coefficients = [1.00002368, 0.37409196, 0.09678418, -0.18628806,
      0.27886807, -1.13520398, 1.48851587, -0.82215223, 0.17087277];
    const polynomial = coefficients.reduceRight((sum, coefficient) => t * (sum + coefficient), 0);
    return Math.log(t / 2) - z * z - 1.26551223 + polynomial;
  }

  function endpointWeight(endpoint, prediction) {
    if (!endpoint) return 0;
    const a = (endpoint[0] - prediction) / END_SD;
    const b = (endpoint[1] - prediction) / END_SD;
    if (b - a < 1e-6) return -0.5 * ((a + b) / 2) ** 2;
    if (a < 0 && b > 0) return Math.log1p(-Math.exp(logTail(-a)) - Math.exp(logTail(b)));
    const near = logTail(a >= 0 ? a : -b);
    const far = logTail(a >= 0 ? b : -a);
    return near + Math.log(-Math.expm1(far - near));
  }

  function grid(recipe, specs) {
    const pieces = segments(recipe);
    const water = TAU.map(tau => hydraulics(recipe, tau, pieces));
    const endWeights = water.map(point => endpointWeight(recipe.endpoint, point.end));
    const states = [];
    const count = recipe.grindLow === recipe.grindHigh ? 1 : 5;
    for (const useGrinder of [false, true]) {
      const g = useGrinder ? recipe.grinderConfidence : 1 - recipe.grinderConfidence;
      for (const usePaper of [false, true]) {
        const p = usePaper ? recipe.filterConfidence : 1 - recipe.filterConfidence;
        if (g === 0 || p === 0) continue;
        for (let i = 0; i < count; i++) {
          const diameter = recipe.grindLow + (recipe.grindHigh - recipe.grindLow) * (i + 0.5) / count;
          states.push({...featureState(recipe, diameter, useGrinder, usePaper, specs),
            diameter, logPrior: Math.log(g * p)});
        }
      }
    }
    return {water, endWeights, states, observed: !!recipe.endpoint, buffer: new Float64Array(states.length * TAU_NODES)};
  }

  function dot(row, coefficients) {
    let value = 0;
    for (const [i, x] of row) value += x * coefficients[i];
    return value;
  }

  function sampleGrid(latent, coefficients, random, evidence = false) {
    const {buffer, states, endWeights} = latent;
    let max = -Infinity, priorMax = -Infinity, priorMass = 0;
    for (let j = 0; j < states.length; j++) {
      const state = states[j];
      const center = dot(state.h, coefficients);
      for (let k = 0; k < TAU_NODES; k++) {
        const residual = (LOG_TAU[k] - center) / HYDRAULIC_SD;
        const prior = state.logPrior - 0.5 * residual * residual;
        const likelihood = prior + endWeights[k];
        buffer[j * TAU_NODES + k] = likelihood;
        max = Math.max(max, likelihood);
        if (evidence) {
          if (prior > priorMax) {
            priorMass = priorMass * Math.exp(priorMax - prior) + 1;
            priorMax = prior;
          } else {
            priorMass += Math.exp(prior - priorMax);
          }
        }
      }
    }
    let total = 0;
    for (let i = 0; i < buffer.length; i++) {
      total += Math.exp(buffer[i] - max);
      buffer[i] = total;
    }
    const threshold = random.uniform() * total;
    let low = 0, high = buffer.length - 1;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (buffer[mid] > threshold) high = mid;
      else low = mid + 1;
    }
    return {state: states[Math.floor(low / TAU_NODES)], node: low % TAU_NODES,
      evidence: evidence ? max + Math.log(total) - priorMax - Math.log(priorMass) : 0};
  }

  function predict(posterior, recipe) {
    const random = rng(42);
    const specs = features([recipe]);
    const latent = grid(recipe, specs);
    function extend(saved, spec) {
      const lookup = new Map(saved.names.map((name, index) => [name, index]));
      const indices = spec.names.map(name => lookup.get(name));
      return saved.draws.map(sample => Float64Array.from(indices, (index, j) => index === undefined
        ? spec.mean[j] + spec.sd[j] * random.normal() : sample[index]));
    }
    const h = extend(posterior.h, specs.h);
    const e = extend(posterior.e, specs.e);
    const states = h.map(beta => sampleGrid(latent, beta, random, latent.observed));
    let selection = states.map((_, i) => i);
    let ess = states.length;
    if (latent.observed) {
      const max = Math.max(...states.map(state => state.evidence));
      const weights = states.map(state => Math.exp(state.evidence - max));
      const total = weights.reduce((sum, weight) => sum + weight, 0);
      ess = total ** 2 / weights.reduce((sum, weight) => sum + weight ** 2, 0);
      let accum = 0;
      const cdf = weights.map(weight => accum += weight);
      selection = selection.map(() => {
        const threshold = random.uniform() * total;
        return cdf.findIndex(value => value > threshold);
      });
    }
    const samples = selection.map(i => {
      const {state, node} = states[i];
      const flow = latent.water[node];
      const ey = MAX_YIELD / (1 + Math.exp(-dot(state.e(flow), e[i]) - random.normal() * EXTRACTION_SD));
      const solids = ey * recipe.dose;
      const waterOut = recipe.water - RETENTION * recipe.dose - flow.pool;
      const beverage = recipe.beverage ?? waterOut + solids;
      return {tds: 100 * solids / beverage, ey: 100 * ey, tau: TAU[node], end: flow.end,
        diameter: state.diameter, beverage, gridBoundary: node === 0 || node === TAU_NODES - 1};
    });
    return {samples, ess};
  }

  function interval(values) {
    const sorted = [...values].sort((a, b) => a - b);
    return [0.05, 0.5, 0.95].map(q => {
      const i = q * (sorted.length - 1);
      const lower = Math.floor(i);
      return sorted[lower] + (sorted[Math.ceil(i)] - sorted[lower]) * (i - lower);
    });
  }

  function sensory(servedTds, ey) {
    if (!(servedTds >= 1 && servedTds <= 1.5 && ey >= 16 && ey <= 24)) return null;
    const strength = (servedTds - 1.25) / 0.25;
    const extraction = (ey - 20) / 4;

    // Least-squares fits to labeled contour points in SCA's Towards a New Brewing Chart.
    // Figure 3 supplies the sourness and sweetness planes. Figure 2C supplies the bitterness surface.
    // Divide each fitted panel intensity by its own center (31.50, 25.75, and 38.19) and scale to 100.
    const acidity = 100 + 12.92 * strength - 4.97 * extraction;
    const sweetness = 100 - 10.97 * strength - 5.34 * extraction;
    const bitterness = 100 + 17.53 * strength + 8.71 * extraction
      + 3.66 * strength * extraction + 7.27 * strength ** 2 - 8.76 * extraction ** 2;
    return [acidity, sweetness, bitterness];
  }

  return {predict, interval, sensory, segments, hydraulics, waterAt, cutTimeForTds, rng, features, grid, sampleGrid, dot,
    constants: {RETENTION, END_POOL, HYDRAULIC_SD, EXTRACTION_SD, MAX_YIELD, TAU_NODES, LOG_TAU}};
})();
