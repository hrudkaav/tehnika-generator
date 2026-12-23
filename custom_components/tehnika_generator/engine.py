"""Persistent generator state machine. No Home Assistant imports or device I/O.

All numeric powers are watts; timestamps are UTC Unix seconds. Every command
is returned to the adapter only after it has entered the persisted state.
"""
from dataclasses import asdict, dataclass, field
import math


class ControlError(ValueError):
    """Rejected user request or invalid equipment observation."""


@dataclass
class Settings:
    # Limits are the values written to the Gen Shaving entity (W).
    # Defaults are neutral; every site sets its own numbers in the card.
    initial: float = 1000
    step: float = 1000
    interval: float = 10
    max_target: float = 5000
    stale: float = 30
    ack_timeout: float = 30
    connect_timeout: float = 180
    unload_timeout: float = 120
    disconnect_timeout: float = 180
    voltage_min: float = 190
    voltage_max: float = 260
    connect_stable: float = 10
    unload_power: float = 2200
    unload_stable: float = 5
    zero_power: float = 500
    zero_stable: float = 10
    restore_delay: float = 10
    tolerance: float = 1


@dataclass
class Reading:
    value: object
    at: float


@dataclass
class Observation:
    limit: Reading
    force: Reading
    connected: list[Reading]
    voltage: list[Reading]
    power: list[Reading]
    enabled: Reading

    def valid(self, now, cfg):
        # Voltage sensors and the Peak Shaving switch are optional (enabled=None).
        all_readings = [self.limit, self.force, *([self.enabled] if self.enabled else []),
                        *self.connected, *self.voltage, *self.power]
        if not self.connected or not self.power:
            return False
        if any(r.value is None or not math.isfinite(r.at) or
               not 0 <= now - r.at <= cfg.stale for r in all_readings):
            return False
        if any(type(r.value) is not bool for r in
               [self.force, *([self.enabled] if self.enabled else []), *self.connected]):
            return False
        return all(type(r.value) in (int, float) and math.isfinite(r.value)
                   for r in [self.limit, *self.voltage, *self.power])

    @property
    def shaving_on(self):
        return self.enabled is None or self.enabled.value is True

    def voltage_ok(self, cfg):
        return all(cfg.voltage_min <= r.value <= cfg.voltage_max for r in self.voltage)

    @property
    def watts(self):
        return sum(r.value for r in self.power)

    @property
    def attached(self):
        return all(r.value is True for r in self.connected)

    @property
    def detached(self):
        return all(r.value is False for r in self.connected)


@dataclass
class Session:
    phase: str = "off"
    target: float | None = None
    expected: float | None = None
    pending: dict | None = None
    start_at: float | None = None
    stop_at: float | None = None
    duration: int = 0
    connected_at: float | None = None
    next_at: float | None = None
    deadline: float | None = None
    stable_since: float | None = None
    stopping: bool = False
    force_sent: bool = False
    step_index: int = 0
    step_total: int = 0
    message: str = "Готово до запуску"
    error: str | None = None
    log_seq: int = 0
    journal: list = field(default_factory=list)


LABELS = {
    "off": "Вимкнено", "scheduled": "Заплановано", "starting": "Запуск",
    "connecting": "Очікування підключення", "ramping": "Набір потужності",
    "running": "Працює", "unloading": "Розвантаження",
    "disconnecting": "Очікування від’єднання", "settling": "Очікування від’єднання",
    "restore_wait": "Відновлення налаштувань", "restoring": "Відновлення налаштувань",
    "error": "Помилка",
}


