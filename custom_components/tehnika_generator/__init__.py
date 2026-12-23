"""ТЕХНіКА Генератор — server side of the generator soft start / soft stop.

Everything that must survive a closed browser lives here: the state machine,
timers, the saved session and the journal. The card only shows the state and
calls the services below. Entities and numbers are chosen in the card and
stored on the server (Store), not in YAML.
"""
from __future__ import annotations

import asyncio
from dataclasses import asdict, fields
from datetime import timedelta
import logging
import math
from pathlib import Path
import time

import voluptuous as vol
from homeassistant.config_entries import ConfigEntry
from homeassistant.const import EVENT_HOMEASSISTANT_STOP
from homeassistant.core import HomeAssistant, ServiceCall, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.event import async_track_time_interval
from homeassistant.helpers.storage import Store

from .const import CARD_FILE, CARD_URL, DOMAIN, VERSION
from .engine import LABELS, ControlError, Engine, Observation, Reading, Settings

_LOGGER = logging.getLogger(__name__)
PLATFORMS = ["sensor"]
CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)

# Entity slots chosen in the card.
SINGLE = ("limit", "limit_readback", "force", "force_readback", "enabled")
MULTI = ("power", "connected", "voltage")
ON_STATES = {"on", "true", "1", "connected", "увімк."}
OFF_STATES = {"off", "false", "0", "disconnected", "вимк."}
# When the write entity is also the readback, only a state report that came
# at least this long after the command counts as a confirmation (an
# optimistic state is written immediately, a polled value comes later).
SAME_ENTITY_ACK_DELAY = 2.0
JOURNAL_ATTR = 60


def _settings_from(data: dict) -> Settings:
    known = {f.name for f in fields(Settings)}
    values = {k: float(v) for k, v in (data or {}).items() if k in known}
    return Settings(**values)


def _check_settings(cfg: Settings) -> None:
    for key, value in asdict(cfg).items():
        if not math.isfinite(value) or value <= 0:
            raise ControlError(f"Параметр «{key}» має бути більшим за нуль")
    if cfg.step > cfg.max_target or cfg.initial > cfg.max_target:
        raise ControlError("Старт і крок не можуть бути більшими за дозволену ціль")
    if cfg.interval < 5:
        raise ControlError("Інтервал між кроками — щонайменше 5 секунд")
    if cfg.voltage_min >= cfg.voltage_max:
        raise ControlError("Неправильний діапазон напруги")
    if cfg.restore_delay < 10:
        raise ControlError("Витримка перед відновленням — щонайменше 10 секунд")
    if cfg.unload_power <= cfg.zero_power:
        raise ControlError("Поріг «розвантажено» має бути більшим за поріг «від’єднано»")


def _force_button(data) -> dict | None:
    """Register settings of the GenForce button; no device means no button."""
    if not isinstance(data, dict) or not str(data.get("device") or "").strip():
        return None
    out = {"device": str(data["device"]).strip()}
    for key, default in (("address", 93), ("on_value", 17), ("off_value", 0)):
        try:
            value = int(data.get(key, default))
        except (TypeError, ValueError):
            raise ControlError("GenForce: регістр і значення мають бути цілими числами") from None
        if not 0 <= value <= 65535:
            raise ControlError("GenForce: регістр і значення мають бути від 0 до 65535")
        out[key] = value
    if out["on_value"] == out["off_value"]:
        raise ControlError("GenForce: значення «увімкнено» і «вимкнено» мають відрізнятися")
    return out


