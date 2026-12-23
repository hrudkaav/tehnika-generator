"""Adapter tests with small Home Assistant stubs (not a real HA boot).

A fake inverter answers service calls the way a polled Solarman entity does:
the new value appears only after the next poll.
"""
import asyncio
from datetime import datetime, timezone
import importlib.util
import json
from pathlib import Path
import sys
import time
import types
import unittest

ROOT = Path(__file__).resolve().parents[1]
PKG = ROOT / "custom_components/tehnika_generator"


def stub(name, **attrs):
    mod = types.ModuleType(name)
    mod.__dict__.update(attrs)
    sys.modules[name] = mod
    return mod


class HAError(Exception):
    pass


class FakeStore:
    def __init__(self, *a):
        self.data = None

    async def async_load(self):
        return self.data

    async def async_save(self, data):
        self.data = json.loads(json.dumps(data))


ident = lambda *a, **k: (a[0] if a else None)  # noqa: E731
stub("voluptuous", Schema=lambda x, **_: x, Optional=lambda k, **_: k, In=ident, All=ident,
     Coerce=ident, Range=lambda **_: None, PREVENT_EXTRA=object())
stub("homeassistant")
stub("homeassistant.config_entries", ConfigEntry=object)
stub("homeassistant.const", EVENT_HOMEASSISTANT_STOP="stop")
stub("homeassistant.core", HomeAssistant=object, ServiceCall=object, callback=lambda f: f)
stub("homeassistant.exceptions", HomeAssistantError=HAError)
helpers = stub("homeassistant.helpers")
helpers.config_validation = stub("homeassistant.helpers.config_validation", boolean=bool,
                                 config_entry_only_config_schema=lambda d: None)
stub("homeassistant.helpers.event", async_track_time_interval=lambda *a: None)
stub("homeassistant.helpers.storage", Store=FakeStore)

pkg = types.ModuleType("tg")
pkg.__path__ = [str(PKG)]
sys.modules["tg"] = pkg
for sub in ("const", "engine"):
    spec = importlib.util.spec_from_file_location(f"tg.{sub}", PKG / f"{sub}.py")
    mod = importlib.util.module_from_spec(spec)
    sys.modules[f"tg.{sub}"] = mod
    spec.loader.exec_module(mod)
spec = importlib.util.spec_from_file_location("tg.adapter", PKG / "__init__.py", submodule_search_locations=[str(PKG)])
adapter = importlib.util.module_from_spec(spec)
adapter.__package__ = "tg"
sys.modules["tg.adapter"] = adapter
spec.loader.exec_module(adapter)


class Clock:
    t = 1_000_000.0


class State:
    def __init__(self, value, unit=None, **attrs):
        self.state = str(value)
        self.attributes = {"unit_of_measurement": unit, **attrs}
        self.stamp()

    def stamp(self):
        self.last_reported = self.last_updated = datetime.fromtimestamp(Clock.t, timezone.utc)


class Inverter:
    """Two inverters in parallel; the limit is written to the master only."""

    def __init__(self, unit="W", limit=6000):
        scale = 1000 if unit == "kW" else 1
        self.unit, self.scale = unit, scale
        self.raw = {
            "number.gen_shaving": State(limit / scale, unit, min=0, max=20000 / scale, step=1),
            "switch.gen_force": State("off"),
            "sensor.gen_power_1": State(0, "W"), "sensor.gen_power_2": State(0, "W"),
            "binary_sensor.gen_1": State("off"), "binary_sensor.gen_2": State("off"),
        }
        self.limit, self.force = limit, False
        self.calls = []
        self.states = types.SimpleNamespace(get=self.raw.get)
        self.services = types.SimpleNamespace(async_call=self.call)
        self.bus = types.SimpleNamespace(async_fire=lambda *a: None)

    async def call(self, domain, service, data, blocking=False):
        self.calls.append((Clock.t, domain, service, dict(data)))
        if service == "set_value":
            self.limit = data["value"] * self.scale
        else:
            self.force = service == "turn_on"

    def poll(self):
        """Every second: values change only through the polled readback."""
        self.raw["number.gen_shaving"].state = str(self.limit / self.scale)
        self.raw["switch.gen_force"].state = "on" if self.force else "off"
        for i in (1, 2):
            self.raw[f"binary_sensor.gen_{i}"].state = "on" if self.force else "off"
            self.raw[f"sensor.gen_power_{i}"].state = str(self.limit * .45 if self.force else 0)
        for s in self.raw.values():
            s.stamp()


