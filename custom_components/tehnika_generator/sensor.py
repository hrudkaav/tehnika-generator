"""Controller state as one sensor; the card reads its attributes."""
from homeassistant.components.sensor import SensorEntity

from .const import DOMAIN


async def async_setup_entry(hass, entry, async_add_entities):
    async_add_entities([GeneratorStatus(hass.data[DOMAIN])])


class GeneratorStatus(SensorEntity):
    _attr_should_poll = False
    _attr_has_entity_name = False
    _attr_name = "ТЕХНіКА Генератор"
    _attr_unique_id = "tehnika_generator_status"
    _attr_icon = "mdi:engine"
    _unrecorded_attributes = frozenset({"journal", "config", "server_at", "next_at", "deadline",
                                        "limit_w", "total_limit_w", "power_w", "command_w"})

    def __init__(self, controller):
        self.controller = controller
        self.entity_id = "sensor.tehnika_generator"

    async def async_added_to_hass(self):
        self.controller.listeners.add(self.async_write_ha_state)

    async def async_will_remove_from_hass(self):
        self.controller.listeners.discard(self.async_write_ha_state)

    @property
    def native_value(self):
        return self.controller.engine.s.phase

    @property
    def extra_state_attributes(self):
        return self.controller.attributes()
