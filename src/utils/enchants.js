// From Minecraft 1.20.5 on an item's enchantments come as { enchantments: [{ id, level }] }, and prismarine-item hands
// that on as it is. Everything that asks for item.enchants expects a list of { name, lvl }: bot.digTime went over it as
// a list and threw "enchantments is not iterable", so the bot could not dig at all with an enchanted tool in its hand.

/** An item's enchantments as a list of { name, lvl }, whichever way they came. */
export function enchantList(raw, registry) {
    if (Array.isArray(raw)) return raw;
    return (raw?.enchantments ?? []).map(({ id, level }) => ({ name: registry.enchantments[id]?.name ?? `unknown_${id}`, lvl: level }));
}

/** Makes item.enchants a list on every item of this bot. The class of its items is only to be had from an item. */
export function fixEnchants(bot) {
    bot.inventory.on('updateSlot', (slot, old_item, item) => {
        const proto = item && Object.getPrototypeOf(item);
        if (!proto || proto._enchants_fixed) return;
        const own = Object.getOwnPropertyDescriptor(proto, 'enchants');
        if (!own?.get) return;
        Object.defineProperty(proto, 'enchants', { ...own, get() { return enchantList(own.get.call(this), bot.registry); } });
        Object.defineProperty(proto, '_enchants_fixed', { value: true });
    });
}