def _manual_registers(data) -> dict:
    """Registers of the manual mode in the tile (Peak Shaving switch and its limit).

    Empty until the owner enters an address he has checked; the card never writes a register that is not here.
    """
    out = {"peak_shaving": None, "limit": None}
    if not isinstance(data, dict):
        return out
    peak = data.get("peak_shaving")
    if isinstance(peak, dict) and str(peak.get("address", "")).strip() != "":
        item = {}
        for key in ("address", "on_value", "off_value"):
            try:
                value = int(peak.get(key))
            except (TypeError, ValueError):
                raise ControlError("Peak Shaving: регістр і значення мають бути цілими числами") from None
            if not 0 <= value <= 65535:
                raise ControlError("Peak Shaving: регістр і значення мають бути від 0 до 65535")
            item[key] = value
        if item["on_value"] == item["off_value"]:
            raise ControlError("Peak Shaving: значення «увімкнено» і «вимкнено» мають відрізнятися")
        out["peak_shaving"] = item
    limit = data.get("limit")
    if isinstance(limit, dict) and str(limit.get("address", "")).strip() != "":
        try:
            address = int(limit.get("address"))
            unit_w = float(limit.get("unit_w", 1))
        except (TypeError, ValueError):
            raise ControlError("Ліміт: регістр і множник мають бути числами") from None
        if not 0 <= address <= 65535:
            raise ControlError("Ліміт: регістр має бути від 0 до 65535")
        if not 0 < unit_w <= 1000:
            raise ControlError("Ліміт: множник (Вт на одиницю регістра) — від 0 до 1000")
        out["limit"] = {"address": address, "unit_w": unit_w}
    return out


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    controller = Controller(hass)
    await controller.load()
    hass.data[DOMAIN] = controller
    await _register_card(hass)
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    _register_services(hass)
    controller.unsub = async_track_time_interval(hass, controller.tick, timedelta(seconds=1))

    async def shutdown(_event):
        if controller.unsub:
            controller.unsub()
            controller.unsub = None
        async with controller.lock:
            await controller.save()

    entry.async_on_unload(hass.bus.async_listen_once(EVENT_HOMEASSISTANT_STOP, shutdown))
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    controller: Controller = hass.data.get(DOMAIN)
    if controller and controller.unsub:
        controller.unsub()
        controller.unsub = None
    if controller:
        async with controller.lock:
            await controller.save()
    ok = await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
    for service in ("start", "stop", "cancel", "reset_error", "configure"):
        hass.services.async_remove(DOMAIN, service)
    hass.data.pop(DOMAIN, None)
    return ok


async def _register_card(hass: HomeAssistant) -> None:
    """The card ships inside the integration: one install from the Marketplace."""
    if hass.data.get(f"{DOMAIN}_card"):
        return
    hass.data[f"{DOMAIN}_card"] = True
    path = Path(__file__).parent / "frontend" / CARD_FILE
    try:
        from homeassistant.components.http import StaticPathConfig
        await hass.http.async_register_static_paths([StaticPathConfig(CARD_URL, str(path), False)])
    except ImportError:  # older cores
        hass.http.register_static_path(CARD_URL, str(path), False)
    from homeassistant.components.frontend import add_extra_js_url
    add_extra_js_url(hass, f"{CARD_URL}?v={VERSION}")


@callback
def _register_services(hass: HomeAssistant) -> None:
    async def handle(call: ServiceCall):
        try:
            await hass.data[DOMAIN].act(call.service, dict(call.data))
        except ControlError as err:
            raise HomeAssistantError(str(err)) from err

    hass.services.async_register(DOMAIN, "start", handle, schema=vol.Schema({
        vol.Optional("duration_minutes", default=0): vol.In(list(range(0, 301, 30))),
        vol.Optional("delay_minutes", default=0): vol.In(list(range(0, 601, 30))),
    }))
    for service in ("stop", "cancel", "reset_error"):
        hass.services.async_register(DOMAIN, service, handle, schema=vol.Schema({}))
    hass.services.async_register(DOMAIN, "configure", handle, schema=vol.Schema({
        vol.Optional("entities"): dict,
        vol.Optional("settings"): dict,
        vol.Optional("simulation"): cv.boolean,
        vol.Optional("parallel_factor"): vol.All(vol.Coerce(int), vol.Range(min=1, max=16)),
        vol.Optional("devices"): list,
        vol.Optional("force_button"): dict,
        vol.Optional("manual_registers"): dict,
    }, extra=vol.PREVENT_EXTRA))


