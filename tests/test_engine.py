"""Behavior tests without Home Assistant or hardware dependencies."""
import importlib.util
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("tehnika_engine", ROOT / "custom_components/tehnika_generator/engine.py")
module = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = module
spec.loader.exec_module(module)
Engine, Observation, Reading, ControlError, Settings = module.Engine, module.Observation, module.Reading, module.ControlError, module.Settings
LEGACY = dict(initial=5000, step=5000, interval=5, max_target=35000, unload_power=11000, stale=16, ack_timeout=25)


class Rig:
    def __init__(self, target=35000):
        self.now = 1000000
        self.limit = target
        self.force = self.connected = False
        self.enabled = True
        self.power_override = None
        self.commands = []
        self.engine = Engine(Settings(**LEGACY))
        self.frozen = False

    def observe(self):
        stamp = self.now - 100 if self.frozen else self.now
        r = lambda v: Reading(v, stamp)
        watts = min(self.limit * 1.8, 66000) if self.connected else 0
        if self.power_override is not None:
            watts = self.power_override
        return Observation(r(self.limit), r(self.force), [r(self.connected), r(self.connected)],
                           [r(230 if self.connected else 0)] * 6, [r(watts)], r(self.enabled))

    def command(self, cmd):
        if not cmd:
            return
        self.commands.append(cmd.copy())
        if cmd["kind"] == "limit":
            self.limit = cmd["value"]
        else:
            self.force = self.connected = cmd["value"]

    def start(self, duration=0, delay=0):
        self.command(self.engine.request_start(self.now, self.observe(), duration, delay))

    def tick(self, seconds=1):
        for _ in range(seconds):
            self.now += 1
            self.command(self.engine.tick(self.now, self.observe()))

    def until(self, phase, limit=300):
        for _ in range(limit):
            if self.engine.s.phase == phase:
                return
            self.tick()
        raise AssertionError(f"Did not reach {phase}: {self.engine.dump()}")


