/* ТЕХНіКА Генератор — card. A compact tile that shows the server state and calls the services.
 * All timers, ramps and the journal live on the Home Assistant server; closing
 * this card never stops or changes a running scenario.
 * License: CC BY-NC-SA 4.0 · канал «ТЕХНіКА» · https://www.youtube.com/@TEXHiKA2024
 */
(() => {
  const VERSION = "0.2.5";
  const DOMAIN = "tehnika_generator";
  const DEFAULT_ENTITY = "sensor.tehnika_generator";
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c]));
  const kw = (w) => (w == null || !isFinite(w) ? "—" : (Math.abs(w) >= 10000 ? (w / 1000).toFixed(1) : (w / 1000).toFixed(2)).replace(".", ","));
  const kw1 = (w) => (w == null || !isFinite(w) ? "—" : (w / 1000).toFixed(1).replace(".", ","));
  const span = (sec) => {
    if (sec == null || !isFinite(sec)) return "—";
    sec = Math.max(0, Math.round(sec));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    if (h) return `${h}г ${String(m).padStart(2, "0")}хв`;
    if (m) return `${m}хв ${String(s).padStart(2, "0")}с`;
    return `${s}с`;
  };
  const mins = (m) => (m >= 60 ? `${Math.floor(m / 60)} год${m % 60 ? ` ${m % 60} хв` : ""}` : `${m} хв`);
  const TONE = { off:"idle", scheduled:"plan", starting:"work", connecting:"work", ramping:"work", running:"run",
    unloading:"stop", disconnecting:"stop", settling:"stop", restore_wait:"stop", restoring:"stop", error:"err" };
  const ACTIVE = new Set(["starting", "connecting", "ramping", "running", "unloading", "disconnecting", "settling", "restore_wait", "restoring"]);
  const STOPPING = new Set(["unloading", "disconnecting", "settling", "restore_wait", "restoring"]);
  const ARM_MS = 6000;
  // After a write the inverter needs a few seconds: check at ≈3, 6 and 10 s; an error only if the last check differs.
  const TIMING = { verify:[3000, 3000, 4000], manualArm:4000, poll:15000 };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function verifyWrite(read, want) {
    let got = "";
    for (const ms of TIMING.verify) {
      await sleep(ms);
      try { got = await read(); } catch { got = ""; }
      if (got === want) return true;
    }
    return false;
  }
  const BUSY_PHASES = new Set(["scheduled", ...ACTIVE]);

  // ---------- entity slots and how auto-pick recognises each one
  // terms: names of a sure match; probable: names that only suggest it (never green);
  // avoid: words that point to a different value; strong: a sure match must contain one of these words.
  const SLOTS = [
    { key:"limit", label:"Ліміт Gen Shaving", hint:"number · W або kW · у паралелі — Master", need:true, master:true,
      domains:["number", "input_number"], units:["w", "kw"],
      terms:["generator peak shaving", "gen peak shaving", "generator peak shaving power", "gen peak shaving power", "generator shaving", "gen shaving", "шейвінг генератора"],
      avoid:["grid", "мережа", "load", "sell", "export", "import", "battery", "charge", "charging", "pv", "solar", "min"] },
    { key:"force", label:"Gen Force", hint:"switch · примусовий запуск генератора", need:true, master:true,
      domains:["switch", "input_boolean"], bool:true,
      terms:["gen force", "generator force", "force", "force gen", "примусовий запуск", "примусовий пуск", "примус"],
      strong:["force", "примусовий", "примус", "примусового"],
      probable:["generator", "gen", "генератор"],
      avoid:["peak", "shaving", "grid", "мережа", "charging", "charge", "side", "sell", "off", "on", "battery", "smartload", "micro", "time", "cooling", "operating"] },
    { key:"power", label:"Потужність генератора", hint:"sensor · W/kW · кілька — складаються", need:true, multi:true, perDevice:true,
      domains:["sensor"], units:["w", "kw"], classes:["power"],
      terms:["generator power", "gen power", "generator active power", "потужність генератора"],
      avoid:["l1", "l2", "l3", "energy", "today", "total", "min", "pv", "peak", "shaving", "grid", "load", "battery", "micro"] },
    { key:"connected", label:"Сигнал підключення", hint:"binary_sensor · по одному на інвертор", need:true, multi:true, perDevice:true,
      domains:["binary_sensor", "switch", "input_boolean", "sensor"], bool:true, preferDomain:"binary_sensor",
      terms:["generator", "gen", "generator connected", "gen connected", "generator connection", "генератор"],
      avoid:["peak", "shaving", "grid", "мережа", "battery", "alarm", "fault", "power", "voltage", "energy", "frequency", "side", "force", "on", "off"] },
    { key:"voltage", label:"Напруга генератора", hint:"sensor · V · достатньо з Master", multi:true, master:true, phases:true,
      domains:["sensor"], units:["v"], classes:["voltage"],
      terms:["generator voltage", "gen voltage", "напруга генератора"],
      phaseTerms:{ l1:["generator l1 voltage", "gen l1 voltage"], l2:["generator l2 voltage", "gen l2 voltage"], l3:["generator l3 voltage", "gen l3 voltage"] },
      avoid:["l1", "l2", "l3", "grid", "load", "battery", "pv", "protection", "high", "low"] },
    { key:"enabled", label:"Дозвіл Gen Peak Shaving", hint:"switch · якщо вимкнено — запуску не буде", master:true,
      domains:["switch", "binary_sensor", "input_boolean"], bool:true,
      terms:["generator peak shaving", "gen peak shaving", "шейвінг генератора"],
      avoid:["grid", "мережа", "power", "load", "sell"] },
    { key:"limit_readback", label:"Окреме читання ліміту", hint:"sensor того ж регістра", extra:true, master:true, manualOnly:true,
      domains:["sensor", "number"], units:["w", "kw"],
      terms:["generator peak shaving", "gen peak shaving"], avoid:["grid", "load", "sell"] },
    { key:"force_readback", label:"Окреме читання Gen Force", hint:"binary_sensor або sensor", extra:true, master:true, manualOnly:true,
      domains:["binary_sensor", "switch", "sensor"], bool:true,
      terms:["gen force", "generator force", "force"], avoid:["peak", "grid"] },
  ];
  const AUTO = SLOTS.filter((s) => !s.manualOnly);
  const NUMBERS = [
    { key:"initial", label:"Старт", unit:"Вт", main:true, hint:"перший ліміт до ввімкнення Gen Force" },
    { key:"step", label:"Крок", unit:"Вт", main:true, hint:"на скільки змінюється ліміт за раз" },
    { key:"interval", label:"Інтервал", unit:"с", main:true, hint:"пауза між кроками (мін. 5 с)" },
    { key:"max_target", label:"Дозволена ціль", unit:"Вт", main:true, hint:"запуск лише якщо поточний ліміт не вищий" },
    { key:"unload_power", label:"Поріг «розвантажено»", unit:"Вт", hint:"сумарно, перед вимкненням Gen Force" },
    { key:"zero_power", label:"Поріг «від’єднано»", unit:"Вт", hint:"сумарно, після вимкнення" },
    { key:"connect_timeout", label:"Чекати підключення", unit:"с" },
    { key:"disconnect_timeout", label:"Чекати від’єднання", unit:"с" },
    { key:"ack_timeout", label:"Чекати підтвердження", unit:"с" },
    { key:"stale", label:"Дані застарілі через", unit:"с" },
    { key:"connect_stable", label:"Стабільне підключення", unit:"с" },
    { key:"voltage_min", label:"Напруга мін.", unit:"В" },
    { key:"voltage_max", label:"Напруга макс.", unit:"В" },
  ];
  const DEFAULT_MAX_TARGET = 5000;

  // ---------- auto-pick: pure functions (no DOM), so they can be tested alone
  const words = (text) => String(text ?? "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ").filter(Boolean);
  const ON_OFF = new Set(["on", "off"]);
  function termScore(terms, hay) {
    let best = 0, term = "";
    for (const t of terms || []) {
      const w = words(t);
      if (!w.length) continue;
      const hits = w.filter((x) => hay.has(x)).length;
      if (w.some((x) => /\d/.test(x) && !hay.has(x))) continue;
      const s = hits / w.length + (hits === w.length ? 1 : 0);
      if (s > best) { best = s; term = t; }
    }
    return { score:best, term };
  }
  function deviceName(hass, id) {
    const d = hass?.devices?.[id];
    return d ? d.name_by_user || d.name || d.model || "" : "";
  }

  // ---------- one holding register through the Solarman integration (GenForce)
  const REG_DEFAULTS = { address:93, on_value:17, off_value:0 };
  async function readRegister(hass, cfg) {
    const res = await hass.callWS({ type:"call_service", domain:"solarman", service:"read_holding_registers",
      service_data:{ device:cfg.device, address:Number(cfg.address), count:1 }, return_response:true });
    const data = res?.response || {};
    const raw = data[String(cfg.address)] ?? data[Number(cfg.address)];
    const value = Number(raw);
    if (raw == null || !Number.isFinite(value)) throw new Error("інвертор не повернув значення");
    return value;
  }
  const writeRegister = (hass, cfg, value) => hass.callService("solarman", "write_multiple_registers",
    { device:cfg.device, address:Number(cfg.address), values:[Number(value)] });
  const regStateOf = (cfg, value) => value == null ? "" : value === Number(cfg.on_value) ? "on" : value === Number(cfg.off_value) ? "off" : "unknown";
  const solarmanDevices = (hass) => {
    const ids = new Set(Object.values(hass?.entities || {}).filter((e) => e.platform === "solarman" && e.device_id).map((e) => e.device_id));
    return [...ids].map((id) => ({ id, name:deviceName(hass, id) || id })).sort((a, b) => a.name.localeCompare(b.name, "uk", { numeric:true }));
  };
  function entityWords(hass, st) {
    const reg = hass?.entities?.[st.entity_id];
    const devName = reg?.device_id ? deviceName(hass, reg.device_id) : "";
    const own = [...words(st.attributes?.friendly_name), ...words(st.entity_id.split(".")[1].replace(/_/g, " ")), ...words(reg?.name)];
    // Words of the device name are not words of the entity: «Inverter 1 Generator Power» → «generator power».
    const dev = new Set(words(devName));
    const hay = new Set(own.filter((w) => !dev.has(w)));
    if (!hay.size) own.forEach((w) => hay.add(w));
    return { hay, device:reg?.device_id || "" };
  }
  // Score of one entity for one slot. exact = a sure match by name, unit and type.
  function scoreEntity(slot, st, hass, all = false) {
    const id = st.entity_id, domain = id.split(".")[0];
    if (!all && !slot.domains.includes(domain)) return null;
    const { hay, device } = entityWords(hass, st);
    const t = termScore(slot.terms, hay);
    const termWords = new Set(words(t.term));
    const avoid = (slot.avoid || []).filter((w) => hay.has(w) && !termWords.has(w)).length;
    let base = t.score, probable = false;
    if (slot.probable && t.score < 2) {
      const p = termScore(slot.probable, hay);
      if (p.score >= 2) { base = Math.max(base, 1.6); probable = true; }
    }
    let score = base - 0.04 * hay.size - 1.2 * avoid;
    const unit = String(st.attributes?.unit_of_measurement ?? "").trim().toLowerCase();
    const unitOk = !slot.units || slot.units.includes(unit);
    if (slot.units) score += unitOk ? 0.5 : -1.5;
    const dc = st.attributes?.device_class;
    if (slot.classes && dc) score += slot.classes.includes(dc) ? 0.3 : -0.6;
    const stateOk = !slot.bool || ON_OFF.has(String(st.state).toLowerCase());
    if (slot.bool) score += stateOk ? 0.2 : -1;
    if (slot.bool && unit) score -= 1.5;
    if (slot.preferDomain) score += domain === slot.preferDomain ? 0.4 : -0.4;
    if (["unknown", "unavailable"].includes(st.state)) score -= 0.3;
    const strongOk = !slot.strong || slot.strong.some((w) => hay.has(w));
    const domainOk = !slot.preferDomain || domain === slot.preferDomain;
    const exact = !all && t.score >= 2 && unitOk && stateOk && domainOk && !avoid && strongOk && !probable;
    return { id, st, score, exact, probable:(probable || (t.score >= 2 && !exact)) && score >= 0.8, device, term:t.term };
  }
  function candidates(slot, hass, opts = {}) {
    const out = [];
    for (const st of Object.values(hass?.states || {})) {
      if (st.entity_id === opts.self) continue;
      const c = scoreEntity(slot, st, hass, opts.all);
      if (!c) continue;
      if (opts.master && opts.devices?.length) {
        if (c.device === opts.master) c.score += 0.6;
        else if (opts.devices.includes(c.device)) c.score -= 0.8;
      }
      out.push(c);
    }
    return out.sort((a, b) => b.score - a.score || String(a.st.attributes?.friendly_name ?? a.id).localeCompare(String(b.st.attributes?.friendly_name ?? b.id)));
  }
  // The single sure pick out of a sorted list: exact and without a tie.
  const uniqueTop = (list) => {
    const sure = list.filter((c) => c.exact);
    if (!sure.length) return null;
    if (sure[1] && Math.abs(sure[1].score - sure[0].score) < 0.05) return null;
    return sure[0];
  };
  // Inverters: devices that hold generator entities (Solarman and the like).
  function findInverters(hass, self) {
    if (!hass?.entities || !hass?.devices) return [];
    const count = new Map();
    for (const slot of SLOTS.filter((s) => ["limit", "power", "connected"].includes(s.key))) {
      for (const c of candidates(slot, hass, { self })) {
        if (!c.device || !c.exact) continue;
        if (!count.has(c.device)) count.set(c.device, new Set());
        count.get(c.device).add(slot.key);
      }
    }
    return [...count].filter(([, keys]) => keys.size >= 2).map(([id]) => id)
      .sort((a, b) => deviceName(hass, a).localeCompare(deviceName(hass, b), "uk", { numeric:true }));
  }
  function guessMaster(hass, devices, entities, self) {
    const bound = entities?.limit && hass?.entities?.[entities.limit]?.device_id;
    if (bound && devices.includes(bound)) return bound;
    const named = devices.find((d) => /\b(master|m1|майстер|головний)\b/i.test(deviceName(hass, d)));
    if (named) return named;
    const limit = SLOTS[0];
    const withLimit = devices.filter((d) => candidates(limit, hass, { self }).some((c) => c.device === d && c.exact));
    return withLimit[0] || devices[0] || "";
  }
  // Inverters of the generator system: the saved choice, else the Master and inverters of its model.
  function guessSystem(hass, found, master, entities, saved) {
    if (Array.isArray(saved)) {
      const kept = saved.filter((id) => found.includes(id));
      if (kept.length) return kept;
    }
    const model = master && hass?.devices?.[master]?.model;
    if (model) return found.filter((id) => id === master || hass.devices[id]?.model === model);
    const bound = new Set();
    for (const v of Object.values(entities || {})) for (const id of [].concat(v || [])) {
      const dev = hass?.entities?.[id]?.device_id;
      if (dev && found.includes(dev)) bound.add(dev);
    }
    if (bound.size) { if (master) bound.add(master); return found.filter((id) => bound.has(id)); }
    return [...found];
  }
  // Proposal for every slot: { ids:[…] sure picks, probable:[candidates] }.
  function planMatches(hass, { devices = [], master = "", entities = {}, self = DEFAULT_ENTITY, exclude = [] } = {}) {
    const plan = {};
    const used = new Set();
    for (const [key, value] of Object.entries(entities || {})) (Array.isArray(value) ? value : [value]).filter(Boolean).forEach((id) => used.add(id));
    for (const slot of AUTO) {
      const list = candidates(slot, hass, { self, master, devices }).filter((c) => !exclude.includes(c.device));
      let ids = [];
      if (slot.perDevice && devices.length) {
        for (const d of devices) {
          const top = uniqueTop(list.filter((c) => c.device === d));
          if (top) ids.push(top.id);
        }
      } else if (slot.phases) {
        const scope = master && devices.length ? list.filter((c) => c.device === master) : list;
        const total = uniqueTop(scope);
        if (total) ids = [total.id];
        else {
          for (const terms of Object.values(slot.phaseTerms)) {
            const phase = scope.map((c) => scoreEntity({ ...slot, terms }, c.st, hass)).filter(Boolean)
              .sort((a, b) => b.score - a.score);
            const top = uniqueTop(phase);
            if (top) ids.push(top.id);
          }
        }
      } else {
        const scope = master && devices.length ? list.filter((c) => c.device === master || !devices.includes(c.device)) : list;
        const top = uniqueTop(scope);
        if (top) ids = [top.id];
      }
      ids = ids.filter((id) => !used.has(id));
      ids.forEach((id) => used.add(id));
      const probable = list.filter((c) => !ids.includes(c.id) && (c.exact || c.probable || c.score >= 1.2)).slice(0, 6);
      plan[slot.key] = { ids, probable };
    }
    return plan;
  }

  const CSS = `
    :host { --g-bg:var(--ha-card-background, var(--card-background-color, #ffffff)); --g-tile:var(--card-background-color, #ffffff);
      --g-face:var(--secondary-background-color, #f2f3ef); --g-edge:var(--divider-color, #c9ccc2);
      --g-ink:var(--primary-text-color, #212121); --g-muted:var(--secondary-text-color, #5f6368);
      --g-off:var(--disabled-text-color, #9e9e9e); --g-red:var(--error-color, #db4437); --g-red-ink:var(--text-primary-color, #ffffff);
      --g-accent:#2f7d1f; --g-accent-ink:#ffffff; --g-plan:var(--info-color, #2f6aa8);
      --g-warn:var(--warning-color, #e0a526); --g-warn-ink:#8a5800; --g-ok:var(--success-color, #2f7d1f); --g-err:var(--error-color, #b3261e);
      --g-accent-soft:color-mix(in srgb, var(--g-accent) 14%, transparent); --g-plan-soft:color-mix(in srgb, var(--g-plan) 15%, transparent);
      --g-warn-soft:color-mix(in srgb, var(--g-warn) 16%, transparent); --g-err-soft:color-mix(in srgb, var(--g-err) 13%, transparent);
      --g-idle-soft:color-mix(in srgb, var(--g-ink) 8%, transparent); display:block; }
    :host([dark]) { --g-accent:#7ed26a; --g-accent-ink:#13200d; --g-warn-ink:#f2c45a; }
    ha-card { background:var(--g-bg); color:var(--g-ink); border-radius:var(--ha-card-border-radius, 12px); overflow:hidden;
      font-family:Roboto, "Noto Sans", system-ui, sans-serif; }
    .wrap { padding:12px; display:grid; grid-template-columns:minmax(0, 1fr); gap:10px; }
    .wrap > *, .slot > *, .list > * { min-width:0; }
    button { font:inherit; color:inherit; }
    .head { display:flex; align-items:center; gap:10px; }
    .ico { width:42px; height:42px; border-radius:50%; display:grid; place-items:center; flex:none; background:var(--g-idle-soft); color:var(--g-muted); }
    .ico svg { width:24px; height:24px; }
    .ico[data-tone="work"] { background:var(--g-accent-soft); color:var(--g-accent); }
    .ico[data-tone="run"] { background:var(--g-accent); color:var(--g-accent-ink); }
    .ico[data-tone="plan"] { background:var(--g-plan-soft); color:var(--g-plan); }
    .ico[data-tone="stop"] { background:var(--g-warn-soft); color:var(--g-warn-ink); }
    .ico[data-tone="err"] { background:var(--g-err-soft); color:var(--g-err); }
    .name { flex:1; min-width:0; text-align:left; background:none; border:0; padding:0; cursor:pointer; display:block; }
    .name b { font-size:16px; display:flex; align-items:center; gap:6px; }
    .line { display:block; font-size:13px; color:var(--g-muted); line-height:1.3; margin-top:2px; }
    .line[data-tone="work"], .line[data-tone="run"] { color:var(--g-accent); font-weight:600; }
    .line[data-tone="plan"] { color:var(--g-plan); font-weight:600; }
    .line[data-tone="stop"] { color:var(--g-warn-ink); font-weight:600; }
    .line[data-tone="err"] { color:var(--g-err); font-weight:600; }
    .val { text-align:right; flex:none; font-variant-numeric:tabular-nums; }
    .val b { font-size:18px; } .val small { font-size:12px; color:var(--g-muted); }
    .badge { font-size:10.5px; font-weight:700; letter-spacing:.04em; padding:2px 6px; border-radius:999px; border:1.5px solid var(--g-warn); color:var(--g-warn-ink); }
    .icon-btn { width:44px; height:44px; border-radius:10px; border:1px solid var(--g-edge); background:var(--g-face); display:grid; place-items:center; cursor:pointer; padding:0; flex:none; }
    .icon-btn svg { width:20px; height:20px; }
    .bar { height:6px; border-radius:3px; background:var(--g-idle-soft); overflow:hidden; }
    .bar i { display:block; height:100%; background:var(--g-accent); transition:width .4s; }
    .bar[data-tone="stop"] i { background:var(--g-warn); }
    .btns { display:grid; grid-template-columns:repeat(4, minmax(0, 1fr)); gap:6px; }
    .b { min-height:44px; border-radius:10px; border:1px solid var(--g-edge); background:var(--g-face); font-size:14px; font-weight:700; cursor:pointer; padding:0 8px; }
    .b.s2 { grid-column:span 2; } .b.s3 { grid-column:span 3; } .b.s4 { grid-column:span 4; }
    .b.main { background:var(--g-accent); border-color:var(--g-accent); color:var(--g-accent-ink); font-size:15px; }
    .b.stop { background:var(--g-warn); border-color:var(--g-warn); color:#241a00; font-size:15px; }
    .b.danger { background:var(--g-tile); border:1.5px solid var(--g-err); color:var(--g-err); }
    .b.armed { box-shadow:0 0 0 3px color-mix(in srgb, var(--g-accent) 35%, transparent); filter:brightness(.9); }
    .b:disabled { opacity:.45; cursor:not-allowed; }
    .seg { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:6px; }
    .seg button { min-height:40px; border-radius:9px; border:1.5px solid var(--g-edge); background:var(--g-face); font-weight:700; cursor:pointer; }
    .seg button[aria-pressed="true"] { border-color:var(--g-accent); background:var(--g-accent-soft); }
    .stepper { display:grid; grid-template-columns:1fr auto auto auto; gap:8px; align-items:center; }
    .stepper span { font-size:14px; color:var(--g-muted); }
    .stepper b { min-width:84px; text-align:center; font-size:16px; }
    .stepper button { width:44px; height:44px; border-radius:9px; border:1.5px solid var(--g-edge); background:var(--g-face); font-size:20px; cursor:pointer; }
    .summary { font-size:13px; color:var(--g-muted); line-height:1.4; background:var(--g-face); border:1px dashed var(--g-edge); border-radius:8px; padding:8px 10px; }
    .tiles { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:8px; }
    .tile { background:var(--g-face); border:1px solid var(--g-edge); border-radius:9px; padding:7px 10px; text-align:center; }
    .tile span { display:block; font-size:12px; color:var(--g-muted); }
    .tile b { display:block; font-size:18px; font-weight:800; margin-top:2px; font-variant-numeric:tabular-nums; }
    .tile b small { font-size:12px; font-weight:600; margin-left:2px; }
    .tile em { display:block; font-style:normal; font-size:11px; color:var(--g-muted); }
    .note { font-size:12.5px; color:var(--g-muted); line-height:1.4; margin:0; }
    .alert { border:1.5px solid var(--g-err); color:var(--g-err); border-radius:9px; padding:8px 10px; font-size:13.5px; line-height:1.35; }
    .alert.warn { border-color:var(--g-warn); color:var(--g-warn-ink); }
    .journal { display:grid; gap:2px; max-height:220px; overflow-y:auto; overscroll-behavior:contain; }
    .journal div { display:grid; grid-template-columns:auto 1fr; gap:8px; font-size:12.5px; line-height:1.3; padding:4px 2px; border-bottom:1px solid color-mix(in srgb, var(--g-edge) 50%, transparent); }
    .journal time { color:var(--g-muted); font-variant-numeric:tabular-nums; }
    .journal [data-kind="error"] span { color:var(--g-err); } .journal [data-kind="warning"] span { color:var(--g-warn-ink); }
    details > summary { cursor:pointer; font-size:13px; font-weight:700; color:var(--g-muted); padding:6px 0; min-height:32px; }
    .setup { display:flex; align-items:center; gap:10px; border:1.5px dashed var(--g-warn); border-radius:12px; padding:10px; }
    .setup .ico { background:var(--g-warn-soft); color:var(--g-warn-ink); }
    .setup div { flex:1; min-width:0; } .setup b { display:block; font-size:15px; } .setup span { font-size:12.5px; color:var(--g-muted); }
    .setup .b { padding:0 12px; }
    .b.gf { background:var(--g-err); border-color:var(--g-err); color:#fff; font-size:15px; letter-spacing:.02em; }
    .gf-state { display:flex; align-items:center; justify-content:center; text-align:center; font-size:13px; font-weight:700; color:var(--g-muted);
      border:1px dashed var(--g-edge); border-radius:10px; min-height:44px; padding:0 6px; line-height:1.2; grid-column:span 2; }
    .gf-state[data-s="on"] { color:var(--g-err); border-style:solid; border-color:var(--g-err); }
    .gf-state[data-s="unknown"], .gf-state[data-s="error"] { color:var(--g-warn-ink); }
    select.sel { width:100%; height:42px; border-radius:9px; border:1px solid var(--g-edge); background:var(--g-tile); color:var(--g-ink); padding:0 8px; font:inherit; }
    /* settings */
    .top { display:flex; align-items:center; gap:10px; }
    .top h2 { margin:0; font-size:17px; font-weight:800; flex:1; min-width:0; }
    .top small { display:block; font-size:12px; color:var(--g-muted); font-weight:400; }
    h3 { margin:4px 0 0; font-size:12px; font-weight:700; letter-spacing:.06em; color:var(--g-muted); }
    .devs { display:flex; gap:6px; flex-wrap:wrap; }
    .dev { min-height:40px; border-radius:999px; border:1px solid var(--g-edge); background:var(--g-face); font-size:13px; font-weight:600; padding:0 14px; cursor:pointer; }
    .dev[aria-pressed="true"] { border:1.5px solid var(--g-accent); background:var(--g-accent-soft); font-weight:700; }
    .dev { max-width:100%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .auto { display:flex; align-items:center; gap:10px; border-radius:12px; padding:10px 12px; background:var(--g-accent); color:var(--g-accent-ink); }
    .auto div { flex:1; min-width:0; } .auto b { display:block; font-size:15px; } .auto span { font-size:12.5px; }
    .auto .b { background:var(--g-tile); color:var(--g-accent); border:0; padding:0 12px; font-weight:800; }
    .slot { border-radius:12px; padding:10px 12px; display:grid; gap:6px; border:1px solid var(--g-edge); background:var(--g-face); }
    .slot[data-state="best"] { border:1.5px solid var(--g-accent); background:var(--g-accent-soft); }
    .slot[data-state="probable"] { border:1.5px solid var(--g-warn); background:var(--g-warn-soft); }
    .slot[data-state="none"] { border:1.5px dashed var(--g-edge); }
    .slot[data-state="none"][data-need="true"] { border-color:var(--g-warn); }
    .slot-head { display:flex; justify-content:space-between; gap:8px; align-items:baseline; }
    .slot-head b { font-size:14px; } .slot-head em { font-style:normal; font-size:11px; font-weight:800; letter-spacing:.04em; }
    .slot[data-state="best"] .slot-head em { color:var(--g-accent); }
    .slot[data-state="probable"] .slot-head em { color:var(--g-warn-ink); }
    .slot-head small { font-size:11.5px; color:var(--g-muted); text-align:right; }
    .ent { display:flex; justify-content:space-between; align-items:center; gap:8px; font-size:13.5px; }
    .ent span { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; }
    .ent small { display:block; font-size:11px; color:var(--g-muted); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .ent em { font-style:normal; font-size:12.5px; color:var(--g-muted); flex:none; }
    .x { width:36px; height:36px; border:0; background:transparent; color:var(--g-err); font-size:18px; cursor:pointer; flex:none; border-radius:8px; }
    .why { font-size:12.5px; line-height:1.35; color:var(--g-muted); }
    .acts { display:flex; gap:6px; }
    .acts .b { flex:1; min-height:40px; font-size:13px; }
    .acts .b.take { border:1.5px solid var(--g-accent); background:var(--g-tile); color:var(--g-accent); }
    .slot[data-state="best"] .acts .b.take { background:var(--g-accent); color:var(--g-accent-ink); }
    .nums { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:8px; }
    .num { display:grid; gap:3px; }
    .num span { font-size:12.5px; font-weight:600; } .num small { font-size:11px; color:var(--g-muted); }
    .num input, .search input { width:100%; box-sizing:border-box; height:42px; border-radius:9px; border:1px solid var(--g-edge); background:var(--g-tile); color:var(--g-ink); padding:0 10px; font:inherit; font-size:15px; }
    .sim { display:flex; gap:10px; align-items:center; justify-content:space-between; background:var(--g-face); border:1.5px solid var(--g-warn); border-radius:10px; padding:9px 10px; }
    .sim div { min-width:0; } .sim b { font-size:14px; } .sim small { display:block; font-size:12px; color:var(--g-muted); margin-top:2px; }
    .switch { width:46px; height:26px; border-radius:13px; border:0; background:var(--g-edge); position:relative; cursor:pointer; flex:none; }
    .switch::after { content:""; position:absolute; top:3px; left:3px; width:20px; height:20px; border-radius:50%; background:#fff; transition:transform .2s; }
    .switch[aria-checked="true"] { background:var(--g-warn); } .switch[aria-checked="true"]::after { transform:translateX(20px); }
    label.confirm { display:flex; gap:8px; align-items:flex-start; font-size:13px; line-height:1.35; }
    label.confirm input, label.allf input { width:20px; height:20px; flex:none; }
    label.allf { display:flex; gap:10px; align-items:center; min-height:44px; font-size:13.5px; }
    .toast { font-size:13px; padding:8px 10px; border-radius:8px; border:1.5px solid var(--g-err); color:var(--g-err); }
    .toast.ok { border-color:var(--g-accent); color:var(--g-accent); }
    .search { display:grid; gap:4px; font-size:12px; font-weight:600; color:var(--g-muted); }
    .list { display:grid; gap:6px; }
    .list h4 { margin:6px 0 0; font-size:12px; font-weight:700; letter-spacing:.06em; color:var(--g-muted); }
    .list h4.best { color:var(--g-accent); }
    .pick { display:flex; justify-content:space-between; gap:8px; align-items:center; text-align:left; width:100%; min-height:52px; border-radius:10px;
      border:1px solid var(--g-edge); background:var(--g-tile); padding:6px 12px; cursor:pointer; }
    .pick span { min-width:0; } .pick b { display:block; font-size:13.5px; overflow-wrap:anywhere; }
    .pick small { display:block; font-size:11.5px; color:var(--g-muted); overflow-wrap:anywhere; }
    .pick em { font-style:normal; font-size:12.5px; color:var(--g-muted); flex:none; }
    .pick.best { border:2px solid var(--g-accent); background:var(--g-accent-soft); min-height:60px; }
    .pick.best i { font-style:normal; flex:none; background:var(--g-accent); color:var(--g-accent-ink); border-radius:9px; padding:8px 12px; font-size:13px; font-weight:800; }
    .pick[aria-current="true"] { border-color:var(--g-plan); }
    .foot { display:flex; justify-content:space-between; font-size:11px; color:var(--g-muted); }
    /* top bar: title, Авто/Ручний, settings */
    .topbar { display:flex; align-items:center; gap:8px; }
    .topbar .ttl { flex:1; min-width:0; font-size:16px; font-weight:600; display:flex; align-items:center; gap:6px; overflow:hidden; white-space:nowrap; }
    .modes { display:flex; background:var(--g-face); border-radius:16px; padding:3px; flex:none; }
    .modes button { border:0; background:transparent; border-radius:13px; padding:0 12px; min-height:30px; font-size:12.5px; color:var(--g-muted); cursor:pointer; }
    .modes button[aria-pressed="true"] { background:var(--g-bg); color:var(--g-ink); font-weight:600; box-shadow:0 1px 2px rgba(0,0,0,.15); }
    .icon-btn.sm { width:36px; height:36px; border:0; background:transparent; color:var(--g-muted); --mdc-icon-size:22px; }
    .head .line.big { font-size:14px; margin:0; }
    .head .name .badge { display:inline-block; margin-bottom:3px; }
    /* manual mode */
    .gen { display:flex; align-items:center; gap:16px; padding:2px 2px 4px; }
    .gen svg.ring { width:124px; height:113px; flex:none; }
    .gen .body { fill:var(--g-red); } .gen.off .body { fill:var(--g-off); }
    .gen .arc { transition:opacity .4s; } .gen.off .arc { opacity:0; }
    .gen .bd { animation:tg-shake .12s linear infinite; }
    .gen .sm circle { transform-box:fill-box; transform-origin:center; opacity:0; animation:tg-puff 2.4s ease-out infinite; }
    .gen .sm circle:nth-child(2) { animation-delay:.8s; } .gen .sm circle:nth-child(3) { animation-delay:1.6s; }
    .gen.off .bd, .gen.off .sm circle { animation:none; }
    @keyframes tg-shake { 0%,100% { transform:translate(0,0); } 25% { transform:translate(-.7px,.5px); } 50% { transform:translate(.7px,-.5px); } 75% { transform:translate(-.4px,-.5px); } }
    @keyframes tg-puff { 0% { transform:translate(0,0) scale(.4); opacity:0; } 15% { opacity:.55; } 100% { transform:translate(9px,-17px) scale(1.7); opacity:0; } }
    .gen-info { flex:1; min-width:0; }
    .pw { white-space:nowrap; font-variant-numeric:tabular-nums; } .pw b { font-size:36px; font-weight:500; line-height:1; letter-spacing:-1px; }
    .pw small { font-size:15px; color:var(--g-muted); }
    .gst { font-size:13px; color:var(--g-muted); margin:4px 0 8px; } .gst[data-on="true"] { color:var(--g-ok); font-weight:600; }
    .legend { display:grid; grid-template-columns:auto 1fr auto; gap:3px 8px; align-items:center; font-size:13px; font-variant-numeric:tabular-nums; }
    .legend i { width:8px; height:8px; border-radius:50%; background:var(--g-red); } .legend i.s { background:var(--g-off); }
    .legend .s, .legend span.s { color:var(--g-muted); }
    .mrow { display:grid; grid-template-columns:minmax(0, 1fr) 92px 64px; align-items:center; column-gap:8px; }
    .solo .mrow { grid-template-columns:minmax(0, 1fr) 92px; }
    .mrow .c { text-align:center; } .mrow .wide { grid-column:2 / -1; text-align:center; font-size:12.5px; color:var(--g-muted); }
    .mhead { padding:0 12px; font-size:12px; } .mhead .m { color:var(--g-red); font-weight:600; } .mhead .s { color:var(--g-muted); }
    .mlab { font-size:15px; } .mlab small { display:block; font-size:11.5px; color:var(--g-muted); }
    .sw { width:64px; height:34px; border:0; padding:0; border-radius:17px; background:var(--g-edge); display:block; margin:0 auto; position:relative; transition:background .2s; }
    button.sw { cursor:pointer; } button.sw:disabled { cursor:not-allowed; opacity:.5; }
    .sw i { position:absolute; top:3px; left:3px; width:28px; height:28px; border-radius:50%; background:#fff; color:var(--g-off);
      display:flex; align-items:center; justify-content:center; transition:transform .2s; --mdc-icon-size:18px; }
    .sw.on i { transform:translateX(30px); }
    .sw.m.on { background:var(--g-red); } .sw.m.on i { color:var(--g-red); }
    .sw.s.on { background:var(--g-off); } .sw.s i { color:var(--g-off); }
    .sw.q { background:transparent; border:1.5px dashed var(--g-edge); } .sw.q i { background:transparent; }
    .gfrow { width:100%; border:1.5px solid var(--g-edge); border-radius:18px; padding:12px 11px; text-align:left; background:var(--g-face); cursor:pointer; transition:background .25s; }
    .gfrow[aria-checked="true"] { background:color-mix(in srgb, var(--g-red) 14%, var(--g-bg)); border-color:var(--g-red); }
    .gfrow.ask { box-shadow:0 0 0 3px color-mix(in srgb, var(--g-red) 35%, transparent); }
    .gfrow:disabled { cursor:not-allowed; } .gfrow:disabled .sw { opacity:.5; }
    .gfrow .mlab b { font-size:18px; font-weight:600; display:block; } .gfrow .mlab small { font-size:12px; }
    .gfrow.ask .mlab small { color:var(--g-red); font-weight:600; }
    .mline { padding:2px 12px; min-height:44px; } .msep { height:1px; background:var(--g-edge); margin:0 12px; }
    .step { display:flex; align-items:center; justify-content:space-between; }
    .step b { font-size:20px; font-weight:500; font-variant-numeric:tabular-nums; } .step b.chg { color:var(--g-warn-ink); }
    .st { width:30px; height:30px; padding:0; border:0; border-radius:50%; background:var(--g-face); display:inline-flex; align-items:center; justify-content:center; cursor:pointer; --mdc-icon-size:18px; }
    .st:disabled { opacity:.45; cursor:not-allowed; }
    .sval { font-size:20px; color:var(--g-muted); font-variant-numeric:tabular-nums; display:inline-flex; align-items:center; gap:2px; justify-content:center; --mdc-icon-size:15px; }
    .fm { text-align:center; font-size:12px; color:var(--g-muted); min-height:16px; }
    .fb { display:grid; grid-template-columns:2fr 3fr; gap:8px; }
    .ab { height:46px; border:0; border-radius:16px; padding:0 8px; font-size:15px; font-weight:600; display:flex; align-items:center; justify-content:center; gap:6px; cursor:pointer; white-space:nowrap; --mdc-icon-size:19px; }
    .ab.cn { background:var(--g-face); color:var(--g-ink); } .ab.sv { background:var(--g-red); color:var(--g-red-ink); }
    .ab:disabled { opacity:.5; cursor:not-allowed; }
    @media (prefers-reduced-motion: reduce) { .bar i, .switch::after, .sw, .sw i, .gfrow, .gen .arc { transition:none; }
      .gen .bd, .gen .sm circle { animation:none; } }
  `;

  const GEN_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="6" width="16" height="11" rx="2"/><path d="M6 17v2M16 17v2M8 3.5h6V6H8z"/><circle cx="8" cy="11.5" r="2"/><path d="M12 10h5M12 13h4M21 10v4"/></svg>`;
  const CLOCK_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/></svg>`;
  const WARN_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17v.5"/></svg>`;
  const GEAR = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1"/></svg>`;
  const BACK = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>`;

  class TehnikaGeneratorCard extends HTMLElement {
    constructor() {
      super();
      this.attachShadow({ mode:"open" });
      this.view = "main";        // main · settings · pick
      this.more = false;         // «Ще…» panel inside the tile
      this.details = false;      // details under the tile
      this.mode = "for";
      this.duration = 60;
      this.delay = 60;
      this.armed = "";
      this.draft = null;
      this.picking = "";
      this.search = "";
      this.allTypes = false;
      this.toast = null;
      this.offset = 0;
      this.gf = { value:null, error:"", at:0, reading:false, key:"" };
      this.uiMode = "auto";      // auto · manual (remembered on this device)
      this.rv = {};              // register values read for the manual mode: "device:address" → { value, error, at }
      this.mAt = 0;              // when the manual registers were last read
      this.mReading = false;
      this.mdraft = null;        // unsaved Peak Shaving / limit changes: { peak, limit }
      this.mBusy = false;        // a write of the manual mode is running
      this.mNote = "";
      this.shadowRoot.addEventListener("click", (e) => this.onClick(e));
      this.shadowRoot.addEventListener("input", (e) => this.onInput(e));
      this.shadowRoot.addEventListener("change", (e) => this.onChange(e));
      this.shadowRoot.addEventListener("toggle", (e) => { if (e.target.dataset?.journal !== undefined) this.journalOpen = e.target.open; }, true);
    }

    setConfig(config) {
      this.config = { entity:DEFAULT_ENTITY, ...(config || {}) };
      try { this.uiMode = globalThis.localStorage?.getItem(`tehnika-generator:mode:${this.config.entity}`) === "manual" ? "manual" : "auto"; } catch { this.uiMode = "auto"; }
      this.render();
    }
    setUiMode(mode) {
      this.uiMode = mode === "manual" ? "manual" : "auto";
      this.armed = ""; this.more = false;
      try { globalThis.localStorage?.setItem(`tehnika-generator:mode:${this.config.entity}`, this.uiMode); } catch { /* private mode */ }
      this.render();
      if (this.uiMode === "manual") { this.mAt = 0; this.mRead(); }
    }

    static getStubConfig() { return { entity:DEFAULT_ENTITY }; }
    getCardSize() { return this.details ? 6 : 2; }
    getGridOptions() { return { columns:12, min_columns:6 }; }

    set hass(hass) {
      const old = this._hass?.states?.[this.config?.entity];
      this._hass = hass;
      const now = hass.states?.[this.config?.entity];
      this.toggleAttribute("dark", hass.themes?.darkMode === true);
      if (now?.attributes?.server_at) this.offset = now.attributes.server_at - Date.now() / 1000;
      // In settings the form is not redrawn by live updates (typing must not be lost).
      if (!this.shadowRoot.innerHTML || (old !== now && this.view === "main")) this.render();
    }

    connectedCallback() { this.timer = setInterval(() => this.tick(), 1000); }
    disconnectedCallback() { clearInterval(this.timer); }

    get st() { return this._hass?.states?.[this.config?.entity]; }
    get a() { return this.st?.attributes ?? {}; }
    now() { return Date.now() / 1000 + this.offset; }

    tz() { return this._hass?.config?.time_zone || "Europe/Kyiv"; }
    hhmm(ts) {
      if (!ts) return "—";
      try { return new Intl.DateTimeFormat("uk-UA", { hour:"2-digit", minute:"2-digit", timeZone:this.tz() }).format(new Date(ts * 1000)); }
      catch { return new Date(ts * 1000).toTimeString().slice(0, 5); }
    }
    hhmmss(ts) {
      try { return new Intl.DateTimeFormat("uk-UA", { hour:"2-digit", minute:"2-digit", second:"2-digit", timeZone:this.tz() }).format(new Date(ts * 1000)); }
      catch { return new Date(ts * 1000).toTimeString().slice(0, 8); }
    }

    // ---------- the one status line of the tile (changes every second)
    lineText() {
      const a = this.a, phase = this.st?.state, now = this.now();
      if (phase === "error") return `Помилка: ${a.error || a.message || "дивіться журнал"}`;
      if (phase === "scheduled") return `Запуск о ${this.hhmm(a.start_at)} (через ${span(a.start_at - now)})${a.duration_minutes ? ` · на ${mins(a.duration_minutes)}` : ""}`;
      if (phase === "starting") return "Запуск · встановлюю малий ліміт";
      if (phase === "connecting") return `Чекаю підключення · ще ${span((a.deadline ?? now) - now)}`;
      if (phase === "ramping") return `Набір · сходинка ${a.step || 0} з ${a.steps || "—"}${a.next_at && a.next_at > now ? ` · ще ${span(a.next_at - now)}` : ""}`;
      if (phase === "running") return a.stop_at ? `Працює · зупинка о ${this.hhmm(a.stop_at)} (ще ${span(a.stop_at - now)})` : "Працює · без обмеження часу";
      if (phase === "unloading") {
        if (!a.steps || (a.step || 0) >= a.steps) return "Плавна зупинка · ліміт уже мінімальний, чекаю зниження навантаження";
        return `Плавна зупинка · сходинка ${a.step || 0} з ${a.steps}${a.next_at && a.next_at > now ? ` · ще ${span(a.next_at - now)}` : ""}`;
      }
      if (STOPPING.has(phase)) return `${a.phase_label || "Зупинка"}${a.deadline ? ` · ще ${span(a.deadline - now)}` : ""}`;
      const missing = (a.missing || []).length;
      return `Вимкнено${a.power_w != null ? ` · ${kw(a.power_w)} кВт` : ""}${missing && a.simulation !== false ? " · сутності не вибрано" : ""}`;
    }
    tick() {
      const el = this.shadowRoot.querySelector("[data-line]");
      if (el && this.view === "main") el.textContent = this.lineText();
      if (this.armed && Date.now() > this.armedUntil) { this.armed = ""; if (this.view === "main") this.render(); }
      if (this.toast?.ok && this.view === "main" && Date.now() - (this.toast.at || 0) > 5000) { this.toast = null; this.render(); }
      const visible = typeof document === "undefined" || document.visibilityState !== "hidden";
      if (this.uiMode === "manual") {
        if (this.view === "main" && visible && !this.mReading && !this.mBusy && Date.now() - this.mAt > TIMING.poll) this.mRead();
      } else if (this.gfCfg() && this.view === "main" && !this.gf.reading && Date.now() - this.gf.at > TIMING.poll && visible) this.gfRead();
    }

    // ---------- actions
    async call(service, data = {}) {
      try {
        await this._hass.callService(DOMAIN, service, data);
        this.toast = null;
        return true;
      } catch (err) {
        this.toast = { text:err?.message || String(err), ok:false };
        this.render();
        return false;
      }
    }
    arm(id, ms = ARM_MS) { this.armed = id; this.armedUntil = Date.now() + ms; this.render(); }

    async onClick(e) {
      const b = e.target.closest("[data-act]");
      if (!b || b.disabled) return;
      const act = b.dataset.act;
      // tile
      if (act === "gear") return this.openSettings();
      if (act === "details") { this.details = !this.details; return this.render(); }
      if (act === "journal") { this.details = true; this.journalOpen = true; return this.render(); }
      if (act === "disarm") { this.armed = ""; return this.render(); }
      if (act === "gf") return this.gfToggle();
      if (act === "ui-mode") return this.setUiMode(b.dataset.m);
      if (act === "mgf") return this.gfToggle("mgf", TIMING.manualArm);
      if (act === "m-read") { this.mAt = 0; return this.mRead(); }
      if (act === "m-peak") { const d = this.mDraft(); d.peak = !this.mPeakShown(); return this.render(); }
      if (act === "m-lim") {
        const d = this.mDraft(), now = this.mLimitShown();
        if (now == null) return;
        d.limit = Math.min(100, Math.max(0, Math.round(now) + Number(b.dataset.d)));
        return this.render();
      }
      if (act === "m-cancel") { this.mdraft = null; this.mNote = ""; return this.render(); }
      if (act === "m-save") return this.mSave();
      if (act === "gf-read") { this.gf.at = 0; return this.gfRead(); }
      if (act === "more") { this.more = !this.more; this.armed = ""; return this.render(); }
      if (act === "mode") { this.mode = b.dataset.mode; this.armed = ""; return this.render(); }
      if (act === "dur" || act === "del") {
        const key = act === "dur" ? "duration" : "delay", max = act === "dur" ? 300 : 600;
        this[key] = Math.min(max, Math.max(30, this[key] + Number(b.dataset.d)));
        this.armed = ""; return this.render();
      }
      if (act === "start-now" || act === "start-hour" || act === "start-more") {
        if (this.armed !== act) return this.arm(act);
        this.armed = "";
        const data = act === "start-now" ? {} : act === "start-hour" ? { duration_minutes:60 }
          : this.mode === "for" ? { duration_minutes:this.duration } : { duration_minutes:this.duration, delay_minutes:this.delay };
        const ok = await this.call("start", data);
        if (ok) { this.more = false; this.render(); }
        return;
      }
      if (act === "stop") { if (this.armed !== "stop") return this.arm("stop"); this.armed = ""; return this.call("stop"); }
      if (act === "cancel") { if (this.armed !== "cancel") return this.arm("cancel"); this.armed = ""; return this.call("cancel"); }
      if (act === "reset") { if (this.armed !== "reset") return this.arm("reset"); this.armed = ""; return this.call("reset_error"); }
      // settings
      if (act === "back") {
        if (this.view === "pick") { this.view = "settings"; this.picking = ""; return this.render(); }
        this.view = "main"; this.toast = null; this.draft = null; return this.render();
      }
      if (act === "master") { this.ensureDraft().master = b.dataset.id; this.replan(); return this.render(); }
      if (act === "sys") { this.toast = null; this.toggleSystem(b.dataset.id); return this.render(); }
      if (act === "accept-all") return this.acceptAll();
      if (act === "take") { this.bind(b.dataset.slot, b.dataset.ids.split(",").filter(Boolean)); return this.render(); }
      if (act === "pick") { this.view = "pick"; this.picking = b.dataset.slot; this.search = ""; this.allTypes = false; return this.render(); }
      if (act === "choose") {
        this.bind(this.picking, [b.dataset.id]);
        this.view = "settings"; this.picking = ""; return this.render();
      }
      if (act === "unbind") {
        const d = this.ensureDraft(), key = b.dataset.slot;
        if (b.dataset.id) d.entities[key] = (d.entities[key] || []).filter((x) => x !== b.dataset.id);
        else d.entities[key] = Array.isArray(d.entities[key]) ? [] : "";
        this.replan(); return this.render();
      }
      if (act === "sim") { const d = this.ensureDraft(); d.simulation = !d.simulation; d.confirmLive = false; return this.render(); }
      if (act === "save") return this.save();
    }

    onInput(e) {
      const t = e.target;
      if (t.dataset.search !== undefined) {
        this.search = t.value;
        const list = this.shadowRoot.querySelector("[data-list]");
        if (list) list.innerHTML = this.pickList();
        return;
      }
      if (t.dataset.fb) {
        this.ensureDraft().forceButton[t.dataset.fb] = t.value;
        return;
      }
      if (t.dataset.mr) {
        const [group, key] = t.dataset.mr.split(".");
        this.ensureDraft().manualRegs[group][key] = t.value;
        return;
      }
      if (t.dataset.num) {
        const d = this.ensureDraft();
        if (t.dataset.num === "parallel_factor") d.parallel_factor = t.value;
        else { d.settings[t.dataset.num] = t.value; if (t.dataset.num === "max_target") d.targetNote = ""; }
        const warn = this.shadowRoot.querySelector("[data-warn]");
        if (warn) { const text = this.unloadWarning(); warn.hidden = !text; warn.textContent = text; }
      }
    }

    onChange(e) {
      const t = e.target;
      if (t.dataset.all !== undefined) { this.allTypes = t.checked; const list = this.shadowRoot.querySelector("[data-list]"); if (list) list.innerHTML = this.pickList(); }
      if (t.dataset.confirm !== undefined) this.ensureDraft().confirmLive = t.checked;
    }


    // ---------- GenForce button in the tile: one register, no scenario
    gfCfg() {
      const c = this.a.config?.force_button;
      return c && c.device ? { ...REG_DEFAULTS, ...c } : null;
    }
    async gfRead() {
      const cfg = this.gfCfg();
      if (!cfg || !this._hass || this.gf.reading) return this.gf.value;
      const key = `${cfg.device}:${cfg.address}`;
      this.gf.reading = true;
      try { this.gf = { value:await readRegister(this._hass, cfg), error:"", at:Date.now(), reading:false, key }; }
      catch (err) { this.gf = { value:null, error:err?.message || String(err), at:Date.now(), reading:false, key }; }
      this.rv[key] = { value:this.gf.value, error:this.gf.error, at:this.gf.at };
      // A red «after the write» message goes away by itself once the register shows what was written.
      if (this.toast?.gfWant && this.toast.gfKey === key && regStateOf(cfg, this.gf.value) === this.toast.gfWant) this.toast = null;
      if (this.view === "main") this.render();
      return this.gf.value;
    }
    gfState() {
      const cfg = this.gfCfg();
      if (!cfg || this.gf.key !== `${cfg.device}:${cfg.address}`) return "";
      return this.gf.error ? "error" : regStateOf(cfg, this.gf.value);
    }
    async gfToggle(armId = "", ms = ARM_MS) {
      const cfg = this.gfCfg(), current = this.gfState();
      if (!cfg || (current !== "on" && current !== "off")) return this.render();
      const want = current === "on" ? "off" : "on", id = armId || `gf-${want}`;
      if (this.armed !== id) return this.arm(id, ms);
      this.armed = "";
      if (BUSY_PHASES.has(this.st?.state) || this.mBusy) return this.render();
      const key = `${cfg.device}:${cfg.address}`;
      this.mBusy = true;
      try {
        this.gf.at = 0;
        const fresh = regStateOf(cfg, await this.gfRead());
        if (fresh !== current) throw new Error(fresh === "unknown" ? `у регістрі ${cfg.address} невідоме значення ${this.gf.value}; нічого не змінено` : "стан змінився, перевірте ще раз; нічого не змінено");
        await writeRegister(this._hass, cfg, want === "on" ? cfg.on_value : cfg.off_value);
        this.toast = { text:"GenForce: команду надіслано, перевіряю…", ok:true, at:Date.now() + 60000 };
        this.render();
        const ok = await verifyWrite(async () => { this.gf.at = 0; await this.gfRead(); return this.gfState(); }, want);
        this.toast = ok ? { text:`GenForce ${want === "on" ? "увімкнено" : "вимкнено"}.`, ok:true, at:Date.now() }
          : { text:`GenForce: після запису регістр показує ${this.gf.value ?? "—"}; перевірте інвертор.`, ok:false, gfWant:want, gfKey:key };
      } catch (err) { this.toast = { text:`GenForce: не вдалося — ${err?.message || err}`, ok:false }; }
      this.mBusy = false;
      if (this.uiMode === "manual") { this.mAt = 0; this.mRead(); }
      this.render();
    }
    gfHtml() {
      const cfg = this.gfCfg();
      if (!cfg) return "";
      const state = this.gfState(), busy = BUSY_PHASES.has(this.st?.state);
      const known = state === "on" || state === "off";
      const text = state === "on" ? "Увімкнено" : state === "off" ? "Вимкнено" : state === "unknown" ? `Невідомо (${this.gf.value})`
        : state === "error" ? "Не прочитано" : "Читаю…";
      if (this.armed === "gf-on" || this.armed === "gf-off") {
        return `<div class="btns"><button class="b gf s3 armed" data-act="gf">${this.armed === "gf-on" ? "Точно увімкнути GenForce?" : "Точно вимкнути GenForce?"}</button>
          <button class="b" data-act="disarm">Ні</button></div>`;
      }
      return `<div class="btns"><button class="b gf s2" data-act="gf" ${busy || !known ? "disabled" : ""} aria-label="GenForce: ${state === "on" ? "вимкнути" : "увімкнути"}">GenForce</button>
        <span class="gf-state" data-s="${state || "reading"}">${esc(text)}</span></div>
        ${state === "error" || state === "unknown" ? `<div class="btns"><button class="b s4" data-act="gf-read">GenForce: прочитати ще раз</button></div>` : ""}
        ${state === "error" ? `<p class="note">GenForce: ${esc(this.gf.error)}</p>` : ""}
        ${busy ? `<p class="note">GenForce заблоковано, доки йде плавний сценарій.</p>` : ""}`;
    }
    // ---------- settings state
    openSettings() {
      this.view = "settings"; this.draft = null; this.picking = ""; this.toast = null; this.armed = "";
      this.ensureDraft();
      this.render();
    }
    ensureDraft() {
      if (!this.draft) {
        const c = this.a.config || {};
        const entities = JSON.parse(JSON.stringify(c.entities || {}));
        for (const s of SLOTS) if (entities[s.key] == null) entities[s.key] = s.multi ? [] : "";
        const found = findInverters(this._hass, this.config.entity);
        let master = guessMaster(this._hass, found, entities, this.config.entity);
        const system = guessSystem(this._hass, found, master, entities, c.devices);
        if (system.length && !system.includes(master)) master = system[0];
        const firstChoice = found.length > 0 && !Array.isArray(c.devices);
        this.draft = {
          entities, found, devices:system, master,
          settings:{ ...(c.settings || {}) },
          parallel_factor:firstChoice ? Math.max(1, system.length) : (c.parallel_factor ?? 1),
          simulation:this.a.simulation !== false,
          confirmLive:false,
          targetNote:"",
          pruneNote:"",
          forceButton:c.force_button ? { ...REG_DEFAULTS, ...c.force_button }
            : { ...REG_DEFAULTS, device:solarmanDevices(this._hass).some((x) => x.id === master) ? master : "" },
          manualRegs:{
            peak_shaving:{ address:"", on_value:"", off_value:"", ...(c.manual_registers?.peak_shaving || {}) },
            limit:{ address:"", unit_w:"1", ...(c.manual_registers?.limit || {}) },
          },
        };
        this.prune();
        this.replan();
      }
      return this.draft;
    }
    replan() {
      const d = this.draft;
      if (!d) return;
      const exclude = d.found.filter((id) => !d.devices.includes(id));
      d.plan = planMatches(this._hass, { devices:d.devices, master:d.master, entities:d.entities, self:this.config.entity, exclude });
    }
    // Entities of inverters outside the generator system are taken out of the draft (shown before saving).
    prune() {
      const d = this.draft, out = new Set(d.found.filter((id) => !d.devices.includes(id)));
      if (!out.size) { d.pruneNote = ""; return; }
      let n = 0;
      for (const slot of SLOTS) {
        const dev = (id) => this._hass.entities?.[id]?.device_id;
        if (slot.multi) {
          const before = d.entities[slot.key] || [];
          d.entities[slot.key] = before.filter((id) => !out.has(dev(id)));
          n += before.length - d.entities[slot.key].length;
        } else if (d.entities[slot.key] && out.has(dev(d.entities[slot.key]))) { d.entities[slot.key] = ""; n++; }
      }
      d.pruneNote = n ? `Прибрано сутності інверторів поза системою генератора: ${n}. Збережіть, щоб застосувати.` : "";
    }
    toggleSystem(id) {
      const d = this.ensureDraft();
      const on = d.devices.includes(id);
      if (on && d.devices.length === 1) { this.toast = { text:"Хоча б один інвертор має бути в системі генератора.", ok:false }; return; }
      d.devices = on ? d.devices.filter((x) => x !== id) : d.found.filter((x) => x === id || d.devices.includes(x));
      if (!d.devices.includes(d.master)) d.master = d.devices[0];
      d.parallel_factor = d.devices.length;
      this.prune();
      this.replan();
    }
    unloadWarning() {
      const d = this.draft, n = (v) => Number(String(v ?? "").replace(",", "."));
      const initial = n(d.settings.initial), unload = n(d.settings.unload_power), f = Math.max(1, Math.round(n(d.parallel_factor) || 1));
      if (!isFinite(initial) || !isFinite(unload) || unload > initial * f) return "";
      return `«Поріг розвантажено» (${unload} Вт) не більший за Старт × інвертори (${initial} × ${f} = ${initial * f} Вт). На мінімальному ліміті генератор може віддавати більше за поріг, і плавна зупинка не завершиться. Збільште поріг (у «Додатково») або зменште Старт.`;
    }
    isEmpty(key) { const v = this.draft.entities[key]; return Array.isArray(v) ? !v.length : !v; }
    bind(key, ids) {
      const d = this.ensureDraft(), slot = SLOTS.find((s) => s.key === key);
      if (!slot || !ids.length) return;
      if (slot.multi) d.entities[key] = [...new Set([...(d.entities[key] || []), ...ids])];
      else d.entities[key] = ids[0];
      if (key === "limit") this.targetFromLimit();
      this.replan();
    }
    // A chosen Gen Shaving entity tells the current limit: it becomes the allowed target while the target is still the default.
    targetFromLimit() {
      const d = this.draft, st = this._hass.states[d.entities.limit];
      const current = Number(d.settings.max_target);
      if (!st || (isFinite(current) && current !== DEFAULT_MAX_TARGET)) return;
      const value = Number(st.state) * (String(st.attributes?.unit_of_measurement).toLowerCase() === "kw" ? 1000 : 1);
      if (!isFinite(value) || value <= 0) return;
      d.settings.max_target = Math.round(value);
      d.targetNote = `Підставлено поточний ліміт Gen Shaving: ${Math.round(value)} Вт. Можна змінити.`;
    }
    acceptAll() {
      const d = this.ensureDraft();
      let n = 0;
      for (const slot of AUTO) {
        const ids = d.plan[slot.key]?.ids || [];
        if (!this.isEmpty(slot.key) || !ids.length) continue;
        this.bind(slot.key, ids); n++;
      }
      this.toast = n ? { text:`Підставлено: ${n}. Перевірте й натисніть «Зберегти».`, ok:true } : { text:"Нових впевнених збігів немає.", ok:false };
      this.render();
    }

    async save() {
      const d = this.ensureDraft();
      if (!d.simulation && this.a.simulation !== false && !d.confirmLive) {
        this.toast = { text:"Щоб вимкнути імітацію, підтвердіть, що ви біля обладнання.", ok:false };
        return this.render();
      }
      const settings = {};
      for (const [k, v] of Object.entries(d.settings)) { const n = Number(String(v).replace(",", ".")); if (isFinite(n)) settings[k] = n; }
      const payload = { entities:d.entities, settings, simulation:d.simulation, parallel_factor:Math.max(1, Math.round(Number(d.parallel_factor) || 1)) };
      if (d.found.length) payload.devices = d.devices;
      const fb = d.forceButton;
      payload.force_button = fb.device ? { device:fb.device, address:Number(fb.address), on_value:Number(fb.on_value), off_value:Number(fb.off_value) } : {};
      const mr = d.manualRegs, filled = (v) => String(v ?? "").trim() !== "";
      payload.manual_registers = {
        peak_shaving:filled(mr.peak_shaving.address) ? { address:mr.peak_shaving.address, on_value:mr.peak_shaving.on_value, off_value:mr.peak_shaving.off_value } : {},
        limit:filled(mr.limit.address) ? { address:mr.limit.address, unit_w:String(mr.limit.unit_w).replace(",", ".") } : {},
      };
      const ok = await this.call("configure", payload);
      if (ok) { this.draft = null; this.view = "main"; this.toast = { text:"Збережено на сервері.", ok:true, at:Date.now() }; this.render(); }
    }

    // ---------- markup
    render() {
      if (!this.config) return;
      const st = this.st;
      let body;
      if (!this._hass) body = `<p class="note">Завантаження…</p>`;
      else if (!st) body = `<div class="alert">Не знайдено <b>${esc(this.config.entity)}</b>. Додайте інтеграцію: «Налаштування → Пристрої та служби → Додати інтеграцію → ТЕХНіКА Генератор».</div>`;
      else if (this.view === "pick") body = this.pickHtml();
      else if (this.view === "settings") body = this.settingsHtml();
      else body = this.mainHtml();
      const toast = this.toast ? `<div class="toast${this.toast.ok ? " ok" : ""}" role="status">${esc(this.toast.text)}</div>` : "";
      this.shadowRoot.innerHTML = `<style>${CSS}</style><ha-card><div class="wrap">${body}${toast}</div></ha-card>`;
      if (this.view === "pick") this.shadowRoot.querySelector("[data-search]")?.focus({ preventScroll:true });
    }

    entityName(id) { return this._hass.states[id]?.attributes?.friendly_name || id; }
    entityValue(id) {
      const s = this._hass.states[id];
      if (!s) return "немає";
      const v = { on:"увімк.", off:"вимк.", unavailable:"недоступно", unknown:"невідомо" }[s.state] ?? s.state;
      return `${String(v).slice(0, 14)}${s.attributes?.unit_of_measurement ? ` ${s.attributes.unit_of_measurement}` : ""}`;
    }
    entityDevice(id) {
      const dev = this._hass.entities?.[id]?.device_id;
      return dev ? deviceName(this._hass, dev) : "";
    }

    mainHtml() {
      const manual = this.uiMode === "manual";
      const title = esc(this.config.title || "Генератор");
      const top = `<div class="topbar"><span class="ttl">${title}</span>
        <div class="modes" role="group" aria-label="Режим плитки"><button data-act="ui-mode" data-m="auto" aria-pressed="${!manual}">Авто</button>
          <button data-act="ui-mode" data-m="manual" aria-pressed="${manual}">Ручний</button></div>
        <button class="icon-btn sm" data-act="gear" aria-label="Налаштування"><ha-icon icon="mdi:cog-outline"></ha-icon></button></div>`;
      return top + (manual ? this.manualHtml() : this.autoHtml());
    }

    autoHtml() {
      const a = this.a, phase = this.st.state, tone = TONE[phase] || "idle";
      const sim = a.simulation !== false;
      const missing = (a.missing || []).length;
      const icon = phase === "scheduled" ? CLOCK_ICON : phase === "error" ? WARN_ICON : GEN_ICON;
      if (missing && !sim) {
        return `<div class="setup"><div class="ico">${GEN_ICON}</div><div><b>Плавний сценарій</b><span>Ще не налаштовано: прив’яжіть сутності</span></div>
          <button class="b main" data-act="gear">Налаштувати</button></div>${this.gfHtml()}`;
      }
      const factor = a.config?.parallel_factor || 1;
      const target = a.target_w;
      const pct = target ? Math.max(0, Math.min(1, (a.limit_w ?? 0) / target)) : 0;
      const value = ACTIVE.has(phase) && a.power_w != null
        ? `<div class="val"><b>${kw1(a.power_w)}</b><small> / ${kw1(a.total_limit_w)} кВт</small></div>` : "";
      const head = `<div class="head"><div class="ico" data-tone="${tone}">${icon}</div>
        <button class="name" data-act="details" aria-expanded="${this.details}">
          ${sim ? `<span class="badge">ІМІТАЦІЯ</span>` : ""}<span class="line big" data-tone="${tone}" data-line>${esc(this.lineText())}</span></button>
        ${value}</div>`;
      const bar = (phase === "ramping" || phase === "unloading") && target
        ? `<div class="bar" data-tone="${tone}" aria-hidden="true"><i style="width:${(pct * 100).toFixed(0)}%"></i></div>` : "";
      const armedRow = (label) => `<div class="btns"><button class="b main s3 armed" data-act="${this.armed}">${label}</button><button class="b" data-act="disarm">Ні</button></div>`;
      let btns = "";
      if (phase === "off") {
        if (this.more) btns = this.moreHtml();
        else if (this.armed === "start-now") btns = armedRow("Точно запустити?");
        else if (this.armed === "start-hour") btns = armedRow("Точно на 1 год?");
        else btns = `<div class="btns"><button class="b main s2" data-act="start-now">Запустити</button>
          <button class="b" data-act="start-hour">1 год</button><button class="b" data-act="more" aria-expanded="false">Ще…</button></div>`;
      } else if (phase === "scheduled") {
        btns = `<div class="btns"><button class="b danger s4${this.armed === "cancel" ? " armed" : ""}" data-act="cancel">${this.armed === "cancel" ? "Так, скасувати" : "Скасувати запуск"}</button></div>`;
      } else if (phase === "error") {
        const canStop = a.target_w != null;
        btns = `<div class="btns">${canStop ? `<button class="b stop s2${this.armed === "stop" ? " armed" : ""}" data-act="stop">${this.armed === "stop" ? "Точно зупинити?" : "Плавна зупинка"}</button>` : ""}
          <button class="b danger ${canStop ? "" : "s3"}${this.armed === "reset" ? " armed" : ""}" data-act="reset">${this.armed === "reset" ? "Так, скинути" : "Скинути"}</button>
          <button class="b" data-act="journal">Журнал</button></div>`;
      } else if (STOPPING.has(phase)) {
        btns = sim
          ? `<div class="btns"><button class="b s2" data-act="details" aria-expanded="${this.details}">${this.details ? "Сховати" : "Подробиці"}</button>
            <button class="b danger s2${this.armed === "reset" ? " armed" : ""}" data-act="reset">${this.armed === "reset" ? "Точно скинути?" : "Скинути імітацію"}</button></div>`
          : `<div class="btns"><button class="b s4" data-act="details" aria-expanded="${this.details}">${this.details ? "Сховати подробиці" : "Подробиці"}</button></div>`;
      } else {
        btns = `<div class="btns"><button class="b stop s3${this.armed === "stop" ? " armed" : ""}" data-act="stop">${this.armed === "stop" ? "Точно зупинити?" : "Плавна зупинка"}</button>
          <button class="b" data-act="details" aria-expanded="${this.details}">${this.details ? "Сховати" : "Подробиці"}</button></div>`;
      }
      return `${head}${bar}${btns}${this.gfHtml()}${this.details ? this.detailsHtml() : ""}`;
    }

    // ---------- manual mode: Master is controlled, Slave is only read (it follows the Master by itself)
    mRegs() { return this.a.config?.manual_registers || {}; }
    mSlaves() {
      const master = this.gfCfg()?.device;
      return (this.a.config?.devices || []).filter((d) => d && d !== master);
    }
    async mRead() {
      const cfg = this.gfCfg();
      if (!this._hass || this.mReading) return;
      this.mReading = true;
      this.mAt = Date.now();
      try {
        if (cfg) {
          await this.gfRead();
          const regs = this.mRegs(), master = cfg.device, jobs = [];
          for (const slave of this.mSlaves()) jobs.push([slave, cfg.address]);
          for (const r of [regs.peak_shaving, regs.limit]) {
            if (!r) continue;
            jobs.push([master, r.address]);
            for (const slave of this.mSlaves()) jobs.push([slave, r.address]);
          }
          // One by one: the data logger answers one request at a time.
          for (const [device, address] of jobs) {
            const key = `${device}:${address}`;
            try { this.rv[key] = { value:await readRegister(this._hass, { device, address }), error:"", at:Date.now() }; }
            catch (err) { this.rv[key] = { value:null, error:err?.message || String(err), at:Date.now() }; }
          }
        }
      } finally { this.mReading = false; this.mAt = Date.now(); }
      if (this.view === "main") this.render();
    }
    rvOf(device, address) { return this.rv[`${device}:${address}`]; }
    // Slave value of a register: one value when every Slave shows the same, or the reason it is not known.
    mSlaveValue(address) {
      const slaves = this.mSlaves();
      if (!slaves.length) return { none:true };
      const reads = slaves.map((d) => this.rvOf(d, address));
      if (reads.some((r) => !r)) return { reading:true };
      if (reads.some((r) => r.error)) return { error:reads.find((r) => r.error).error };
      const values = [...new Set(reads.map((r) => r.value))];
      return values.length === 1 ? { value:values[0] } : { mixed:true };
    }
    mPeakActual() {
      const r = this.mRegs().peak_shaving, cfg = this.gfCfg();
      if (!r || !cfg) return "";
      const v = this.rvOf(cfg.device, r.address);
      return v && !v.error ? regStateOf(r, v.value) : "";
    }
    mPeakShown() { return this.mdraft?.peak ?? (this.mPeakActual() === "on"); }
    mLimitActual() {
      const r = this.mRegs().limit, cfg = this.gfCfg();
      if (!r || !cfg) return null;
      const v = this.rvOf(cfg.device, r.address);
      return v && !v.error && v.value != null ? (v.value * r.unit_w) / 1000 : null;
    }
    mLimitShown() { return this.mdraft?.limit ?? this.mLimitActual(); }
    mDraft() { if (!this.mdraft) this.mdraft = { peak:null, limit:null, base:{ peak:this.mPeakActual(), limit:this.mLimitActual() } }; return this.mdraft; }
    mChanges() {
      const d = this.mdraft;
      if (!d) return { peak:false, limit:false };
      const peak = d.peak != null && (d.peak ? "on" : "off") !== this.mPeakActual();
      const actual = this.mLimitActual();
      const limit = d.limit != null && actual != null && Math.abs(d.limit - actual) > 1e-6;
      return { peak, limit };
    }
    async mSave() {
      const cfg = this.gfCfg(), regs = this.mRegs(), d = this.mdraft, ch = this.mChanges();
      if (!cfg || !d || (!ch.peak && !ch.limit) || this.mBusy || BUSY_PHASES.has(this.st?.state)) return;
      this.mBusy = true; this.toast = null; this.mNote = "Записую в Master…"; this.render();
      const dev = cfg.device, readM = async (r) => readRegister(this._hass, { device:dev, address:r.address });
      try {
        // Read again right before writing: write only over the value the change was made from.
        if (ch.peak) {
          const now = regStateOf(regs.peak_shaving, await readM(regs.peak_shaving));
          if (now !== d.base.peak) throw new Error(now === "unknown" ? `у регістрі Peak Shaving невідоме значення; нічого не записано` : "Peak Shaving змінився, перевірте ще раз; нічого не записано");
        }
        let raw = null;
        if (ch.limit) {
          const now = await readM(regs.limit);
          if (d.base.limit == null || Math.abs((now * regs.limit.unit_w) / 1000 - d.base.limit) > 1e-6) throw new Error("ліміт змінився, перевірте ще раз; нічого не записано");
          raw = Math.round((d.limit * 1000) / regs.limit.unit_w);
          if (!Number.isFinite(raw) || raw < 0 || raw > 65535) throw new Error("ліміт поза межами регістра; нічого не записано");
        }
        const wantPeak = d.peak ? "on" : "off";
        if (ch.peak) await writeRegister(this._hass, { device:dev, address:regs.peak_shaving.address }, wantPeak === "on" ? regs.peak_shaving.on_value : regs.peak_shaving.off_value);
        if (ch.limit) await writeRegister(this._hass, { device:dev, address:regs.limit.address }, raw);
        this.mNote = "Записано, перевіряю Master…"; this.render();
        const ok = await verifyWrite(async () => {
          this.mAt = 0; await this.mRead();
          const peakOk = !ch.peak || this.mPeakActual() === wantPeak;
          const limitOk = !ch.limit || this.rvOf(dev, regs.limit.address)?.value === raw;
          return peakOk && limitOk ? "ok" : "";
        }, "ok");
        if (ok) { this.mdraft = null; this.mNote = ""; this.toast = { text:"Записано в Master.", ok:true, at:Date.now() }; }
        else this.toast = { text:"Після запису Master показує інше значення; зміну не скасовано, перевірте інвертор.", ok:false };
      } catch (err) { this.toast = { text:`Не записано: ${err?.message || err}`, ok:false }; }
      this.mBusy = false; this.mNote = "";
      this.render();
    }
    // Power of the generator from the bound sensors, split by inverter (works the same with the simulation on).
    mPower() {
      const ents = this.a.config?.entities || {}, master = this.gfCfg()?.device;
      const watts = (id) => {
        const st = this._hass.states[id], v = Number(st?.state);
        if (!st || !Number.isFinite(v)) return null;
        return String(st.attributes?.unit_of_measurement || "").toLowerCase() === "kw" ? v * 1000 : v;
      };
      let total = null, m = null, sl = null, split = Boolean(master);
      for (const id of ents.power || []) {
        const w = watts(id);
        if (w == null) continue;
        total = (total || 0) + w;
        const dev = this._hass.entities?.[id]?.device_id;
        if (!dev) split = false;
        else if (dev === master) m = (m || 0) + w;
        else sl = (sl || 0) + w;
      }
      const conn = (ents.connected || []).map((id) => this._hass.states[id]?.state);
      const volt = (ents.voltage || []).map(watts).find((v) => v != null);
      return { total, master:split ? m : null, slave:split ? sl : null, connected:conn.some((x) => x === "on" || x === "true"), voltage:volt ?? null };
    }
    ringSvg(p, running) {
      const settings = this.a.config?.settings || {}, factor = this.a.config?.parallel_factor || 1;
      const scale = Math.max(1000, (settings.max_target || DEFAULT_MAX_TARGET) * factor, p.total || 0);
      const len = (w) => Math.max(0, Math.min(75, (75 * (w || 0)) / scale));
      const split = p.master != null || p.slave != null;
      const lm = split ? len(p.master) : len(p.total), ls = split ? Math.min(75 - lm, len(p.slave)) : 0;
      const gap = lm > 0 && ls > 0 ? 3.5 : 0;
      const arc = (color, l, off) => l > 0.3 ? `<circle class="arc" cx="68" cy="68" r="58" pathLength="100" stroke="${color}" stroke-dasharray="${l.toFixed(1)} 100" stroke-dashoffset="${(-off).toFixed(1)}"/>` : "";
      return `<svg class="ring" viewBox="0 0 136 124" role="img" aria-label="Генератор ${running ? "працює" : "зупинений"}">
        <g fill="none" stroke-width="9" stroke-linecap="round" transform="rotate(135 68 68)">
          <circle cx="68" cy="68" r="58" pathLength="100" stroke="var(--g-edge)" stroke-dasharray="75 100"/>
          ${arc("var(--g-off)", ls, lm + gap)}${arc("var(--g-red)", lm, 0)}</g>
        <g transform="translate(31 28)"><g class="sm" fill="var(--g-off)"><circle cx="53" cy="17" r="4.5"/><circle cx="53" cy="17" r="4.5"/><circle cx="53" cy="17" r="4.5"/></g>
          <g class="bd"><path d="M18 30V24a4 4 0 0 1 4-4h18a4 4 0 0 1 4 4v6" fill="none" stroke="var(--g-muted)" stroke-width="3.5"/>
            <rect x="50" y="19" width="6" height="13" rx="2" fill="var(--g-muted)"/><rect class="body" x="8" y="29" width="58" height="29" rx="7"/>
            <path d="M27 33 18 45h7l-3 9 11-13h-7z" fill="#fff"/><path d="M43 38h15M43 43.5h15M43 49h15" stroke="#fff" stroke-width="2.6" stroke-linecap="round"/>
            <rect x="14" y="58" width="9" height="5" rx="2" fill="var(--g-muted)"/><rect x="51" y="58" width="9" height="5" rx="2" fill="var(--g-muted)"/></g></g></svg>`;
    }
    // Grey Slave indicator: on/off, a clock while it has not followed the Master yet, «?» when it cannot be read.
    slaveSw(state, master, label) {
      if (state === "none") return "";
      if (state !== "on" && state !== "off") return `<span class="sw s q" role="img" aria-label="${esc(label)}: не прочитано"><i><ha-icon icon="mdi:help"></ha-icon></i></span>`;
      const same = state === master;
      return `<span class="sw s${state === "on" ? " on" : ""}" role="img" aria-label="${esc(label)} Slave ${state === "on" ? "увімкнено" : "вимкнено"}${same ? "" : ", ще не підхопив"}">
        <i><ha-icon icon="${same ? "mdi:power" : "mdi:clock-outline"}"></ha-icon></i></span>`;
    }
    manualHtml() {
      const cfg = this.gfCfg(), regs = this.mRegs(), slaves = this.mSlaves(), solo = !slaves.length;
      const busy = BUSY_PHASES.has(this.st?.state), p = this.mPower();
      const zero = this.a.config?.settings?.zero_power ?? 500;
      const known = p.total != null;
      const running = p.connected || (known && p.total > zero);
      const status = !known && !p.connected ? "Немає даних про потужність" : running ? `Працює${p.voltage != null ? ` · ${Math.round(p.voltage)} В` : ""}` : "Зупинений";
      const gen = `<div class="gen${running ? "" : " off"}">${this.ringSvg(p, running)}
        <div class="gen-info"><div class="pw"><b>${kw1(p.total)}</b> <small>кВт</small></div>
          <div class="gst" data-on="${running}">${esc(status)}</div>
          <div class="legend"><i></i><span>Master</span><span>${kw1(p.master)}</span>
            ${solo ? "" : `<i class="s"></i><span class="s">Slave</span><span class="s">${kw1(p.slave)}</span>`}</div></div></div>`;
      if (!cfg) {
        return `${gen}<div class="alert warn">Для ручного режиму виберіть інвертор Master: шестерня → «Кнопка GenForce».</div>`;
      }
      // GenForce: Master red switch, Slave grey; toggles at once after a second press.
      const gm = this.gfState(), mOn = gm === "on", mKnown = gm === "on" || gm === "off";
      const sv = this.mSlaveValue(cfg.address);
      const gs = sv.none ? "none" : sv.value != null ? regStateOf(cfg, sv.value) : "";
      const ask = this.armed === "mgf";
      const gText = ask ? "Натисніть ще раз" : gm === "on" ? "Увімкнено" : gm === "off" ? "Вимкнено" : gm === "unknown" ? `Невідомо (${this.gf.value})` : gm === "error" ? "Не прочитано" : "Читаю…";
      const gfRow = `<div class="mrow mhead"><span></span><span class="c m">Master</span>${solo ? "" : `<span class="c s">Slave</span>`}</div>
        <button class="gfrow${ask ? " ask" : ""}" data-act="mgf" role="switch" aria-checked="${mOn}" aria-label="GenForce" ${busy || this.mBusy || !mKnown ? "disabled" : ""}>
          <span class="mrow"><span class="mlab"><b>GenForce</b><small aria-live="polite">${esc(gText)}</small></span>
            <span class="sw m${mOn ? " on" : ""}"><i><ha-icon icon="mdi:power"></ha-icon></i></span>${this.slaveSw(gs, gm, "GenForce")}</span></button>`;
      const notes = [];
      if (gm === "error") notes.push(`Master: не вдалося прочитати регістр ${cfg.address} — ${this.gf.error}`);
      if (!solo && sv.error) notes.push(`Slave: не вдалося прочитати регістр ${cfg.address} — ${sv.error}`);
      if (!solo && gs === "unknown") notes.push(`Slave: у регістрі ${cfg.address} значення ${sv.value} — стан невідомий`);
      if (!solo && sv.mixed) notes.push("Slave: інвертори показують різні значення GenForce");
      // Peak Shaving
      const ch = this.mChanges(), lock = busy || this.mBusy;
      let peakRow;
      if (!regs.peak_shaving) peakRow = `<div class="mrow mline"><span class="mlab">Peak Shaving</span><span class="wide">регістр не знайдено</span></div>`;
      else {
        const actual = this.mPeakActual(), shown = this.mPeakShown(), ps = this.mSlaveValue(regs.peak_shaving.address);
        const pss = ps.none ? "none" : ps.value != null ? regStateOf(regs.peak_shaving, ps.value) : "";
        peakRow = `<div class="mrow mline"><span class="mlab">Peak Shaving${actual === "unknown" ? "<small>невідоме значення</small>" : ""}</span>
          <button class="sw m${shown ? " on" : ""}" data-act="m-peak" role="switch" aria-checked="${shown}" aria-label="Peak Shaving, Master" ${lock || (actual !== "on" && actual !== "off") ? "disabled" : ""}><i><ha-icon icon="mdi:power"></ha-icon></i></button>
          ${this.slaveSw(pss, actual, "Peak Shaving")}</div>`;
      }
      // Limit, kW, step 1
      let limRow;
      if (!regs.limit) limRow = `<div class="mrow mline"><span class="mlab">Ліміт, кВт</span><span class="wide">регістр не знайдено</span></div>`;
      else {
        const actual = this.mLimitActual(), shown = this.mLimitShown();
        const ls = this.mSlaveValue(regs.limit.address);
        const sk = ls.value != null ? (ls.value * regs.limit.unit_w) / 1000 : null;
        const num = (v) => v == null ? "—" : String(Math.round(v * 10) / 10).replace(".", ",");
        const slaveCell = solo ? "" : `<span class="sval">${ls.error ? "?" : ls.mixed ? "різні" : num(sk)}${sk != null && actual != null && Math.abs(sk - actual) > 1e-6 ? `<ha-icon icon="mdi:clock-outline" aria-label="ще не підхопив"></ha-icon>` : ""}</span>`;
        limRow = `<div class="mrow mline"><span class="mlab">Ліміт, кВт</span>
          <span class="step"><button class="st" data-act="m-lim" data-d="-1" aria-label="Менше" ${lock || shown == null || shown <= 0 ? "disabled" : ""}><ha-icon icon="mdi:minus"></ha-icon></button>
            <b class="${ch.limit ? "chg" : ""}">${num(shown)}</b>
            <button class="st" data-act="m-lim" data-d="1" aria-label="Більше" ${lock || shown == null || shown >= 100 ? "disabled" : ""}><ha-icon icon="mdi:plus"></ha-icon></button></span>
          ${slaveCell}</div>`;
      }
      const changed = ch.peak || ch.limit;
      let fm = "";
      if (this.mNote) fm = this.mNote;
      else if (changed) fm = ch.limit ? `Ліміт: зараз ${String(Math.round(this.mLimitActual() * 10) / 10).replace(".", ",")} кВт, буде ${this.mdraft.limit} кВт` : "Зміну ще не записано";
      else if (!solo && (regs.peak_shaving || regs.limit)) {
        const follow = [regs.peak_shaving && this.mSlaveValue(regs.peak_shaving.address).value === this.rvOf(cfg.device, regs.peak_shaving.address)?.value,
          regs.limit && this.mSlaveValue(regs.limit.address).value === this.rvOf(cfg.device, regs.limit.address)?.value].filter((x) => x !== null && x !== undefined);
        fm = follow.every(Boolean) ? "Slave повторює Master" : "Чекаю, поки Slave підхопить…";
      }
      const fb = changed ? `<div class="fb"><button class="ab cn" data-act="m-cancel" ${this.mBusy ? "disabled" : ""}><ha-icon icon="mdi:close"></ha-icon>Скасувати</button>
        <button class="ab sv" data-act="m-save" ${lock ? "disabled" : ""}><ha-icon icon="mdi:check"></ha-icon>Записати</button></div>` : "";
      if (busy) notes.push("Іде плавний сценарій — ручне керування заблоковано до його завершення.");
      const reread = gm === "error" || gm === "unknown" || (!solo && (sv.error || gs === "unknown"))
        ? `<div class="btns"><button class="b s4" data-act="m-read">Прочитати ще раз</button></div>` : "";
      return `<div class="${solo ? "solo" : ""}" style="display:grid;gap:8px">${gen}${gfRow}${peakRow}<div class="msep"></div>${limRow}
        ${fm ? `<div class="fm" aria-live="polite">${esc(fm)}</div>` : ""}${fb}
        ${notes.map((n) => `<p class="note">${esc(n)}</p>`).join("")}${reread}</div>`;
    }

    moreHtml() {
      const plan = this.mode === "for"
        ? `Робота ${mins(this.duration)} від підтвердженого підключення, потім плавна зупинка.`
        : `Запуск о ${this.hhmm(this.now() + this.delay * 60)} (через ${mins(this.delay)}), робота ${mins(this.duration)}, потім плавна зупинка.`;
      const armed = this.armed === "start-more";
      return `<div class="seg" role="group" aria-label="Режим">
          <button data-act="mode" data-mode="for" aria-pressed="${this.mode === "for"}">На час</button>
          <button data-act="mode" data-mode="later" aria-pressed="${this.mode === "later"}">Через…</button></div>
        ${this.mode === "later" ? `<div class="stepper"><span>Затримка</span><button data-act="del" data-d="-30" aria-label="Менше">−</button><b>${mins(this.delay)}</b><button data-act="del" data-d="30" aria-label="Більше">+</button></div>` : ""}
        <div class="stepper"><span>Тривалість</span><button data-act="dur" data-d="-30" aria-label="Менше">−</button><b>${mins(this.duration)}</b><button data-act="dur" data-d="30" aria-label="Більше">+</button></div>
        <div class="summary">${esc(plan)}</div>
        <div class="btns"><button class="b main s3${armed ? " armed" : ""}" data-act="start-more">${armed ? "Точно?" : this.mode === "later" ? "Запланувати" : "Запустити"}</button>
          <button class="b" data-act="more">Назад</button></div>`;
    }

    detailsHtml() {
      const a = this.a, phase = this.st.state;
      const factor = a.config?.parallel_factor || 1, settings = a.config?.settings || {}, target = a.target_w;
      const journal = (a.journal || []).slice().reverse();
      return `<div class="tiles">
          <div class="tile"><span>Межа зараз</span><b>${kw(a.total_limit_w)}<small>кВт</small></b><em>${factor > 1 ? `ліміт ${kw(a.limit_w)} кВт × ${factor}` : "ліміт Gen Shaving"}</em></div>
          <div class="tile"><span>Фактично</span><b>${kw(a.power_w)}<small>кВт</small></b><em>${a.connected ? "генератор підключено" : a.connected === false ? "не підключено" : "немає даних"}</em></div>
          <div class="tile"><span>Ціль</span><b>${kw(target != null ? target * factor : null)}<small>кВт</small></b><em>${target != null ? "збережена на сеанс" : "поточний ліміт при старті"}</em></div>
          <div class="tile"><span>Сходинка</span><b>${a.steps ? `${a.step} / ${a.steps}` : "—"}</b><em>крок ${kw((settings.step || 0) * factor)} кВт · ${settings.interval || "—"} с</em></div>
        </div>
        ${a.message && phase !== "error" ? `<p class="note">${esc(a.message)}</p>` : ""}
        ${phase === "error" ? `<p class="note">${a.simulation !== false ? "В імітації «Скинути» повертає все в початковий стан." : "Скинути помилку можна, коли генератор від’єднано, а ліміт повернуто до цілі."}</p>` : ""}
        <details data-journal${this.journalOpen ?? (phase === "error") ? " open" : ""}><summary>Журнал · ${journal.length}</summary>
          <div class="journal">${journal.map((j) => `<div data-kind="${esc(j.kind)}"><time>${this.hhmmss(j.at)}</time><span>${esc(j.text)}</span></div>`).join("") || `<p class="note">Подій ще немає.</p>`}</div>
          <p class="note">Повна історія — у «Журнал подій» Home Assistant.</p></details>
        <div class="foot"><span>ТЕХНіКА Генератор</span><span>v${esc(a.version || VERSION)}</span></div>`;
    }

    // ---------- settings
    entRow(slot, id, removable) {
      const dev = this.entityDevice(id);
      return `<div class="ent"><span>${esc(this.entityName(id))}<small>${esc(id)}${dev ? ` · ${esc(dev)}` : ""}</small></span>
        <em>${esc(this.entityValue(id))}</em>${removable ? `<button class="x" data-act="unbind" data-slot="${slot.key}" ${slot.multi ? `data-id="${esc(id)}"` : ""} aria-label="Прибрати ${esc(this.entityName(id))}">×</button>` : ""}</div>`;
    }
    slotHtml(slot) {
      const d = this.draft, val = d.entities[slot.key];
      const ids = slot.multi ? (val || []) : (val ? [val] : []);
      const p = d.plan[slot.key] || { ids:[], probable:[] };
      const head = (tag) => `<div class="slot-head"><b>${esc(slot.label)}</b>${tag}</div>`;
      if (ids.length) {
        const more = slot.multi ? `<div class="acts">${p.ids.length ? `<button class="b take" data-act="take" data-slot="${slot.key}" data-ids="${esc(p.ids.join(","))}">+ ще ${p.ids.length} знайдено</button>` : ""}
          <button class="b" data-act="pick" data-slot="${slot.key}">+ Додати</button></div>`
          : `<div class="acts"><button class="b" data-act="pick" data-slot="${slot.key}">Змінити</button></div>`;
        return `<div class="slot" data-state="set">${head(`<small>${slot.multi && ids.length > 1 ? `${ids.length} шт.` : "вибрано"}</small>`)}
          ${ids.map((id) => this.entRow(slot, id, true)).join("")}${more}</div>`;
      }
      if (p.ids.length) {
        const label = p.ids.length > 1 ? `✓ ${p.ids.length} ШТ.` : "✓ НАЙКРАЩЕ";
        return `<div class="slot" data-state="best" data-need="${Boolean(slot.need)}">${head(`<em>${label}</em>`)}
          ${p.ids.map((id) => this.entRow(slot, id, false)).join("")}
          ${slot.key === "power" && p.ids.length > 1 ? `<span class="why">складаються в одну суму</span>` : ""}
          <div class="acts"><button class="b take" data-act="take" data-slot="${slot.key}" data-ids="${esc(p.ids.join(","))}">${p.ids.length > 1 ? "Взяти всі" : "Взяти"}</button>
          <button class="b" data-act="pick" data-slot="${slot.key}">Інша</button></div></div>`;
      }
      const first = p.probable[0];
      if (first) {
        const why = slot.key === "force"
          ? `Точного збігу «Gen Force» немає. Ймовірно: «${this.entityName(first.id)}». Перевірте, що це саме примусовий запуск генератора.`
          : `Точного збігу немає. Ймовірно: «${this.entityName(first.id)}».`;
        return `<div class="slot" data-state="probable" data-need="${Boolean(slot.need)}">${head(`<em>ПЕРЕВІРТЕ</em>`)}
          <span class="why">${esc(why)}</span>${this.entRow(slot, first.id, false)}
          <div class="acts"><button class="b take" data-act="take" data-slot="${slot.key}" data-ids="${esc(first.id)}">Взяти цю</button>
          <button class="b" data-act="pick" data-slot="${slot.key}">Вибрати іншу</button></div></div>`;
      }
      const why = slot.key === "force"
        ? "Не знайдено. У деяких профілях Solarman Gen Force немає — тоді потрібна окрема сутність-перемикач для нього."
        : slot.need ? "Не знайдено. Виберіть вручну." : "Не знайдено. Можна пропустити.";
      return `<div class="slot" data-state="none" data-need="${Boolean(slot.need)}">${head(`<small>${esc(slot.hint)}</small>`)}
        <span class="why">${esc(why)}</span>
        <div class="acts"><button class="b" data-act="pick" data-slot="${slot.key}">Вибрати вручну</button></div></div>`;
    }

    settingsHtml() {
      const d = this.ensureDraft();
      const locked = this.st.state !== "off";
      const offer = AUTO.filter((s) => this.isEmpty(s.key) && d.plan[s.key]?.ids.length).length;
      const need = AUTO.filter((s) => s.need);
      const ready = need.filter((s) => !this.isEmpty(s.key) || d.plan[s.key]?.ids.length).length;
      const name = (id) => deviceName(this._hass, id) || `Інвертор ${d.found.indexOf(id) + 1}`;
      const devs = d.found.length ? `<h3>Інвертори з генератором (знайдено ${d.found.length})</h3>
        <div class="devs" role="group" aria-label="Інвертори з генератором">${d.found.map((id) => `<button class="dev" data-act="sys" data-id="${esc(id)}" aria-pressed="${d.devices.includes(id)}">${d.devices.includes(id) ? "✓ " : ""}${esc(name(id))}</button>`).join("")}</div>
        <p class="note">${d.found.length > 1 ? "Увімкніть лише ті інвертори, до яких підключено генератор. " : ""}${d.devices.length > 1 ? "Потужність і підключення беруться з усіх увімкнених." : ""}</p>
        ${d.devices.length > 1 ? `<h3>Master</h3><div class="devs" role="group" aria-label="Master">${d.devices.map((id) => `<button class="dev" data-act="master" data-id="${esc(id)}" aria-pressed="${id === d.master}">${esc(name(id))}</button>`).join("")}</div>
          <p class="note">Ліміт, Gen Force і напруга беруться з Master.</p>` : ""}
        ${d.pruneNote ? `<div class="alert warn">${esc(d.pruneNote)}</div>` : ""}` : "";
      const auto = offer ? `<div class="auto"><div><b>Автопідбір: ${ready} з ${need.length} обов’язкових</b><span>Зелені — впевнені збіги. Жовті перевірте самі.</span></div>
        <button class="b" data-act="accept-all">Прийняти зелені</button></div>` : "";
      const num = (n) => `<label class="num"><span>${esc(n.label)}, ${esc(n.unit)}</span><input inputmode="decimal" data-num="${n.key}" value="${esc(d.settings[n.key] ?? "")}">${n.hint ? `<small>${esc(n.hint)}</small>` : ""}</label>`;
      return `<div class="top"><button class="icon-btn" data-act="back" aria-label="Назад">${BACK}</button><h2>Налаштування<small>ТЕХНіКА Генератор · v${esc(VERSION)}</small></h2>
          ${d.simulation ? `<span class="badge">ІМІТАЦІЯ</span>` : ""}</div>
        ${locked ? `<div class="alert warn">Сценарій зараз активний — змінити налаштування можна після зупинки.</div>` : ""}
        ${devs}${auto}
        <h3>Обов’язкові</h3>${SLOTS.filter((s) => s.need).map((s) => this.slotHtml(s)).join("")}
        <h3>Необов’язкові</h3>${SLOTS.filter((s) => !s.need && !s.extra).map((s) => this.slotHtml(s)).join("")}
        <details${SLOTS.some((s) => s.extra && !this.isEmpty(s.key)) ? " open" : ""}><summary>Додатково: окреме читання ліміту й Gen Force</summary>
          <div class="list">${SLOTS.filter((s) => s.extra).map((s) => this.slotHtml(s)).join("")}</div></details>
        <h3>Кнопка GenForce</h3>
        <div class="slot" data-state="${d.forceButton.device ? "set" : "none"}">
          <div class="slot-head"><b>Червона кнопка в плитці</b><small>без сценарію, лише один регістр</small></div>
          <label class="num"><span>Інвертор (пристрій Solarman)</span><select class="sel" data-fb="device">
            <option value="">— без кнопки GenForce —</option>
            ${solarmanDevices(this._hass).map((x) => `<option value="${esc(x.id)}" ${x.id === d.forceButton.device ? "selected" : ""}>${esc(x.name)}</option>`).join("")}</select></label>
          <div class="nums" style="grid-template-columns:repeat(3, minmax(0, 1fr))">
            <label class="num"><span>Регістр</span><input inputmode="numeric" data-fb="address" value="${esc(d.forceButton.address)}"></label>
            <label class="num"><span>Увімк.</span><input inputmode="numeric" data-fb="on_value" value="${esc(d.forceButton.on_value)}"></label>
            <label class="num"><span>Вимк.</span><input inputmode="numeric" data-fb="off_value" value="${esc(d.forceButton.off_value)}"></label></div>
          <span class="why">Пише в holding-регістр через Solarman. Адреса й значення залежать від моделі інвертора — перевірте біля обладнання. Інше значення в регістрі кнопка показує як «невідомо» й нічого не пише.</span>
        </div>
        <details${d.manualRegs.peak_shaving.address !== "" || d.manualRegs.limit.address !== "" ? " open" : ""}><summary>Ручний режим: регістри Peak Shaving і ліміту</summary>
          <div class="slot" data-state="none">
            <span class="why">Порожньо — плитка показує «регістр не знайдено» і нічого не пише. Вписуйте лише адреси, перевірені біля інвертора. Пише лише в Master (інвертор кнопки GenForce).</span>
            <div class="nums" style="grid-template-columns:repeat(3, minmax(0, 1fr))">
              <label class="num"><span>Peak Shaving: регістр</span><input inputmode="numeric" data-mr="peak_shaving.address" value="${esc(d.manualRegs.peak_shaving.address)}"></label>
              <label class="num"><span>Увімк.</span><input inputmode="numeric" data-mr="peak_shaving.on_value" value="${esc(d.manualRegs.peak_shaving.on_value)}"></label>
              <label class="num"><span>Вимк.</span><input inputmode="numeric" data-mr="peak_shaving.off_value" value="${esc(d.manualRegs.peak_shaving.off_value)}"></label></div>
            <div class="nums">
              <label class="num"><span>Ліміт: регістр</span><input inputmode="numeric" data-mr="limit.address" value="${esc(d.manualRegs.limit.address)}"></label>
              <label class="num"><span>Вт на одиницю</span><input inputmode="decimal" data-mr="limit.unit_w" value="${esc(d.manualRegs.limit.unit_w)}"><small>1 — регістр у ватах, 10 — у десятках ватів</small></label></div>
          </div></details>
        <h3>Числа</h3>
        <div class="nums">${NUMBERS.filter((n) => n.main).map(num).join("")}
          <label class="num"><span>Інверторів у паралелі</span><input inputmode="numeric" data-num="parallel_factor" value="${esc(d.parallel_factor)}"><small>для показу сумарної межі</small></label></div>
        ${d.targetNote ? `<p class="note">${esc(d.targetNote)}</p>` : ""}
        <div class="alert warn" data-warn ${this.unloadWarning() ? "" : "hidden"}>${esc(this.unloadWarning())}</div>
        <p class="note">Ліміти — значення, які записуються в Gen Shaving (у паралелі — у Master). Запуск можливий, лише якщо поточний ліміт не менший за старт і не більший за дозволену ціль.</p>
        <details${this.unloadWarning() ? " open" : ""}><summary>Додатково: пороги й очікування</summary><div class="nums">${NUMBERS.filter((n) => !n.main).map(num).join("")}</div></details>
        <div class="sim"><div><b>Імітація</b><small>${d.simulation ? "Увімкнено: усі кроки проходять без запису в інвертор." : "Вимкнено: команди йдуть в інвертор."}</small></div>
          <button class="switch" role="switch" aria-checked="${d.simulation}" data-act="sim" aria-label="Імітація"></button></div>
        ${!d.simulation && this.a.simulation !== false ? `<label class="confirm"><input type="checkbox" data-confirm ${d.confirmLive ? "checked" : ""}>
          <span>Я біля обладнання, перевірив сутності й числа і погоджуюсь на реальні команди Gen Force та Gen Shaving.</span></label>` : ""}
        <div class="btns"><button class="b main s4" data-act="save" ${locked ? "disabled" : ""}>Зберегти</button></div>`;
    }

    // ---------- picking one entity
    pickHtml() {
      const slot = SLOTS.find((s) => s.key === this.picking);
      if (!slot) { this.view = "settings"; return this.settingsHtml(); }
      return `<div class="top"><button class="icon-btn" data-act="back" aria-label="Назад">${BACK}</button><h2>${esc(slot.label)}<small>${esc(slot.hint)}</small></h2></div>
        <label class="search">Пошук: назва або сутність<input type="search" data-search placeholder="наприклад: generator" value="${esc(this.search)}" autocomplete="off"></label>
        <div class="list" data-list>${this.pickList()}</div>
        <label class="allf"><input type="checkbox" data-all ${this.allTypes ? "checked" : ""}>Показати всі сутності, без фільтра за типом</label>`;
    }

    pickList() {
      const slot = SLOTS.find((s) => s.key === this.picking);
      if (!slot || !this.draft) return "";
      const d = this.draft;
      const query = words(this.search);
      const bound = new Set([].concat(d.entities[slot.key] || []));
      const list = candidates(slot, this._hass, { self:this.config.entity, master:slot.master ? d.master : "", devices:d.devices, all:this.allTypes })
        .filter((c) => !bound.has(c.id))
        .filter((c) => { if (!query.length) return true; const t = `${c.st.attributes?.friendly_name ?? ""} ${c.id}`.toLowerCase(); return query.every((w) => t.includes(w)); });
      if (!list.length) return `<p class="note">Нічого не знайдено. Спробуйте інше слово або галочку нижче.</p>`;
      const bestIds = new Set((d.plan[slot.key]?.ids || []).filter((id) => !bound.has(id)));
      const best = list.filter((c) => bestIds.has(c.id));
      const similar = list.filter((c) => !bestIds.has(c.id) && (c.exact || c.probable || c.score >= 1.2)).slice(0, 6);
      const rest = list.filter((c) => !bestIds.has(c.id) && !similar.includes(c)).slice(0, 40);
      const hidden = list.length - best.length - similar.length - rest.length;
      const row = (c, isBest) => {
        const dev = this.entityDevice(c.id);
        return `<button class="pick${isBest ? " best" : ""}" data-act="choose" data-id="${esc(c.id)}"><span><b>${esc(c.st.attributes?.friendly_name || c.id)}</b>
          <small>${esc(c.id)}${dev ? ` · ${esc(dev)}` : ""}</small></span>${isBest ? `<i>Взяти</i>` : `<em>${esc(this.entityValue(c.id))}</em>`}</button>`;
      };
      const domains = this.allTypes ? "усі типи" : slot.domains.join(", ");
      return `${best.length ? `<h4 class="best">НАЙКРАЩЕ ЗБІГАЄТЬСЯ</h4>${best.map((c) => row(c, true)).join("")}` : ""}
        ${similar.length ? `<h4>ЙМОВІРНІ</h4>${similar.map((c) => row(c, false)).join("")}` : ""}
        ${rest.length ? `<h4>УСІ (${esc(domains)})</h4>${rest.map((c) => row(c, false)).join("")}` : ""}
        ${hidden > 0 ? `<p class="note">Ще ${hidden} — уточніть пошук.</p>` : ""}`;
    }
  }
  // For tests: the auto-pick functions without the DOM.
  TehnikaGeneratorCard.autopick = { SLOTS, words, scoreEntity, candidates, findInverters, guessMaster, guessSystem, planMatches };
  TehnikaGeneratorCard.timing = TIMING;


  // ---------- GenForce: one button, no algorithm
  // Two ways to switch Gen Force:
  //  · register (default when a device is set): writes one holding register of the inverter through the Solarman
  //    integration (write_multiple_registers) and reads it back (read_holding_registers). Only the two known values
  //    count; any other value is «unknown» and the button does nothing.
  //  · entity: a switch / input_boolean (config «entity», or the Gen Force chosen in the generator tile).
  // Locked while the soft scenario of the generator tile runs.
  const FORCE_CSS = `${CSS}
    .force-row { display:flex; align-items:center; gap:10px; }
    .force-row .name { min-width:0; }
    .force-row .b { flex:none; min-width:132px; }
    .force-row .b.on { background:var(--g-warn); border-color:var(--g-warn); color:#241a00; }`;
  const BUSY = new Set(["scheduled", ...ACTIVE]);
  const POLL_MS = 15000;
  const FORCE_DEFAULTS = { address:93, on_value:17, off_value:0 };
  class TehnikaGenForceCard extends HTMLElement {
    constructor() {
      super();
      this.attachShadow({ mode:"open" });
      this.armed = "";
      this.toast = null;
      this.reg = { value:null, error:"", at:0, reading:false };
      this.shadowRoot.addEventListener("click", (e) => this.onClick(e));
    }
    setConfig(config) {
      this.config = { status_entity:DEFAULT_ENTITY, ...FORCE_DEFAULTS, ...(config || {}) };
      this.reg = { value:null, error:"", at:0, reading:false };
      this.render();
      if (this._hass && this.isRegister()) this.readRegister();
    }
    static getStubConfig() { return { name:"GenForce" }; }
    static getConfigElement() { return document.createElement("tehnika-gen-force-card-editor"); }
    getCardSize() { return 1; }
    getGridOptions() { return { columns:6, min_columns:6 }; }
    isRegister() { return Boolean(this.config?.device) && this.config.mode !== "entity"; }
    set hass(hass) {
      const key = (h) => [h?.states?.[this.entityId(h)], h?.states?.[this.config?.status_entity]];
      const [f0, s0] = key(this._hass), [f1, s1] = key(hass);
      const first = !this._hass;
      this._hass = hass;
      this.toggleAttribute("dark", hass.themes?.darkMode === true);
      if (first && this.isRegister()) this.readRegister();
      if (!this.shadowRoot.innerHTML || f0 !== f1 || s0 !== s1) this.render();
    }
    connectedCallback() {
      this.timer = setInterval(() => {
        if (this.armed && Date.now() > this.armedUntil) { this.armed = ""; this.render(); }
        if (this.isRegister() && this._hass && !this.reg.reading && Date.now() - this.reg.at > POLL_MS
          && document.visibilityState !== "hidden") this.readRegister();
      }, 1000);
    }
    disconnectedCallback() { clearInterval(this.timer); }
    entityId(hass = this._hass) {
      return this.config?.entity || hass?.states?.[this.config?.status_entity]?.attributes?.config?.entities?.force || "";
    }
    num(key) { return Math.round(Number(this.config[key])); }
    // State of the register: "on", "off" or "unknown".
    regState(value = this.reg.value) {
      if (value == null) return "";
      return value === this.num("on_value") ? "on" : value === this.num("off_value") ? "off" : "unknown";
    }
    async readRegister() {
      if (!this._hass || this.reg.reading) return this.reg.value;
      this.reg.reading = true;
      try {
        const res = await this._hass.callWS({ type:"call_service", domain:"solarman", service:"read_holding_registers",
          service_data:{ device:this.config.device, address:this.num("address"), count:1 }, return_response:true });
        const data = res?.response || {};
        const raw = data[String(this.num("address"))] ?? data[this.num("address")];
        const value = Number(raw);
        if (raw == null || !Number.isFinite(value)) throw new Error("інвертор не повернув значення");
        this.reg = { value, error:"", at:Date.now(), reading:false };
        // The red «after the write» message goes away by itself once the register shows what was written.
        if (this.toast?.want && this.regState(value) === this.toast.want) this.toast = null;
      } catch (err) {
        this.reg = { value:null, error:err?.message || String(err), at:Date.now(), reading:false };
      }
      this.render();
      return this.reg.value;
    }
    async onClick(e) {
      const b = e.target.closest("[data-act]");
      if (!b || b.disabled) return;
      const act = b.dataset.act;
      if (act === "disarm") { this.armed = ""; return this.render(); }
      if (act === "reread") { this.reg.at = 0; return this.readRegister(); }
      if (act !== "toggle") return;
      const reg = this.isRegister();
      const current = reg ? this.regState() : this._hass.states[this.entityId()]?.state;
      if (current !== "on" && current !== "off") return this.render();
      const want = current === "on" ? "off" : "on";
      if (this.armed !== want) { this.armed = want; this.armedUntil = Date.now() + ARM_MS; return this.render(); }
      this.armed = "";
      if (this.busy()) return this.render();
      try {
        if (reg) {
          // Read again right before writing: write only over the exact value we expect.
          const fresh = this.regState(await this.readRegister());
          if (fresh !== current) throw new Error(fresh === "unknown" ? `у регістрі ${this.num("address")} невідоме значення ${this.reg.value}; нічого не змінено`
            : "стан змінився, перевірте ще раз; нічого не змінено");
          await this._hass.callService("solarman", "write_multiple_registers",
            { device:this.config.device, address:this.num("address"), values:[this.num(want === "on" ? "on_value" : "off_value")] });
          this.toast = { text:"Команду надіслано, перевіряю…", ok:true };
          this.render();
          const ok = await verifyWrite(async () => { this.reg.at = 0; return this.regState(await this.readRegister()); }, want);
          this.toast = ok ? null : { text:`Після запису регістр показує ${this.reg.value ?? "—"}; перевірте інвертор.`, ok:false, want };
        } else {
          const id = this.entityId();
          await this._hass.callService(id.split(".")[0], want === "on" ? "turn_on" : "turn_off", { entity_id:id });
          this.toast = null;
        }
      } catch (err) { this.toast = { text:`Не вдалося: ${err?.message || err}`, ok:false }; }
      this.render();
    }
    busy() { return BUSY.has(this._hass?.states?.[this.config.status_entity]?.state); }
    render() {
      if (!this.config) return;
      const hass = this._hass, reg = this.isRegister();
      const title = esc(this.config.name || "GenForce");
      let body;
      if (!hass) body = `<p class="note">Завантаження…</p>`;
      else {
        let state, line;
        if (reg) {
          state = this.regState();
          const addr = this.num("address");
          line = this.reg.error ? `Не вдалося прочитати регістр ${addr}: ${this.reg.error}`
            : state === "" ? "Читаю стан з інвертора…"
            : state === "unknown" ? `Невідомий стан: у регістрі ${addr} значення ${this.reg.value}`
            : state === "on" ? "Увімкнено: генератор запускається примусово" : "Вимкнено";
        } else {
          const id = this.entityId(), st = hass.states[id];
          if (!id) { this.paint(`<div class="alert warn">GenForce не налаштовано. Відкрийте «Редагувати картку» й виберіть інвертор (регістр) або сутність.</div>`); return; }
          if (!st) { this.paint(`<div class="alert">Не знайдено сутність <b>${esc(id)}</b>.</div>`); return; }
          state = st.state === "on" || st.state === "off" ? st.state : "unknown";
          line = state === "unknown" ? `Стан невідомий (${st.state})` : state === "on" ? "Увімкнено: генератор запускається примусово" : "Вимкнено";
        }
        const busy = this.busy(), known = state === "on" || state === "off", on = state === "on";
        const tone = this.reg.error || state === "unknown" ? "err" : on ? "run" : "idle";
        if (busy && known) line = `${on ? "Увімкнено" : "Вимкнено"} · іде плавний сценарій на плитці генератора`;
        const label = this.armed === "on" ? "Точно увімкнути?" : this.armed === "off" ? "Точно вимкнути?" : !known ? "Недоступно" : on ? "Вимкнути" : "Увімкнути";
        body = `<div class="force-row"><div class="ico" data-tone="${tone}">${GEN_ICON}</div>
            <div class="name" style="cursor:default"><b>${title}</b><span class="line" data-tone="${tone}">${esc(line)}</span></div>
            <button class="b ${on ? "on" : "main"}${this.armed ? " armed" : ""}" data-act="toggle" ${busy || !known ? "disabled" : ""}>${label}</button></div>
          ${this.armed ? `<div class="btns"><button class="b s4" data-act="disarm">Ні, не треба</button></div>` : ""}
          ${reg && (this.reg.error || state === "unknown") ? `<div class="btns"><button class="b s4" data-act="reread">Прочитати ще раз</button></div>` : ""}
          ${busy ? `<p class="note">Кнопка заблокована, доки плитка генератора виконує плавний запуск чи зупинку.</p>` : ""}`;
      }
      this.paint(body);
    }
    paint(body) {
      const toast = this.toast ? `<div class="toast${this.toast.ok ? " ok" : ""}" role="status">${esc(this.toast.text)}</div>` : "";
      this.shadowRoot.innerHTML = `<style>${FORCE_CSS}</style><ha-card><div class="wrap">${body}${toast}</div></ha-card>`;
    }
  }

  // Visual editor of the GenForce card («Редагувати картку»).
  class TehnikaGenForceEditor extends HTMLElement {
    constructor() {
      super();
      this.attachShadow({ mode:"open" });
      this.shadowRoot.addEventListener("change", (e) => this.onChange(e));
    }
    setConfig(config) { this.config = { ...config }; this.render(); }
    set hass(hass) { const first = !this._hass; this._hass = hass; if (first) this.render(); }
    solarmanDevices() {
      const ids = new Set(Object.values(this._hass?.entities || {}).filter((e) => e.platform === "solarman" && e.device_id).map((e) => e.device_id));
      return [...ids].map((id) => ({ id, name:deviceName(this._hass, id) || id })).sort((a, b) => a.name.localeCompare(b.name, "uk", { numeric:true }));
    }
    onChange(e) {
      const t = e.target, key = t.dataset.key;
      if (!key) return;
      const next = { ...this.config };
      let value = t.type === "radio" ? t.value : t.value.trim();
      if (["address", "on_value", "off_value"].includes(key)) value = value === "" ? undefined : Math.max(0, Math.min(65535, Math.round(Number(value))));
      if (value === "" || value === undefined || Number.isNaN(value)) delete next[key]; else next[key] = value;
      this.config = next;
      this.dispatchEvent(new CustomEvent("config-changed", { detail:{ config:next }, bubbles:true, composed:true }));
      if (key === "mode") this.render();
    }
    render() {
      if (!this.config || !this._hass) return;
      const c = this.config, mode = c.mode === "entity" ? "entity" : "register";
      const devs = this.solarmanDevices();
      const ents = Object.keys(this._hass.states).filter((id) => /^(switch|input_boolean)\./.test(id)).sort();
      const field = (key, label, ph) => `<label class="num"><span>${label}</span><input inputmode="numeric" data-key="${key}" value="${esc(c[key] ?? "")}" placeholder="${ph}"></label>`;
      this.shadowRoot.innerHTML = `<style>${CSS} .ed{display:grid;gap:10px;padding:4px 0} select{width:100%;height:42px;border-radius:9px;border:1px solid var(--g-edge);background:var(--g-tile);color:var(--g-ink);padding:0 8px;font:inherit}
        .radio{display:flex;gap:8px;align-items:center;min-height:40px;font-size:14px} .radio input{width:20px;height:20px}</style>
        <div class="ed">
          <label class="num"><span>Назва</span><input data-key="name" value="${esc(c.name ?? "")}" placeholder="GenForce"></label>
          <label class="radio"><input type="radio" name="mode" data-key="mode" value="register" ${mode === "register" ? "checked" : ""}>Регістр інвертора через Solarman</label>
          <label class="radio"><input type="radio" name="mode" data-key="mode" value="entity" ${mode === "entity" ? "checked" : ""}>Сутність-перемикач</label>
          ${mode === "register" ? `<label class="num"><span>Інвертор (пристрій Solarman)</span><select data-key="device"><option value="">— виберіть —</option>
              ${devs.map((d) => `<option value="${esc(d.id)}" ${d.id === c.device ? "selected" : ""}>${esc(d.name)}</option>`).join("")}</select></label>
            <div class="nums">${field("address", "Регістр (holding)", FORCE_DEFAULTS.address)}${field("on_value", "Значення «увімкнено»", FORCE_DEFAULTS.on_value)}${field("off_value", "Значення «вимкнено»", FORCE_DEFAULTS.off_value)}</div>
            <p class="note">Адреса й значення залежать від моделі інвертора. За замовчуванням — регістр 93: 17 увімкнено, 0 вимкнено. Перевірте на своєму інверторі, біля обладнання. Будь-яке інше значення в регістрі картка показує як невідоме й нічого не перемикає.</p>`
          : `<label class="num"><span>Сутність Gen Force</span><select data-key="entity"><option value="">— з налаштувань плитки генератора —</option>
              ${ents.map((id) => `<option value="${esc(id)}" ${id === c.entity ? "selected" : ""}>${esc(this._hass.states[id]?.attributes?.friendly_name || id)} · ${esc(id)}</option>`).join("")}</select></label>`}
        </div>`;
    }
  }
  TehnikaGeneratorCard.forceCard = TehnikaGenForceCard;
  if (!customElements.get("tehnika-gen-force-card-editor")) customElements.define("tehnika-gen-force-card-editor", TehnikaGenForceEditor);
  if (!customElements.get("tehnika-gen-force-card")) customElements.define("tehnika-gen-force-card", TehnikaGenForceCard);
  if (!customElements.get("tehnika-generator-card")) customElements.define("tehnika-generator-card", TehnikaGeneratorCard);
  window.customCards = window.customCards || [];
  if (!window.customCards.some((c) => c.type === "tehnika-generator-card")) {
    window.customCards.push({ type:"tehnika-generator-card", name:"ТЕХНіКА Генератор", description:"Плитка плавного пуску й скиду генератора (Gen Force + Gen Shaving)", preview:false });
  }
  if (!window.customCards.some((c) => c.type === "tehnika-gen-force-card")) {
    window.customCards.push({ type:"tehnika-gen-force-card", name:"ТЕХНіКА GenForce", description:"Одна кнопка GenForce: регістр інвертора через Solarman або перемикач, без алгоритмів", preview:false });
  }
})();