class Engine:
    def __init__(self, settings=None, saved=None):
        self.cfg = settings or Settings()
        known = Session.__dataclass_fields__
        self.s = Session(**{k: v for k, v in (saved or {}).items() if k in known})

    def dump(self):
        return asdict(self.s)

    def log(self, now, text, kind="info"):
        self.s.message = text
        self.s.log_seq += 1
        self.s.journal.append({"id": self.s.log_seq, "at": now, "text": text, "kind": kind})
        self.s.journal = self.s.journal[-300:]

    def fault(self, now, text):
        self.s.phase, self.s.error = "error", text
        self.s.pending = None
        self.s.next_at = self.s.deadline = self.s.stable_since = None
        self.log(now, text, "error")

    def _fresh(self, now, o):
        if not o.valid(now, self.cfg):
            raise ControlError("Немає свіжих даних від інвертора: одна з вибраних сутностей недоступна або давно не оновлювалась. "
                               "Перевірте зв’язок з інвертором; автоматичні зміни призупинено")

    def _target_ok(self, value):
        if not self.cfg.initial <= value <= self.cfg.max_target:
            raise ControlError(
                f"Поточний ліміт Gen Shaving ({value:g} Вт) поза дозволеними межами: має бути від Старту "
                f"{self.cfg.initial:g} Вт до «Дозволена ціль» {self.cfg.max_target:g} Вт. "
                f"Змініть «Дозволена ціль» у налаштуваннях плитки (шестерня) або ліміт Gen Shaving в інверторі")

    def request_start(self, now, o, duration=0, delay=0):
        if self.s.phase != "off":
            raise ControlError("Уже є активний сценарій або невирішена помилка")
        if duration != 0 and (not 1800 <= duration <= 18000 or duration % 1800):
            raise ControlError("Тривалість: 30 хв — 5 год, крок 30 хв")
        if delay and (not 1800 <= delay <= 36000 or delay % 1800 or not duration):
            raise ControlError("Затримка: 30 хв — 10 год; оберіть тривалість роботи")
        self._fresh(now, o)
        if o.force.value or not o.detached or abs(o.watts) >= self.cfg.zero_power:
            raise ControlError("Генератор уже підключений або Gen Force увімкнено: плавний запуск можливий лише з вимкненого стану")
        if not o.shaving_on:
            raise ControlError("Gen Peak Shaving вимкнений в інверторі: увімкніть його (перемикач «Дозвіл Gen Peak Shaving» "
                               "у налаштуваннях плитки показує, який саме), потім запускайте")
        self._target_ok(o.limit.value)
        journal = self.s.journal
        self.s = Session(journal=journal, duration=duration, log_seq=self.s.log_seq)
        if delay:
            self.s.phase, self.s.start_at = "scheduled", now + delay
            self.log(now, "Створено відкладений запуск")
            return None
        return self._begin(now, o)

    def _begin(self, now, o):
        self._fresh(now, o)
        if o.force.value or not o.detached or abs(o.watts) >= self.cfg.zero_power or not o.shaving_on:
            raise ControlError("Початковий стан генератора змінився; запуск скасовано")
        self._target_ok(o.limit.value)
        self.s.target = o.limit.value
        self.s.phase = "starting"
        self.log(now, f"Збережено ціль: {self.s.target:g} Вт")
        return self._command(now, "limit", self.cfg.initial)

    def cancel(self, now):
        if self.s.phase != "scheduled":
            raise ControlError("Немає відкладеного запуску")
        self.s.phase, self.s.start_at = "off", None
        self.log(now, "Відкладений запуск скасовано")

    def request_stop(self, now, o):
        if self.s.phase == "scheduled":
            self.cancel(now)
            return
        if self.s.phase == "off":
            raise ControlError("Немає активного сеансу")
        if self.s.stopping and self.s.phase != "error":
            return
        self._fresh(now, o)
        if self.s.target is None:
            raise ControlError("Немає збереженої цілі; потрібна перевірка оператором")
        self._target_ok(o.limit.value)
        self.s.stopping, self.s.error = True, None
        self.s.force_sent = o.force.value or bool(self.s.pending and
            self.s.pending["kind"] == "force" and self.s.pending["value"] is True)
        self.s.phase = "unloading"
        # In-flight commands must be acknowledged before any further write.
        if self.s.pending is None:
            self.s.expected = o.limit.value
        self.s.step_total = math.ceil(max(0, o.limit.value - self.cfg.initial) / self.cfg.step)
        self.s.step_index = 0
        self.s.next_at = now
        self.s.deadline = now + self.cfg.unload_timeout + self.s.step_total * self.cfg.interval
        self.s.stable_since = None
        self.log(now, "Запитано плавну зупинку; початкова ціль сеансу збережена")

    def clear_error(self, now, o):
        if self.s.phase != "error":
            raise ControlError("Немає помилки")
        self._fresh(now, o)
        if o.force.value or not o.detached or abs(o.watts) >= self.cfg.zero_power:
            raise ControlError("Спочатку підтвердьте від’єднання генератора")
        if self.s.target is not None and abs(o.limit.value - self.s.target) > self.cfg.tolerance:
            raise ControlError("Спочатку виконайте плавну зупинку з відновленням цілі")
        self.s.phase, self.s.error, self.s.stopping = "off", None, False
        self.s.stop_at = self.s.start_at = None
        self.log(now, "Помилку скинуто після перевірки стану")

    def reset_simulation(self, now):
        """Simulation only: back to «off» from any phase; the journal is kept."""
        journal, seq = self.s.journal, self.s.log_seq
        self.s = Session(journal=journal, log_seq=seq)
        self.log(now, "Імітацію скинуто: усе повернуто в початковий стан")

    def restart(self, now):
        # No command is replayed automatically across an uncertain shutdown.
        if self.s.phase == "scheduled":
            if now >= self.s.start_at:
                self.s.phase, self.s.start_at = "off", None
                self.log(now, "Пропущений запуск скасовано після перезапуску HA", "warning")
        elif self.s.phase not in ("off", "error"):
            self.fault(now, "HA перезапущено: звірте обладнання та натисніть плавну зупинку; ціль і строки збережено")

    def _command(self, now, kind, value):
        cmd = {"kind": kind, "value": value, "at": now}
        self.s.pending = cmd
        self.s.deadline = now + self.cfg.ack_timeout
        self.log(now, f"Команда: {'ліміт' if kind == 'limit' else 'Gen Force'} → "
                      f"{f'{value:g} Вт' if kind == 'limit' else ('увімк.' if value else 'вимк.')}")
        if kind == "force" and value is True:
            self.s.force_sent = True
        return cmd

    def _held(self, now, condition, seconds):
        if not condition:
            self.s.stable_since = None
            return False
        if self.s.stable_since is None:
            self.s.stable_since = now
        return now - self.s.stable_since >= seconds

    def _phase(self, now, phase, timeout=None):
        self.s.phase = phase
        self.s.stable_since = None
        self.s.deadline = now + timeout if timeout is not None else None

    def tick(self, now, o):
        s, cfg = self.s, self.cfg
        if s.phase in ("off", "error"):
            return None
        if s.phase == "scheduled":
            if now < s.start_at:
                return None
            # A long HA freeze must not launch a generator hours late either.
            if now - s.start_at > 30:
                self.cancel(now)
                self.log(now, "Пропущений час запуску: автоматичний запуск скасовано", "warning")
                return None
            self.log(now, "Виконується відкладений запуск")
            try:
                return self._begin(now, o)
            except ControlError as err:
                self.fault(now, str(err))
                return None
        try:
            self._fresh(now, o)
        except ControlError as err:
            self.fault(now, str(err))
            return None
        if not o.shaving_on:
            self.fault(now, "Gen Peak Shaving вимкнено; автоматичні зміни призупинено")
            return None
        if s.pending:
            cmd = s.pending
            reading = o.limit if cmd["kind"] == "limit" else o.force
            matches = (abs(reading.value - cmd["value"]) <= cfg.tolerance
                       if cmd["kind"] == "limit" else reading.value is cmd["value"])
            # An optimistic write entity is never used as this readback.
            if reading.at > cmd["at"] and matches:
                self.log(now, "Підтверджено: " + (f"ліміт {cmd['value']:g} Вт" if cmd["kind"] == "limit"
                                                    else f"Gen Force {'увімк.' if cmd['value'] else 'вимк.'}"))
                s.pending = None
                if cmd["kind"] == "limit":
                    s.expected = cmd["value"]
                    # The interval is a minimum between commands; slow
                    # acknowledgements extend it instead of overlapping writes.
                    s.next_at = max(now, cmd["at"] + cfg.interval)
                if s.phase == "starting":
                    self._phase(now, "connecting", cfg.connect_timeout)
                    return self._command(now, "force", True)
                if s.phase == "connecting":
                    s.deadline = now + cfg.connect_timeout
                    self.log(now, "Очікуємо підключення та стабільну напругу")
                elif s.phase == "disconnecting":
                    s.deadline = now + cfg.disconnect_timeout
                    self.log(now, "Gen Force вимкнено; очікуємо від’єднання входів")
                elif s.phase == "restoring":
                    s.phase, s.stopping = "off", False
                    s.stop_at = s.start_at = s.next_at = s.deadline = None
                    self.log(now, "Ліміт відновлено; входи від’єднані. Зупинку двигуна визначає контролер")
                    return None
                elif s.phase == "unloading":
                    s.deadline = now + cfg.unload_timeout + max(0, s.step_total - s.step_index) * cfg.interval
            elif now >= s.deadline:
                self.fault(now, "Немає незалежного підтвердження команди за відведений час")
            return None
        if s.expected is not None and abs(o.limit.value - s.expected) > cfg.tolerance:
            self.fault(now, "Ліміт змінено вручну або зовнішнім сценарієм; автоматичні зміни призупинено")
            return None
        if s.phase in ("ramping", "running", "unloading") and s.force_sent and not o.force.value:
            self.fault(now, "Gen Force вимкнено поза сценарієм; перевірте обладнання")
            return None
        if s.phase in ("ramping", "running") and (not o.attached or
                not o.voltage_ok(cfg)):
            self.fault(now, "Втрачено підтверджене підключення або допустиму напругу")
            return None
        if s.stop_at is not None and now >= s.stop_at and not s.stopping:
            self.log(now, "Таймер завершено; починається плавна зупинка")
            self.request_stop(now, o)
            return None
        if s.phase == "connecting":
            good = o.force.value and o.attached and o.voltage_ok(cfg)
            if self._held(now, good, cfg.connect_stable):
                s.connected_at = now
                s.stop_at = now + s.duration if s.duration else None
                s.step_index = 0
                s.step_total = math.ceil((s.target - cfg.initial) / cfg.step)
                self._phase(now, "ramping")
                s.next_at = now + cfg.interval
                self.log(now, "Підключення підтверджено; відлік роботи розпочато")
            elif now >= s.deadline:
                self.fault(now, "Перевищено час очікування підключення генератора")
        elif s.phase == "ramping" and now >= s.next_at:
            if s.expected >= s.target:
                self._phase(now, "running")
                s.next_at = None
                self.log(now, "Нарощування завершено; генератор працює")
            else:
                s.step_index += 1
                return self._command(now, "limit", min(s.target, s.expected + cfg.step))
        elif s.phase == "unloading":
            if s.expected > cfg.initial:
                if now >= s.next_at:
                    s.step_index += 1
                    return self._command(now, "limit", max(cfg.initial, s.expected - cfg.step))
            elif self._held(now, abs(o.watts) <= cfg.unload_power, cfg.unload_stable):
                self.log(now, "Мале навантаження підтверджено; вимикаємо Gen Force")
                self._phase(now, "disconnecting", cfg.disconnect_timeout)
                return self._command(now, "force", False)
            elif now >= s.deadline:
                self.fault(now, "Навантаження не знизилося до дозволеного порога")
        elif s.phase == "disconnecting":
            if self._held(now, not o.force.value and o.detached and abs(o.watts) < cfg.zero_power, cfg.zero_stable):
                self._phase(now, "restore_wait", cfg.disconnect_timeout)
                s.next_at = now + cfg.restore_delay
                self.log(now, f"Від’єднання підтверджено; додаткова витримка {cfg.restore_delay:g} секунд")
            elif now >= s.deadline:
                self.fault(now, "Не підтверджено від’єднання генераторних входів")
        elif s.phase == "restore_wait":
            if o.force.value or not o.detached or abs(o.watts) >= cfg.zero_power:
                self.fault(now, "Від’єднання втрачено під час витримки; високий ліміт не відновлено")
            elif now >= s.next_at:
                self._phase(now, "restoring", cfg.ack_timeout)
                return self._command(now, "limit", s.target)
        return None