class Controller:
    def __init__(self, hass: HomeAssistant):
        self.hass = hass
        self.store = Store(hass, 1, f"{DOMAIN}.state")
        self.lock = asyncio.Lock()
        self.listeners: set = set()
        self.unsub = None
        self.latest: Observation | None = None
        # Simulation is on until the owner switches it off in the card.
        self.conf = {"simulation": True, "parallel_factor": 1, "devices": None, "force_button": None,
                     "manual_registers": _manual_registers(None),
                     "entities": {**{k: "" for k in SINGLE}, **{k: [] for k in MULTI}},
                     "settings": asdict(Settings())}
        self.engine = Engine(Settings())
        self.sim = {"limit": 3000.0, "force": False, "connected": False, "due": None}

    # ---------- persistence
    async def load(self):
        saved = await self.store.async_load() or {}
        conf = saved.get("conf") or {}
        self.conf["simulation"] = bool(conf.get("simulation", True))
        self.conf["parallel_factor"] = int(conf.get("parallel_factor", 1) or 1)
        devices = conf.get("devices")
        self.conf["devices"] = [str(d) for d in devices] if isinstance(devices, list) else None
        try:
            self.conf["force_button"] = _force_button(conf.get("force_button"))
        except ControlError:
            self.conf["force_button"] = None
        try:
            self.conf["manual_registers"] = _manual_registers(conf.get("manual_registers"))
        except ControlError:
            self.conf["manual_registers"] = _manual_registers(None)
        self.conf["entities"].update({k: v for k, v in (conf.get("entities") or {}).items()
                                      if k in SINGLE + MULTI})
        self.conf["settings"].update(conf.get("settings") or {})
        settings = _settings_from(self.conf["settings"])
        self.engine = Engine(settings, saved.get("session"))
        self.sim.update(saved.get("sim") or {})
        self.sim["due"] = None  # uncertain in-flight commands are never replayed
        self.engine.restart(time.time())
        await self.save()

    async def save(self):
        await self.store.async_save({"conf": self.conf, "session": self.engine.dump(), "sim": self.sim})

    def notify(self, force: bool = False):
        # Write the state only when something the card shows has changed.
        snap = {k: v for k, v in self.attributes().items() if k != "server_at"}
        snap["_phase"] = self.engine.s.phase
        if not force and snap == getattr(self, "_last_snap", None):
            return
        self._last_snap = snap
        for listener in tuple(self.listeners):
            listener()

    # ---------- configuration from the card
    async def configure(self, data: dict):
        if self.engine.s.phase != "off":
            raise ControlError("Налаштування можна змінювати лише коли сценарій вимкнено")
        conf = {**self.conf, "entities": dict(self.conf["entities"]), "settings": dict(self.conf["settings"])}
        for key, value in (data.get("entities") or {}).items():
            if key in SINGLE:
                conf["entities"][key] = str(value or "").strip()
            elif key in MULTI:
                items = value if isinstance(value, list) else [value]
                conf["entities"][key] = list(dict.fromkeys(str(v).strip() for v in items if v))
        if "settings" in data:
            conf["settings"].update({k: v for k, v in data["settings"].items()
                                     if k in {f.name for f in fields(Settings)}})
        if "parallel_factor" in data:
            conf["parallel_factor"] = int(data["parallel_factor"])
        if "force_button" in data:
            # GenForce button in the tile: one holding register of the inverter, written through Solarman.
            conf["force_button"] = _force_button(data["force_button"])
        if "manual_registers" in data:
            # Manual mode: Peak Shaving and limit registers of the Master; empty means «регістр не знайдено».
            conf["manual_registers"] = _manual_registers(data["manual_registers"])
        if "devices" in data:
            # Inverters of the generator system, chosen in the card; only used to prefill the card.
            conf["devices"] = list(dict.fromkeys(str(d) for d in (data["devices"] or []) if d))[:16]
        if "simulation" in data:
            conf["simulation"] = bool(data["simulation"])
        settings = _settings_from(conf["settings"])
        _check_settings(settings)
        if not conf["simulation"]:
            self._validate_entities(conf["entities"], settings)
        switching = conf["simulation"] != self.conf["simulation"]
        self.conf = conf
        self.engine.cfg = settings
        before = self.engine.s.log_seq
        self.sim = {"limit": max(settings.initial, settings.max_target * .8), "force": False,
                    "connected": False, "due": None}
        if switching:
            self.engine.log(time.time(), "Увімкнено імітацію" if conf["simulation"]
                            else "Імітацію вимкнено: команди йтимуть в інвертор", "warning")
        else:
            self.engine.log(time.time(), "Налаштування збережено")
        await self.save()
        self.publish_events(before)
        self.notify(force=True)

    def missing(self) -> list[str]:
        e = self.conf["entities"]
        need = [k for k in ("limit", "force") if not e.get(k)]
        need += [k for k in ("power", "connected") if not e.get(k)]
        return need

    def _validate_entities(self, e: dict, cfg: Settings):
        names = {"limit": "Gen Shaving", "force": "Gen Force", "power": "потужність генератора",
                 "connected": "сигнал підключення"}
        missing = [names[k] for k in ("limit", "force", "power", "connected") if not e.get(k)]
        if missing:
            raise ControlError("Не вибрано: " + ", ".join(missing) + ". Відкрийте шестерню на плитці й прив’яжіть сутності")
        if not e["limit"].startswith(("number.", "input_number.")):
            raise ControlError("Для «Ліміт Gen Shaving» потрібна сутність-число (number), а не сенсор чи перемикач")
        if not e["force"].startswith(("switch.", "input_boolean.")):
            raise ControlError("Gen Force має бути перемикачем (switch)")
        state = self.hass.states.get(e["limit"])
        if not state or state.state in ("unknown", "unavailable"):
            raise ControlError("Сутність «Ліміт Gen Shaving» зараз недоступна (немає значення від інвертора). "
                               "Перевірте зв’язок з інвертором і спробуйте ще раз")
        unit = state.attributes.get("unit_of_measurement")
        if unit not in ("W", "kW"):
            raise ControlError("«Ліміт Gen Shaving» має бути у W або kW; вибрана сутність має інші одиниці")
        try:
            scale = 1000 if unit == "kW" else 1
            low = float(state.attributes["min"]) * scale
            high = float(state.attributes["max"]) * scale
        except (KeyError, TypeError, ValueError):
            return
        if low > cfg.initial or high < cfg.max_target:
            raise ControlError(f"Діапазон «Ліміт Gen Shaving» ({low:g}…{high:g} Вт) не вміщає Старт "
                               f"{cfg.initial:g} Вт і ціль {cfg.max_target:g} Вт")

    # ---------- reading equipment
    def _reading(self, entity: str, kind: str = "number", unit: str | None = None,
                 lag: float = 0.0) -> Reading:
        state = self.hass.states.get(entity) if entity else None
        if not state or state.state in ("unknown", "unavailable"):
            return Reading(None, 0)
        # last_reported moves on every poll even when the value is unchanged.
        stamp = getattr(state, "last_reported", None) or state.last_updated
        stamp = stamp.timestamp() - lag
        value = None
        raw = str(state.state).strip().lower()
        if kind == "bool":
            value = True if raw in ON_STATES else False if raw in OFF_STATES else None
        else:
            try:
                value = float(state.state)
                units = state.attributes.get("unit_of_measurement")
                if unit == "power":
                    value *= {"W": 1, "kW": 1000}[units]
                elif unit == "voltage" and units not in ("V", None):
                    value = None
            except (ValueError, TypeError, KeyError):
                value = None
        return Reading(value, stamp)

    def observe(self, now: float) -> Observation:
        if self.conf["simulation"]:
            due = self.sim.get("due")
            if due and now >= due["at"]:
                self.sim[due["kind"]] = due["value"]
                if due["kind"] == "force":
                    self.sim["connected"] = due["value"]
                self.sim["due"] = None
            r = lambda v: Reading(v, now)  # noqa: E731
            on = self.sim["connected"]
            factor = self.conf["parallel_factor"]
            watts = self.sim["limit"] * factor * .9 if on else 0.0
            return Observation(r(self.sim["limit"]), r(self.sim["force"]), [r(on)],
                               [], [r(watts)], None)
        e = self.conf["entities"]
        lim_rb, force_rb = e.get("limit_readback") or e["limit"], e.get("force_readback") or e["force"]
        return Observation(
            self._reading(lim_rb, unit="power", lag=0 if e.get("limit_readback") else SAME_ENTITY_ACK_DELAY),
            self._reading(force_rb, "bool", lag=0 if e.get("force_readback") else SAME_ENTITY_ACK_DELAY),
            [self._reading(x, "bool") for x in e.get("connected", [])],
            [self._reading(x, unit="voltage") for x in e.get("voltage", [])],
            [self._reading(x, unit="power") for x in e.get("power", [])],
            self._reading(e["enabled"], "bool") if e.get("enabled") else None,
        )

    # ---------- commands
    async def send(self, command):
        if command is None:
            return
        await self.save()  # write-ahead: intent is saved before touching equipment
        if self.conf["simulation"]:
            self.sim["due"] = dict(command, at=time.time() + 3)
            await self.save()
            return
        e = self.conf["entities"]
        now = time.time()
        current = self.observe(now)
        self.engine._fresh(now, current)
        if command["kind"] == "limit" and self.engine.s.phase == "restoring":
            if current.force.value or not current.detached or abs(current.watts) >= self.engine.cfg.zero_power:
                raise ControlError("Перед відновленням ліміту втрачено підтвердження від’єднання")
        if command["kind"] == "force" and command["value"] is True:
            if abs(current.limit.value - self.engine.cfg.initial) > self.engine.cfg.tolerance or not current.detached:
                raise ControlError("Перед запуском не підтверджено малий ліміт або від’єднання входів")
        if command["kind"] == "limit":
            state = self.hass.states.get(e["limit"])
            scale = 1000 if state and state.attributes.get("unit_of_measurement") == "kW" else 1
            domain = e["limit"].split(".")[0]
            service, data = "set_value", {"entity_id": e["limit"], "value": command["value"] / scale}
        else:
            domain = e["force"].split(".")[0]
            service = "turn_on" if command["value"] else "turn_off"
            data = {"entity_id": e["force"]}
        async with asyncio.timeout(10):
            await self.hass.services.async_call(domain, service, data, blocking=True)

    async def act(self, name: str, data: dict):
        if name == "configure":
            async with self.lock:
                await self.configure(data)
            return
        async with self.lock:
            now = time.time()
            before = self.engine.s.log_seq
            if name == "cancel":  # works even with the equipment offline
                self.engine.cancel(now)
                await self.save()
                self.publish_events(before)
                self.notify()
                return
            if not self.conf["simulation"] and self.missing():
                raise ControlError("Спершу виберіть сутності: відкрийте шестерню на плитці")
            o = self.observe(now)
            command = None
            if name == "start":
                command = self.engine.request_start(now, o, int(data.get("duration_minutes", 0)) * 60,
                                                    int(data.get("delay_minutes", 0)) * 60)
            elif name == "stop":
                self.engine.request_stop(now, o)
            elif name == "reset_error" and self.conf["simulation"]:
                # In simulation «Скинути» always returns everything to the start: nothing real to check.
                self.engine.reset_simulation(now)
                cfg = self.engine.cfg
                self.sim = {"limit": max(cfg.initial, cfg.max_target * .8), "force": False,
                            "connected": False, "due": None}
            elif name == "reset_error":
                self.engine.clear_error(now, o)
            try:
                await self.send(command)
            except Exception as err:  # noqa: BLE001
                self.engine.fault(time.time(), f"Помилка надсилання команди: {err}")
            await self.save()
            self.latest = o
            self.publish_events(before)
            self.notify()

    def publish_events(self, before: int):
        for item in self.engine.s.journal:
            if item.get("id", 0) <= before:
                continue
            self.hass.bus.async_fire("logbook_entry", {
                "name": "ТЕХНіКА Генератор", "message": item["text"],
                "domain": DOMAIN, "entity_id": "sensor.tehnika_generator",
            })
            _LOGGER.info("%s", item["text"])

    async def tick(self, _now):
        if self.lock.locked():
            return
        async with self.lock:
            now = time.time()
            before_state = self.engine.dump()
            before = self.engine.s.log_seq
            try:
                o = self.observe(now)
                self.latest = o
                if not self.conf["simulation"] and self.engine.s.phase not in ("off", "error") and self.missing():
                    raise ControlError("Сутності більше не вибрані")
                command = self.engine.tick(now, o)
                await self.send(command)
            except Exception as err:  # noqa: BLE001
                _LOGGER.exception("Generator controller error")
                if self.engine.s.phase not in ("off", "error"):
                    self.engine.fault(time.time(), f"Серверна помилка: {err}")
            if self.engine.dump() != before_state:
                await self.save()
            self.publish_events(before)
            self.notify()

    # ---------- what the card sees
    def attributes(self) -> dict:
        s, cfg = self.engine.s, self.engine.cfg
        o = self.latest
        valid = o is not None and o.valid(time.time(), cfg)
        factor = self.conf["parallel_factor"]
        return {
            "version": VERSION,
            "phase_label": LABELS.get(s.phase, s.phase),
            "simulation": self.conf["simulation"],
            "missing": self.missing(),
            "message": s.message, "error": s.error,
            "target_w": s.target,
            "command_w": s.pending["value"] if s.pending and s.pending["kind"] == "limit" else None,
            "limit_w": o.limit.value if valid else None,
            "total_limit_w": o.limit.value * factor if valid else None,
            "power_w": o.watts if valid else None,
            "force": o.force.value if valid else None,
            "connected": o.attached if valid else None,
            "data_valid": valid,
            "step": s.step_index, "steps": s.step_total,
            "start_at": s.start_at, "stop_at": s.stop_at, "next_at": s.next_at,
            "deadline": s.deadline, "connected_at": s.connected_at,
            "duration_minutes": s.duration // 60,
            "journal": s.journal[-JOURNAL_ATTR:],
            "config": {"entities": self.conf["entities"], "settings": asdict(cfg),
                       "parallel_factor": factor, "devices": self.conf["devices"],
                       "force_button": self.conf["force_button"],
                       "manual_registers": self.conf["manual_registers"]},
            "server_at": time.time(),
        }
