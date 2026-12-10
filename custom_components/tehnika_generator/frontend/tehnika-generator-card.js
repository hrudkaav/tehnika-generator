/* ТЕХНіКА Генератор — card. Shows the server state and calls the services.
 * All timers, ramps and the journal live on the Home Assistant server; closing
 * this card never stops or changes a running scenario.
 * License: CC BY-NC-SA 4.0 · канал «ТЕХНіКА» · https://www.youtube.com/@TEXHiKA2024
 */
(() => {
  const VERSION = "0.1.0";
  const DOMAIN = "tehnika_generator";
  const DEFAULT_ENTITY = "sensor.tehnika_generator";
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c]));
  const kw = (w) => (w == null || !isFinite(w) ? "—" : (Math.abs(w) >= 10000 ? (w / 1000).toFixed(1) : (w / 1000).toFixed(2)).replace(".", ","));
  const span = (sec) => {
    if (sec == null || !isFinite(sec)) return "—";
    sec = Math.max(0, Math.round(sec));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    if (h) return `${h}г ${String(m).padStart(2, "0")}хв`;
    if (m) return `${m}хв ${String(s).padStart(2, "0")}с`;
    return `${s}с`;
  };
  const mins = (m) => (m >= 60 ? `${Math.floor(m / 60)}г${m % 60 ? ` ${m % 60}хв` : ""}` : `${m}хв`);
  const TONE = { off:"idle", scheduled:"plan", starting:"work", connecting:"work", ramping:"work", running:"run",
    unloading:"stop", disconnecting:"stop", settling:"stop", restore_wait:"stop", restoring:"stop", error:"err" };
  const ACTIVE = new Set(["starting", "connecting", "ramping", "running", "unloading", "disconnecting", "settling", "restore_wait", "restoring"]);

  const SLOTS = [
    { key:"limit", label:"Gen Shaving (ліміт)", hint:"number · W або kW · у паралелі — Master", domains:["number", "input_number"], need:true },
    { key:"force", label:"Gen Force", hint:"switch · примусовий запуск генератора", domains:["switch", "input_boolean"], need:true },
    { key:"power", label:"Потужність генератора", hint:"sensor · W/kW · кілька — складаються", domains:["sensor", "input_number"], need:true, multi:true },
    { key:"connected", label:"Сигнал підключення", hint:"binary_sensor · по одному на інвертор", domains:["binary_sensor", "switch", "input_boolean", "sensor"], need:true, multi:true },
    { key:"voltage", label:"Напруга генератора", hint:"необов’язково · sensor · V", domains:["sensor"], multi:true },
    { key:"enabled", label:"Дозвіл Gen Peak Shaving", hint:"необов’язково · switch/binary_sensor", domains:["switch", "binary_sensor", "input_boolean"] },
    { key:"limit_readback", label:"Окреме читання ліміту", hint:"необов’язково · якщо є сенсор того ж регістра", domains:["sensor", "number"] },
    { key:"force_readback", label:"Окреме читання Gen Force", hint:"необов’язково", domains:["binary_sensor", "switch", "sensor"] },
  ];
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

  const CSS = `
    :host { --g-bg:#eef1e6; --g-face:#f9fbf3; --g-tile:#ffffff; --g-edge:#c3ccb0; --g-ink:#27311c; --g-muted:#6b7560;
      --g-accent:#3f8f2a; --g-plan:#3b7bbf; --g-warn:#c98a10; --g-err:#c8372b; --g-btn:#46553a; --g-btn-ink:#fff; display:block; }
    :host([dark]) { --g-bg:#171b14; --g-face:#1f2419; --g-tile:#272e20; --g-edge:#4c5a3a; --g-ink:#e6ecd6; --g-muted:#9aa58a;
      --g-accent:#8fe07a; --g-plan:#7fb8ef; --g-warn:#f2b632; --g-err:#ff6b5e; --g-btn:#c6d5ad; --g-btn-ink:#1c2316; }
    ha-card { background:var(--g-bg); color:var(--g-ink); border-radius:var(--ha-card-border-radius, 12px); padding:6px; overflow:hidden;
      font-family:Roboto, "Noto Sans", system-ui, sans-serif; }
    .screen { background:var(--g-face); border:1px solid var(--g-edge); border-radius:10px; padding:12px; display:grid; gap:12px; }
    .top { display:flex; align-items:center; gap:10px; }
    .logo { width:34px; height:34px; border-radius:50%; display:grid; place-items:center; font-weight:800; font-size:18px;
      color:var(--g-face); background:var(--g-ink); flex:none; }
    .title { flex:1; min-width:0; }
    .title b { display:block; font-size:16px; letter-spacing:.06em; }
    .title small { color:var(--g-muted); font-size:12px; }
    .badge { font-size:11px; font-weight:700; letter-spacing:.04em; padding:3px 8px; border-radius:999px; border:1.5px solid var(--g-warn); color:var(--g-warn); }
    .icon-btn { width:38px; height:38px; border-radius:10px; border:1px solid var(--g-edge); background:var(--g-tile); color:var(--g-ink);
      display:grid; place-items:center; cursor:pointer; padding:0; }
    .icon-btn svg { width:22px; height:22px; }
    .status { display:grid; grid-template-columns:auto 1fr; gap:14px; align-items:center; }
    .dial { width:92px; height:92px; position:relative; }
    .dial svg { width:100%; height:100%; display:block; }
    .dial .gen { position:absolute; inset:24px; color:var(--g-ink); }
    .phase { font-size:20px; font-weight:800; line-height:1.15; }
    .phase[data-tone="run"] { color:var(--g-accent); } .phase[data-tone="work"] { color:var(--g-accent); }
    .phase[data-tone="plan"] { color:var(--g-plan); } .phase[data-tone="stop"] { color:var(--g-warn); } .phase[data-tone="err"] { color:var(--g-err); }
    .lead { margin-top:4px; font-size:13px; color:var(--g-muted); line-height:1.35; }
    .clock { margin-top:6px; font-size:22px; font-weight:800; font-variant-numeric:tabular-nums; }
    .clock small { font-size:12px; font-weight:500; color:var(--g-muted); margin-left:6px; }
    .tiles { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:8px; }
    .tile { background:var(--g-tile); border:1.5px solid var(--g-edge); border-radius:9px; padding:8px 10px; text-align:center; }
    .tile span { display:block; font-size:12px; color:var(--g-muted); }
    .tile b { display:block; font-size:20px; font-weight:800; margin-top:2px; font-variant-numeric:tabular-nums; }
    .tile b small { font-size:12px; font-weight:600; margin-left:2px; }
    .tile em { display:block; font-style:normal; font-size:11px; color:var(--g-muted); }
    .bar { height:8px; border-radius:4px; background:var(--g-tile); border:1px solid var(--g-edge); overflow:hidden; }
    .bar i { display:block; height:100%; background:var(--g-accent); border-radius:4px; transition:width .4s; }
    .row { display:flex; gap:8px; flex-wrap:wrap; }
    button.btn { flex:1; min-height:46px; border-radius:10px; border:1.5px solid var(--g-edge); background:var(--g-tile); color:var(--g-ink);
      font:inherit; font-size:15px; font-weight:700; cursor:pointer; padding:0 12px; }
    button.btn.main { background:var(--g-btn); color:var(--g-btn-ink); border-color:var(--g-btn); }
    button.btn.stop { background:var(--g-warn); color:#241a00; border-color:var(--g-warn); }
    button.btn.danger { border-color:var(--g-err); color:var(--g-err); }
    button.btn[aria-pressed="true"] { box-shadow:0 0 0 2px var(--g-accent) inset; }
    button.btn:disabled { opacity:.45; cursor:not-allowed; }
    .modes { display:grid; grid-template-columns:repeat(3, minmax(0, 1fr)); gap:6px; }
    .modes button { min-height:42px; border-radius:9px; border:1.5px solid var(--g-edge); background:var(--g-tile); color:var(--g-ink); font:inherit; font-weight:700; cursor:pointer; }
    .modes button[aria-pressed="true"] { border-color:var(--g-accent); box-shadow:0 0 0 1.5px var(--g-accent), 0 0 9px rgba(47,212,90,.35); }
    .stepper { display:grid; grid-template-columns:1fr auto auto auto; gap:8px; align-items:center; }
    .stepper span { font-size:14px; color:var(--g-muted); }
    .stepper b { min-width:76px; text-align:center; font-size:17px; }
    .stepper button { width:42px; height:42px; border-radius:9px; border:1.5px solid var(--g-edge); background:var(--g-tile); color:var(--g-ink); font-size:20px; cursor:pointer; }
    .summary { font-size:13px; color:var(--g-muted); line-height:1.4; background:var(--g-tile); border:1px dashed var(--g-edge); border-radius:8px; padding:8px 10px; }
    .note { font-size:12.5px; color:var(--g-muted); line-height:1.4; }
    .alert { border:1.5px solid var(--g-err); color:var(--g-err); border-radius:9px; padding:8px 10px; font-size:13.5px; line-height:1.35; }
    .warn { border-color:var(--g-warn); color:var(--g-warn); }
    .journal { display:grid; gap:4px; max-height:220px; overflow-y:auto; overscroll-behavior:contain; }
    .journal div { display:grid; grid-template-columns:auto 1fr; gap:8px; font-size:12.5px; line-height:1.3; padding:4px 2px; border-bottom:1px solid color-mix(in srgb, var(--g-edge) 50%, transparent); }
    .journal time { color:var(--g-muted); font-variant-numeric:tabular-nums; }
    .journal [data-kind="error"] span { color:var(--g-err); } .journal [data-kind="warning"] span { color:var(--g-warn); }
    details > summary { cursor:pointer; font-size:13px; font-weight:700; color:var(--g-muted); padding:4px 0; }
    h3 { margin:0; font-size:14px; letter-spacing:.04em; }
    .slot { background:var(--g-tile); border:1.5px dashed var(--g-edge); border-radius:9px; padding:8px 10px; display:grid; gap:6px; }
    .slot[data-ok="true"] { border-style:solid; }
    .slot[data-need="true"][data-ok="false"] { border-color:var(--g-warn); }
    .slot-head { display:flex; justify-content:space-between; gap:8px; align-items:baseline; }
    .slot-head b { font-size:14px; } .slot-head small { font-size:11.5px; color:var(--g-muted); text-align:right; }
    .chips { display:flex; flex-wrap:wrap; gap:6px; }
    .chip { display:inline-flex; align-items:center; gap:6px; max-width:100%; border-radius:999px; border:1px solid var(--g-edge); padding:3px 4px 3px 10px; font-size:12.5px; background:var(--g-face); }
    .chip span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .chip em { font-style:normal; color:var(--g-muted); }
    .chip button { border:0; background:transparent; color:var(--g-err); font-size:15px; cursor:pointer; width:24px; height:24px; }
    .add { border:1.5px dashed var(--g-warn); color:var(--g-warn); background:transparent; border-radius:999px; padding:4px 12px; font:inherit; font-size:12.5px; font-weight:700; cursor:pointer; }
    .picker { display:grid; gap:6px; }
    .picker input, .num input { width:100%; box-sizing:border-box; height:38px; border-radius:8px; border:1px solid var(--g-edge); background:var(--g-face); color:var(--g-ink); padding:0 10px; font:inherit; }
    .pick { display:flex; justify-content:space-between; gap:8px; align-items:center; text-align:left; width:100%; min-height:42px; border-radius:8px;
      border:1px solid var(--g-edge); background:var(--g-face); color:var(--g-ink); padding:5px 10px; font:inherit; cursor:pointer; }
    .pick b { display:block; font-size:13px; } .pick small { display:block; font-size:11px; color:var(--g-muted); }
    .pick em { font-style:normal; font-size:12px; color:var(--g-muted); flex:none; }
    .nums { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:8px; }
    .num { display:grid; gap:3px; }
    .num span { font-size:12.5px; font-weight:600; } .num small { font-size:11px; color:var(--g-muted); }
    .sim { display:flex; gap:10px; align-items:center; justify-content:space-between; background:var(--g-tile); border:1.5px solid var(--g-warn); border-radius:9px; padding:9px 10px; }
    .sim b { font-size:14px; } .sim small { display:block; font-size:12px; color:var(--g-muted); margin-top:2px; }
    .switch { width:46px; height:26px; border-radius:13px; border:0; background:var(--g-edge); position:relative; cursor:pointer; flex:none; }
    .switch::after { content:""; position:absolute; top:3px; left:3px; width:20px; height:20px; border-radius:50%; background:#fff; transition:transform .2s; }
    .switch[aria-checked="true"] { background:var(--g-warn); } .switch[aria-checked="true"]::after { transform:translateX(20px); }
    label.confirm { display:flex; gap:8px; align-items:flex-start; font-size:13px; line-height:1.35; }
    .toast { font-size:13px; padding:8px 10px; border-radius:8px; background:var(--g-tile); border:1.5px solid var(--g-err); color:var(--g-err); }
    .toast.ok { border-color:var(--g-accent); color:var(--g-accent); }
    .foot { display:flex; justify-content:space-between; font-size:11px; color:var(--g-muted); }
    @media (prefers-reduced-motion: reduce) { .bar i { transition:none; } }
  `;

  const GEN_ICON = `<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linejoin="round"><rect x="8" y="16" width="44" height="30" rx="5"/><path d="M14 46v6M46 46v6M20 10h20v6H20z"/><circle cx="22" cy="31" r="5"/><path d="M34 26h12M34 32h12M34 38h8"/><path d="M56 26v12" stroke-linecap="round"/></svg>`;
  const GEAR = `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M19.4 13a7.8 7.8 0 0 0 0-2l2.1-1.6-2-3.4-2.5 1a7.4 7.4 0 0 0-1.7-1L15 3.3h-4l-.4 2.7a7.4 7.4 0 0 0-1.7 1l-2.5-1-2 3.4L6.6 11a7.8 7.8 0 0 0 0 2l-2.1 1.6 2 3.4 2.5-1c.5.4 1.1.7 1.7 1l.4 2.7h4l.4-2.7c.6-.3 1.2-.6 1.7-1l2.5 1 2-3.4zM13 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7z" transform="translate(-1 0)"/></svg>`;
  const BACK = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>`;

  class TehnikaGeneratorCard extends HTMLElement {
    constructor() {
      super();
      this.attachShadow({ mode:"open" });
      this.view = "main";
      this.mode = "now";
      this.duration = 60;
      this.delay = 60;
      this.armed = "";
      this.draft = null;
      this.picking = "";
      this.search = "";
      this.toast = null;
      this.offset = 0;
      this.shadowRoot.addEventListener("click", (e) => this.onClick(e));
      this.shadowRoot.addEventListener("input", (e) => this.onInput(e));
      this.shadowRoot.addEventListener("toggle", (e) => { if (e.target.dataset?.journal !== undefined) this.journalOpen = e.target.open; }, true);
    }

    setConfig(config) {
      this.config = { entity:DEFAULT_ENTITY, ...(config || {}) };
      this.render();
    }

    static getStubConfig() { return { entity:DEFAULT_ENTITY }; }
    getCardSize() { return 6; }

    set hass(hass) {
      const old = this._hass?.states?.[this.config?.entity];
      this._hass = hass;
      const now = hass.states?.[this.config?.entity];
      this.toggleAttribute("dark", hass.themes?.darkMode === true);
      if (now?.attributes?.server_at) this.offset = now.attributes.server_at - Date.now() / 1000;
      // In settings the form is not redrawn by live updates (typing must not be lost).
      if (!this.shadowRoot.innerHTML || (old !== now && this.view === "main")) this.render();
    }

    connectedCallback() { this.timer = setInterval(() => this.tickClock(), 1000); }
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

    // ---------- clock text that changes every second
    clockText() {
      const a = this.a, phase = this.st?.state, now = this.now();
      if (phase === "scheduled" && a.start_at) return [`через ${span(a.start_at - now)}`, `запуск о ${this.hhmm(a.start_at)}`];
      if (phase === "connecting" && a.deadline) return [span(a.deadline - now), "ліміт очікування підключення"];
      if ((phase === "ramping" || phase === "unloading") && a.next_at && a.next_at > now) return [span(a.next_at - now), "до наступного кроку"];
      if (a.stop_at && ACTIVE.has(phase) && phase !== "unloading") return [span(a.stop_at - now), `до плавної зупинки · о ${this.hhmm(a.stop_at)}`];
      if (phase === "running") return ["∞", "без обмеження часу"];
      if ((phase === "disconnecting" || phase === "restore_wait") && a.deadline) return [span(a.deadline - now), "ліміт очікування"];
      return null;
    }
    tickClock() {
      const el = this.shadowRoot.querySelector("[data-clock]");
      const text = this.clockText();
      if (el && text) el.innerHTML = `${esc(text[0])}<small>${esc(text[1])}</small>`;
      if (this.armed && Date.now() > this.armedUntil) { this.armed = ""; this.render(); }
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
    arm(id) { this.armed = id; this.armedUntil = Date.now() + 6000; this.render(); }

    async onClick(e) {
      const b = e.target.closest("button, [data-act]");
      if (!b) return;
      const act = b.dataset.act;
      if (!act) return;
      if (act === "gear") { this.view = "settings"; this.draft = null; this.picking = ""; this.toast = null; return this.render(); }
      if (act === "back") { this.view = "main"; this.picking = ""; this.toast = null; return this.render(); }
      if (act === "mode") { this.mode = b.dataset.mode; this.armed = ""; return this.render(); }
      if (act === "dur" || act === "del") {
        const key = act === "dur" ? "duration" : "delay", max = act === "dur" ? 300 : 600;
        this[key] = Math.min(max, Math.max(30, this[key] + Number(b.dataset.d)));
        this.armed = ""; return this.render();
      }
      if (act === "start") {
        if (this.armed !== "start") return this.arm("start");
        this.armed = "";
        const data = this.mode === "now" ? {} : this.mode === "for" ? { duration_minutes:this.duration } : { duration_minutes:this.duration, delay_minutes:this.delay };
        return this.call("start", data);
      }
      if (act === "stop") { if (this.armed !== "stop") return this.arm("stop"); this.armed = ""; return this.call("stop"); }
      if (act === "cancel") { if (this.armed !== "cancel") return this.arm("cancel"); this.armed = ""; return this.call("cancel"); }
      if (act === "reset") { if (this.armed !== "reset") return this.arm("reset"); this.armed = ""; return this.call("reset_error"); }
      // settings
      if (act === "pick") { this.picking = this.picking === b.dataset.slot ? "" : b.dataset.slot; this.search = ""; return this.render(); }
      if (act === "choose") {
        const slot = SLOTS.find((s) => s.key === this.picking), d = this.ensureDraft();
        if (slot.multi) d.entities[slot.key] = [...new Set([...(d.entities[slot.key] || []), b.dataset.id])];
        else d.entities[slot.key] = b.dataset.id;
        this.picking = ""; return this.render();
      }
      if (act === "unbind") {
        const d = this.ensureDraft(), key = b.dataset.slot;
        if (b.dataset.id) d.entities[key] = (d.entities[key] || []).filter((x) => x !== b.dataset.id);
        else d.entities[key] = Array.isArray(d.entities[key]) ? [] : "";
        return this.render();
      }
      if (act === "sim") {
        const d = this.ensureDraft();
        d.simulation = !d.simulation; d.confirmLive = false; return this.render();
      }
      if (act === "confirm-live") { const d = this.ensureDraft(); d.confirmLive = !d.confirmLive; return this.render(); }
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
      if (t.dataset.num) {
        const d = this.ensureDraft();
        if (t.dataset.num === "parallel_factor") d.parallel_factor = t.value;
        else d.settings[t.dataset.num] = t.value;
      }
    }

    ensureDraft() {
      if (!this.draft) {
        const c = this.a.config || {};
        this.draft = {
          entities:JSON.parse(JSON.stringify(c.entities || {})),
          settings:{ ...(c.settings || {}) },
          parallel_factor:c.parallel_factor ?? 1,
          simulation:this.a.simulation !== false,
          confirmLive:false,
        };
      }
      return this.draft;
    }

    async save() {
      const d = this.ensureDraft();
      if (!d.simulation && this.a.simulation !== false && !d.confirmLive) {
        this.toast = { text:"Щоб вимкнути імітацію, підтвердіть, що ви біля обладнання.", ok:false };
        return this.render();
      }
      const settings = {};
      for (const [k, v] of Object.entries(d.settings)) { const n = Number(String(v).replace(",", ".")); if (isFinite(n)) settings[k] = n; }
      const ok = await this.call("configure", { entities:d.entities, settings, simulation:d.simulation, parallel_factor:Math.max(1, Math.round(Number(d.parallel_factor) || 1)) });
      if (ok) { this.draft = null; this.toast = { text:"Збережено на сервері.", ok:true }; this.render(); }
    }

    // ---------- markup
    render() {
      if (!this.config) return;
      const st = this.st;
      let body;
      if (!this._hass) body = `<p class="note">Завантаження…</p>`;
      else if (!st) body = `<div class="alert">Не знайдено <b>${esc(this.config.entity)}</b>. Додайте інтеграцію: «Налаштування → Пристрої та служби → Додати інтеграцію → ТЕХНіКА Генератор».</div>`;
      else body = this.view === "settings" ? this.settingsHtml() : this.mainHtml();
      const sim = st && this.a.simulation !== false;
      this.shadowRoot.innerHTML = `<style>${CSS}</style><ha-card><div class="screen">
        <div class="top">
          ${this.view === "settings" ? `<button class="icon-btn" data-act="back" aria-label="Назад">${BACK}</button>` : `<div class="logo" aria-hidden="true">T</div>`}
          <div class="title"><b>${this.view === "settings" ? "НАЛАШТУВАННЯ" : esc(this.config.title || "ГЕНЕРАТОР")}</b><small>${this.view === "settings" ? "ТЕХНіКА Генератор" : "плавний пуск · плавний скид"}</small></div>
          ${sim ? `<span class="badge">ІМІТАЦІЯ</span>` : ""}
          ${this.view === "main" && st ? `<button class="icon-btn" data-act="gear" aria-label="Налаштування">${GEAR}</button>` : ""}
        </div>
        ${this.toast ? `<div class="toast${this.toast.ok ? " ok" : ""}" role="status">${esc(this.toast.text)}</div>` : ""}
        ${body}
        <div class="foot"><span>ТЕХНіКА Генератор</span><span>v${esc(this.a.version || VERSION)}</span></div>
      </div></ha-card>`;
      this.tickClock();
      if (this.picking) this.shadowRoot.querySelector("[data-search]")?.focus({ preventScroll:true });
    }

    mainHtml() {
      const a = this.a, phase = this.st.state, tone = TONE[phase] || "idle";
      const missing = (a.missing || []).length && a.simulation === false;
      const factor = a.config?.parallel_factor || 1;
      const settings = a.config?.settings || {};
      const target = a.target_w;
      const limit = a.limit_w;
      const pct = target ? Math.max(0, Math.min(1, (limit ?? 0) / target)) : 0;
      const ring = 2 * Math.PI * 40;
      const dial = `<div class="dial"><svg viewBox="0 0 92 92"><circle cx="46" cy="46" r="40" stroke="var(--g-edge)" stroke-width="7" fill="none"/>
        <circle cx="46" cy="46" r="40" stroke="var(--g-${tone === "err" ? "err" : tone === "stop" ? "warn" : tone === "plan" ? "plan" : "accent"})" stroke-width="7" fill="none" stroke-linecap="round"
          stroke-dasharray="${(ACTIVE.has(phase) ? pct : phase === "scheduled" ? 1 : 0) * ring} ${ring}" transform="rotate(-90 46 46)"/></svg><div class="gen">${GEN_ICON}</div></div>`;
      const clock = this.clockText();
      const status = `<div class="status">${dial}<div>
          <div class="phase" data-tone="${tone}">${esc(a.phase_label || phase)}</div>
          <div class="lead">${esc(a.error || a.message || "")}</div>
          ${clock ? `<div class="clock" data-clock>${esc(clock[0])}<small>${esc(clock[1])}</small></div>` : ""}
        </div></div>`;
      const tiles = `<div class="tiles">
          <div class="tile"><span>Межа зараз</span><b>${kw(a.total_limit_w)}<small>кВт</small></b><em>${factor > 1 ? `ліміт ${kw(limit)} кВт × ${factor}` : "ліміт Gen Shaving"}</em></div>
          <div class="tile"><span>Фактично</span><b>${kw(a.power_w)}<small>кВт</small></b><em>${a.connected ? "генератор підключено" : a.connected === false ? "не підключено" : "немає даних"}</em></div>
          <div class="tile"><span>Ціль</span><b>${kw(target != null ? target * factor : null)}<small>кВт</small></b><em>${target != null ? "збережена на сеанс" : "поточний ліміт при старті"}</em></div>
          <div class="tile"><span>Сходинка</span><b>${a.steps ? `${a.step} / ${a.steps}` : "—"}</b><em>крок ${kw((settings.step || 0) * factor)} кВт · ${settings.interval || "—"} с</em></div>
        </div>
        ${ACTIVE.has(phase) && target ? `<div class="bar" aria-hidden="true"><i style="width:${(pct * 100).toFixed(0)}%"></i></div>` : ""}`;
      let controls = "";
      if (missing) {
        controls = `<div class="alert warn">Не вибрано сутності: відкрийте шестерню й прив’яжіть Gen Shaving, Gen Force, потужність і сигнал підключення.</div>`;
      } else if (phase === "off") {
        const plan = this.mode === "now" ? "Генератор запуститься зараз і працюватиме, доки ви не натиснете «Плавна зупинка»."
          : this.mode === "for" ? `Робота ${mins(this.duration)} від підтвердженого підключення, потім плавна зупинка (її час додається).`
          : `Запуск о ${this.hhmm(this.now() + this.delay * 60)} (через ${mins(this.delay)}), робота ${mins(this.duration)}, потім плавна зупинка.`;
        controls = `<div class="modes" role="group" aria-label="Режим">
            <button data-act="mode" data-mode="now" aria-pressed="${this.mode === "now"}">Зараз</button>
            <button data-act="mode" data-mode="for" aria-pressed="${this.mode === "for"}">На час</button>
            <button data-act="mode" data-mode="later" aria-pressed="${this.mode === "later"}">Через…</button></div>
          ${this.mode === "later" ? `<div class="stepper"><span>Затримка</span><button data-act="del" data-d="-30" aria-label="Менше">−</button><b>${mins(this.delay)}</b><button data-act="del" data-d="30" aria-label="Більше">+</button></div>` : ""}
          ${this.mode !== "now" ? `<div class="stepper"><span>Тривалість</span><button data-act="dur" data-d="-30" aria-label="Менше">−</button><b>${mins(this.duration)}</b><button data-act="dur" data-d="30" aria-label="Більше">+</button></div>` : ""}
          <div class="summary">${esc(plan)}</div>
          <div class="row"><button class="btn main" data-act="start">${this.armed === "start" ? "Підтвердити запуск" : this.mode === "later" ? "Запланувати" : "Запустити"}</button></div>`;
      } else if (phase === "scheduled") {
        controls = `<div class="summary">Запуск о ${this.hhmm(a.start_at)}, робота ${mins(a.duration_minutes || 0)}. До старту можна скасувати.</div>
          <div class="row"><button class="btn danger" data-act="cancel">${this.armed === "cancel" ? "Так, скасувати" : "Скасувати запуск"}</button></div>`;
      } else if (phase === "error") {
        controls = `<div class="alert">${esc(a.error || "Помилка")}</div>
          <div class="row">${a.target_w != null ? `<button class="btn stop" data-act="stop">${this.armed === "stop" ? "Підтвердити зупинку" : "Плавна зупинка"}</button>` : ""}
          <button class="btn" data-act="reset">${this.armed === "reset" ? "Так, генератор від’єднано" : "Скинути помилку"}</button></div>
          <p class="note">Скинути помилку можна лише коли генератор від’єднано, а ліміт повернуто до цілі.</p>`;
      } else {
        const stopping = ["unloading", "disconnecting", "settling", "restore_wait", "restoring"].includes(phase);
        controls = stopping ? `<p class="note">Іде плавна зупинка: ліміт знижується кроками, потім Gen Force вимикається й ліміт повертається до цілі.</p>`
          : `<div class="row"><button class="btn stop" data-act="stop">${this.armed === "stop" ? "Підтвердити плавну зупинку" : "Плавна зупинка"}</button></div>`;
      }
      const journal = (a.journal || []).slice().reverse();
      return `${status}${tiles}${controls}
        <details data-journal${this.journalOpen ?? (phase === "error") ? " open" : ""}><summary>Журнал · ${journal.length}</summary>
          <div class="journal">${journal.map((j) => `<div data-kind="${esc(j.kind)}"><time>${this.hhmmss(j.at)}</time><span>${esc(j.text)}</span></div>`).join("") || `<p class="note">Подій ще немає.</p>`}</div>
          <p class="note">Повна історія — у «Журнал подій» Home Assistant.</p></details>`;
    }

    entityName(id) {
      const s = this._hass.states[id];
      return s?.attributes?.friendly_name || id;
    }

    pickList() {
      const slot = SLOTS.find((s) => s.key === this.picking);
      if (!slot) return "";
      const words = this.search.trim().toLowerCase().split(/\s+/).filter(Boolean);
      const list = Object.values(this._hass.states)
        .filter((s) => slot.domains.includes(s.entity_id.split(".")[0]) && s.entity_id !== this.config.entity)
        .filter((s) => { const t = `${s.attributes?.friendly_name || ""} ${s.entity_id}`.toLowerCase(); return words.every((w) => t.includes(w)); })
        .sort((x, y) => String(x.attributes?.friendly_name || x.entity_id).localeCompare(String(y.attributes?.friendly_name || y.entity_id)))
        .slice(0, 12);
      if (!list.length) return `<p class="note">Нічого не знайдено. Спробуйте інше слово.</p>`;
      return list.map((s) => `<button class="pick" data-act="choose" data-id="${esc(s.entity_id)}"><span><b>${esc(s.attributes?.friendly_name || s.entity_id)}</b><small>${esc(s.entity_id)}</small></span>
        <em>${esc(s.state)}${s.attributes?.unit_of_measurement ? ` ${esc(s.attributes.unit_of_measurement)}` : ""}</em></button>`).join("");
    }

    settingsHtml() {
      const d = this.ensureDraft();
      const locked = this.st.state !== "off";
      const slots = SLOTS.map((slot) => {
        const val = d.entities[slot.key];
        const ids = slot.multi ? (val || []) : (val ? [val] : []);
        const chips = ids.map((id) => `<span class="chip"><span>${esc(this.entityName(id))} <em>${esc(this._hass.states[id]?.state ?? "немає")}</em></span>
          <button data-act="unbind" data-slot="${slot.key}" ${slot.multi ? `data-id="${esc(id)}"` : ""} aria-label="Прибрати">×</button></span>`).join("");
        const canAdd = slot.multi || !ids.length;
        return `<div class="slot" data-need="${Boolean(slot.need)}" data-ok="${ids.length > 0}">
          <div class="slot-head"><b>${esc(slot.label)}</b><small>${esc(slot.hint)}</small></div>
          <div class="chips">${chips}${canAdd ? `<button class="add" data-act="pick" data-slot="${slot.key}">${this.picking === slot.key ? "× закрити" : "+ вибрати"}</button>` : ""}</div>
          ${this.picking === slot.key ? `<div class="picker"><input type="search" data-search placeholder="Пошук: назва або сутність" value="${esc(this.search)}"><div class="picker" data-list>${this.pickList()}</div></div>` : ""}
        </div>`;
      }).join("");
      const num = (n) => `<label class="num"><span>${esc(n.label)}, ${esc(n.unit)}</span><input inputmode="decimal" data-num="${n.key}" value="${esc(d.settings[n.key] ?? "")}">${n.hint ? `<small>${esc(n.hint)}</small>` : ""}</label>`;
      return `${locked ? `<div class="alert warn">Сценарій зараз активний — змінити налаштування можна після зупинки.</div>` : ""}
        <div class="sim"><div><b>Імітація</b><small>${d.simulation ? "Увімкнено: усі кроки проходять без запису в інвертор." : "Вимкнено: команди йдуть в інвертор."}</small></div>
          <button class="switch" role="switch" aria-checked="${d.simulation}" data-act="sim" aria-label="Імітація"></button></div>
        ${!d.simulation && this.a.simulation !== false ? `<label class="confirm"><input type="checkbox" data-act="confirm-live" ${d.confirmLive ? "checked" : ""}>
          <span>Я біля обладнання, перевірив сутності й числа і погоджуюсь на реальні команди Gen Force та Gen Shaving.</span></label>` : ""}
        <h3>Сутності</h3>${slots}
        <h3>Числа</h3>
        <p class="note">Ліміти — це значення, які записуються в Gen Shaving (у паралелі — у Master). Сумарну межу картка показує як ліміт × кількість інверторів.</p>
        <div class="nums">${NUMBERS.filter((n) => n.main).map(num).join("")}
          <label class="num"><span>Інверторів у паралелі</span><input inputmode="numeric" data-num="parallel_factor" value="${esc(d.parallel_factor)}"><small>для показу сумарної межі</small></label></div>
        <details><summary>Додатково: пороги й очікування</summary><div class="nums">${NUMBERS.filter((n) => !n.main).map(num).join("")}</div></details>
        <div class="row"><button class="btn main" data-act="save" ${locked ? "disabled" : ""}>Зберегти на сервері</button></div>
        <p class="note">Запуск можливий, лише якщо поточний ліміт Gen Shaving не менший за старт і не більший за дозволену ціль — його й буде відновлено після зупинки.</p>`;
    }
  }

  if (!customElements.get("tehnika-generator-card")) customElements.define("tehnika-generator-card", TehnikaGeneratorCard);
  window.customCards = window.customCards || [];
  if (!window.customCards.some((c) => c.type === "tehnika-generator-card")) {
    window.customCards.push({ type:"tehnika-generator-card", name:"ТЕХНіКА Генератор", description:"Плавний пуск і скид генератора (Gen Force + Gen Shaving)", preview:false });
  }
})();