class EngineTests(unittest.TestCase):
    def test_full_cycle_command_order_and_restore(self):
        r = Rig();r.start();r.until("running")
        self.assertEqual([(c["kind"], c["value"]) for c in r.commands[:2]], [("limit", 5000), ("force", True)])
        self.assertEqual([c["value"] for c in r.commands if c["kind"] == "limit"], list(range(5000,35001,5000)))
        ramps = [c["at"] for c in r.commands if c["kind"] == "limit"]
        self.assertTrue(all(b-a >= 5 for a,b in zip(ramps,ramps[1:])))
        r.engine.request_stop(r.now,r.observe());r.until("off")
        self.assertEqual(r.limit,35000)
        off = next(c for c in r.commands if c["kind"] == "force" and c["value"] is False)
        self.assertGreaterEqual(r.commands[-1]["at"]-off["at"],21)
        self.assertFalse(r.connected)

    def test_exact_final_step(self):
        r=Rig(33000);r.start();r.until("running")
        values=[c["value"] for c in r.commands if c["kind"]=="limit"]
        self.assertEqual(values[-2:],[30000,33000]);self.assertLessEqual(max(values),33000)

    def test_zero_load_still_connects(self):
        r=Rig();r.power_override=0;r.start();r.until("running")
        self.assertIsNotNone(r.engine.s.connected_at)

    def test_double_start_rejected(self):
        r=Rig();r.start()
        with self.assertRaises(ControlError):r.start()

    def test_stop_during_ramp_keeps_original_target(self):
        r=Rig();r.start();r.until("ramping");r.tick(7)
        self.assertLess(r.limit,35000)
        r.engine.request_stop(r.now,r.observe());r.until("off")
        self.assertEqual(r.limit,35000);self.assertEqual(r.engine.s.target,35000)

    def test_stop_before_first_ack_never_starts_engine(self):
        r=Rig();r.start();r.engine.request_stop(r.now,r.observe());r.until("off")
        self.assertFalse(any(c["kind"]=="force" and c["value"] is True for c in r.commands))

    def test_timer_starts_at_connection_and_stops_on_deadline(self):
        r=Rig();r.start(duration=1800)
        self.assertIsNone(r.engine.s.stop_at)
        r.until("running");stop=r.engine.s.stop_at
        self.assertEqual(stop,r.engine.s.connected_at+1800)
        r.tick(int(stop-r.now));self.assertTrue(r.engine.s.stopping);r.until("off")

    def test_schedule_and_cancel(self):
        r=Rig();r.start(duration=1800,delay=1800)
        self.assertFalse(r.commands);self.assertEqual(r.engine.s.phase,"scheduled")
        r.engine.cancel(r.now);r.tick(1801);self.assertFalse(r.commands)

    def test_schedule_rechecks_and_captures_current_target(self):
        r=Rig();r.start(duration=1800,delay=1800);r.limit=30000
        r.tick(1800);self.assertEqual(r.engine.s.target,30000);r.until("running")

    def test_schedule_missed_after_reboot_is_cancelled(self):
        r=Rig();r.start(duration=1800,delay=1800)
        restored=Engine(Settings(**LEGACY), saved=r.engine.dump());restored.restart(r.now+2000)
        self.assertEqual(restored.s.phase,"off")

    def test_schedule_future_survives_reboot(self):
        r=Rig();r.start(duration=1800,delay=1800)
        restored=Engine(Settings(**LEGACY), saved=r.engine.dump());restored.restart(r.now+60)
        self.assertEqual(restored.s.phase,"scheduled");self.assertEqual(restored.s.start_at,r.now+1800)

    def test_reboot_mid_ramp_requires_operator_and_keeps_target(self):
        r=Rig();r.start();r.until("ramping");r.tick(7)
        r.engine=Engine(Settings(**LEGACY), saved=r.engine.dump());r.engine.restart(r.now)
        self.assertEqual(r.engine.s.phase,"error");self.assertEqual(r.engine.s.target,35000)
        r.engine.request_stop(r.now,r.observe());r.until("off");self.assertEqual(r.limit,35000)

    def test_freshness_loss_freezes_writes(self):
        r=Rig();r.start();r.until("ramping");before=len(r.commands);r.frozen=True;r.tick(20)
        self.assertEqual(r.engine.s.phase,"error");self.assertEqual(len(r.commands),before)

    def test_unknown_is_not_zero(self):
        r=Rig();o=r.observe();o.power[0].value=None
        with self.assertRaises(ControlError):r.engine.request_start(r.now,o)

    def test_no_ack_from_old_timestamp(self):
        r=Rig();r.start();cmd=r.engine.s.pending.copy()
        for i in range(25):
            r.now+=1;o=r.observe();o.limit.at=cmd["at"]
            self.assertIsNone(r.engine.tick(r.now,o))
        self.assertEqual(r.engine.s.phase,"error");self.assertFalse(r.force)

    def test_manual_limit_change_freezes_ramp(self):
        r=Rig();r.start();r.until("ramping");r.limit=15000;r.tick()
        self.assertEqual(r.engine.s.phase,"error")

    def test_manual_force_off_freezes_and_allows_controlled_restore(self):
        r=Rig();r.start();r.until("running");r.force=r.connected=False;r.tick()
        self.assertEqual(r.engine.s.phase,"error")
        # A deliberate stop should restore settings without re-enabling force.
        r.engine.request_stop(r.now,r.observe());r.until("off")
        self.assertEqual(r.limit,35000)

    def test_invalid_initial_limits_rejected(self):
        for v in [0,4000,40000,float("nan")]:
            r=Rig(v)
            with self.assertRaises(ControlError):r.start()
            self.assertFalse(r.commands)

    def test_no_restore_while_still_connected_at_zero_power(self):
        r=Rig();r.start();r.until("running");r.engine.request_stop(r.now,r.observe())
        r.until("disconnecting");r.connected=True;r.power_override=0
        # Acknowledge force OFF but simulate stuck input contactors.
        r.tick(200)
        self.assertEqual(r.engine.s.phase,"error");self.assertEqual(r.limit,5000)

    def test_connection_lost_during_additional_hold_blocks_restore(self):
        r=Rig();r.start();r.until("running");r.engine.request_stop(r.now,r.observe());r.until("restore_wait")
        r.connected=True;r.tick();self.assertEqual(r.engine.s.phase,"error");self.assertEqual(r.limit,5000)

    def test_disabled_shaving_blocks_start(self):
        r=Rig();r.enabled=False
        with self.assertRaises(ControlError):r.start()

    def test_schedule_outage_same_process_missed(self):
        r=Rig();r.start(duration=1800,delay=1800);r.now+=2000;r.tick()
        self.assertEqual(r.engine.s.phase,"off");self.assertFalse(r.commands)

    def test_journal_rollover_keeps_monotonic_ids(self):
        e=Engine(Settings(**LEGACY))
        for i in range(400):e.log(i,str(i))
        self.assertEqual(len(e.s.journal),300);self.assertEqual(e.s.journal[-1]["id"],400)

    def test_journal_ids_continue_across_sessions(self):
        r=Rig();r.start();r.until("running");r.engine.request_stop(r.now,r.observe());r.until("off")
        before=r.engine.s.log_seq;r.start()
        self.assertGreater(r.engine.s.journal[-1]['id'],before)

    def test_disconnection_zero_power_hold_restarts_after_spike(self):
        r=Rig();r.start();r.until("running");r.engine.request_stop(r.now,r.observe());r.until("disconnecting")
        r.tick(6);r.power_override=600;r.tick();r.power_override=0;r.tick(9)
        self.assertEqual(r.engine.s.phase,"disconnecting")
        r.tick(2);self.assertEqual(r.engine.s.phase,"restore_wait")

    def test_no_connection_times_out_without_ramp(self):
        r=Rig();r.start();r.tick(2);r.connected=False;r.tick(181)
        self.assertEqual(r.engine.s.phase,"error");self.assertEqual(r.limit,5000)


if __name__=="__main__":unittest.main()


class NewDefaultsTests(unittest.TestCase):
    """0.1: neutral defaults, 10 s interval, optional voltage and Peak Shaving."""

    def rig(self, **cfg):
        r = Rig(target=cfg.pop("target", 4000))
        r.engine = Engine(Settings(**cfg))
        return r

    def test_ten_second_interval_between_steps(self):
        r = self.rig(initial=1000, step=1000, max_target=5000, unload_power=2500)
        r.start(); r.until("ramping")
        sent = []
        for _ in range(60):
            r.tick()
            if r.commands and r.commands[-1] not in sent:
                sent.append(r.commands[-1])
        limits = [c for c in sent if c["kind"] == "limit"]
        self.assertTrue(all(b["at"] - a["at"] >= 10 for a, b in zip(limits, limits[1:])))
        r.until("running"); self.assertEqual(r.limit, 4000)

    def test_without_voltage_and_shaving_entities(self):
        r = self.rig(initial=1000, step=1000, max_target=5000, unload_power=2500)
        base = r.observe
        def observe():
            o = base(); o.voltage = []; o.enabled = None; return o
        r.observe = observe
        r.start(); r.until("running")
        r.engine.request_stop(r.now, r.observe()); r.until("off")
        self.assertEqual(r.limit, 4000); self.assertFalse(r.force)

    def test_target_above_allowed_is_refused(self):
        r = self.rig(initial=1000, step=1000, max_target=3000, target=4000)
        with self.assertRaises(ControlError):
            r.start()