ENTITIES = {"limit": "number.gen_shaving", "force": "switch.gen_force",
            "power": ["sensor.gen_power_1", "sensor.gen_power_2"],
            "connected": ["binary_sensor.gen_1", "binary_sensor.gen_2"]}
SETTINGS = {"initial": 1000, "step": 1000, "interval": 10, "max_target": 8000,
            "unload_power": 2500, "zero_power": 300}


class AdapterTests(unittest.TestCase):
    def setUp(self):
        Clock.t = 1_000_000.0
        self._time = adapter.time.time
        adapter.time.time = lambda: Clock.t

    def tearDown(self):
        adapter.time.time = self._time

    def run_cycle(self, unit="W"):
        hass = Inverter(unit)
        c = adapter.Controller(hass)

        async def go():
            await c.load()
            await c.act("configure", {"entities": ENTITIES, "settings": SETTINGS,
                                      "simulation": False, "parallel_factor": 2})
            await c.act("start", {})
            for _ in range(400):
                Clock.t += 1
                hass.poll()
                await c.tick(None)
                if c.engine.s.phase == "running":
                    break
            self.assertEqual(c.engine.s.phase, "running", c.engine.s.journal[-3:])
            await c.act("stop", {})
            for _ in range(600):
                Clock.t += 1
                hass.poll()
                await c.tick(None)
                if c.engine.s.phase == "off":
                    break
            self.assertEqual(c.engine.s.phase, "off", c.engine.s.journal[-3:])
        asyncio.run(go())
        return hass, c

    def test_full_cycle_in_watts(self):
        hass, c = self.run_cycle()
        limits = [(t, d["value"]) for t, _, s, d in hass.calls if s == "set_value"]
        values = [v for _, v in limits]
        self.assertEqual(values[0], 1000)                       # start low
        self.assertIn(6000, values)                             # ramps to the saved target exactly
        self.assertEqual(values[-1], 6000)                      # target restored at the end
        self.assertTrue(max(values) <= 6000)
        ramp = [t for t, v in limits[1:values.index(6000) + 1]]
        self.assertTrue(all(b - a >= 10 for a, b in zip(ramp, ramp[1:])))  # 10 s interval
        force = [s for _, _, s, _ in hass.calls if s.startswith("turn_")]
        self.assertEqual(force, ["turn_on", "turn_off"])
        first_force = next(i for i, x in enumerate(hass.calls) if x[2] == "turn_on")
        self.assertEqual(hass.calls[first_force - 1][3]["value"], 1000)  # small limit before Gen Force

    def test_kw_entity_gets_kw_values(self):
        hass, _ = self.run_cycle("kW")
        values = [d["value"] for _, _, s, d in hass.calls if s == "set_value"]
        self.assertEqual(values[0], 1.0)
        self.assertEqual(values[-1], 6.0)

    def test_live_mode_requires_entities(self):
        hass = Inverter()
        c = adapter.Controller(hass)

        async def go():
            await c.load()
            with self.assertRaises(adapter.ControlError):
                await c.act("configure", {"simulation": False})
        asyncio.run(go())

    def test_simulation_never_calls_equipment(self):
        hass = Inverter()
        c = adapter.Controller(hass)

        async def go():
            await c.load()
            await c.act("configure", {"settings": SETTINGS, "parallel_factor": 2})
            await c.act("start", {"duration_minutes": 30})
            for _ in range(300):
                Clock.t += 1
                await c.tick(None)
            self.assertEqual(c.engine.s.phase, "running")
        asyncio.run(go())
        self.assertEqual(hass.calls, [])

    def test_restart_mid_session_does_not_resume(self):
        hass = Inverter()
        c = adapter.Controller(hass)

        async def go():
            await c.load()
            await c.act("configure", {"entities": ENTITIES, "settings": SETTINGS, "simulation": False})
            await c.act("start", {})
            for _ in range(30):
                Clock.t += 1
                hass.poll()
                await c.tick(None)
            saved = c.store.data
            c2 = adapter.Controller(hass)
            c2.store.data = saved
            await c2.load()
            self.assertEqual(c2.engine.s.phase, "error")
            self.assertEqual(c2.conf["entities"]["limit"], "number.gen_shaving")
        asyncio.run(go())

    def test_settings_locked_while_active(self):
        hass = Inverter()
        c = adapter.Controller(hass)

        async def go():
            await c.load()
            await c.act("configure", {"settings": SETTINGS})
            await c.act("start", {})
            with self.assertRaises(adapter.ControlError):
                await c.act("configure", {"settings": {"step": 2000}})
        asyncio.run(go())

    def test_simulation_reset_leaves_a_stuck_stop(self):
        """Simulation with a threshold below start × inverters: the stop cannot finish; «Скинути» still works."""
        hass = Inverter()
        c = adapter.Controller(hass)

        async def go():
            await c.load()
            await c.act("configure", {"settings": {**SETTINGS, "unload_power": 2200}, "parallel_factor": 3})
            await c.act("start", {})
            for _ in range(400):
                Clock.t += 1
                await c.tick(None)
                if c.engine.s.phase == "ramping":
                    break
            await c.act("stop", {})
            for _ in range(400):
                Clock.t += 1
                await c.tick(None)
                if c.engine.s.phase in ("off", "error"):
                    break
            self.assertEqual(c.engine.s.phase, "error")
            await c.act("reset_error", {})
            self.assertEqual(c.engine.s.phase, "off")
            self.assertFalse(c.sim["force"])
            await c.act("start", {})                         # a new test can start right away
            self.assertNotEqual(c.engine.s.phase, "off")
            self.assertEqual([x for x in hass.calls], [])    # nothing ever went to the inverter
        asyncio.run(go())

    def test_system_devices_are_saved(self):
        hass = Inverter()
        c = adapter.Controller(hass)

        async def go():
            await c.load()
            self.assertIsNone(c.attributes()["config"]["devices"])
            await c.act("configure", {"devices": ["dev_a", "dev_b", "dev_a"]})
            self.assertEqual(c.attributes()["config"]["devices"], ["dev_a", "dev_b"])
            c2 = adapter.Controller(hass)
            c2.store.data = c.store.data
            await c2.load()
            self.assertEqual(c2.conf["devices"], ["dev_a", "dev_b"])
        asyncio.run(go())

    def test_force_button_settings(self):
        hass = Inverter()
        c = adapter.Controller(hass)

        async def go():
            await c.load()
            self.assertIsNone(c.attributes()["config"]["force_button"])
            await c.act("configure", {"force_button": {"device": "dev_a"}})
            self.assertEqual(c.attributes()["config"]["force_button"],
                             {"device": "dev_a", "address": 93, "on_value": 17, "off_value": 0})
            with self.assertRaises(adapter.ControlError):
                await c.act("configure", {"force_button": {"device": "dev_a", "on_value": 1, "off_value": 1}})
            with self.assertRaises(adapter.ControlError):
                await c.act("configure", {"force_button": {"device": "dev_a", "address": 70000}})
            await c.act("configure", {"force_button": {}})          # no device: no button
            self.assertIsNone(c.attributes()["config"]["force_button"])
        asyncio.run(go())


    def test_manual_registers(self):
        hass = Inverter()
        c = adapter.Controller(hass)

        async def go():
            await c.load()
            # Nothing is known by default: the tile shows «регістр не знайдено» and writes nothing.
            self.assertEqual(c.attributes()["config"]["manual_registers"], {"peak_shaving": None, "limit": None})
            await c.act("configure", {"manual_registers": {"peak_shaving": {"address": 300, "on_value": 1, "off_value": 0},
                                                            "limit": {"address": 301, "unit_w": 10}}})
            self.assertEqual(c.attributes()["config"]["manual_registers"],
                             {"peak_shaving": {"address": 300, "on_value": 1, "off_value": 0},
                              "limit": {"address": 301, "unit_w": 10.0}})
            with self.assertRaises(adapter.ControlError):
                await c.act("configure", {"manual_registers": {"peak_shaving": {"address": 300, "on_value": 1, "off_value": 1}}})
            with self.assertRaises(adapter.ControlError):
                await c.act("configure", {"manual_registers": {"limit": {"address": 301, "unit_w": 0}}})
            await c.act("configure", {"manual_registers": {"peak_shaving": {"address": ""}, "limit": {}}})
            self.assertEqual(c.attributes()["config"]["manual_registers"], {"peak_shaving": None, "limit": None})
        asyncio.run(go())

if __name__ == "__main__":
    unittest.main()
