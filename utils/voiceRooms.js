'use strict';

/** Alle Warteräume eines Servers. Leere Angaben eines weiteren Raums kommen vom Haupt-Warteraum. */
function roomsOf(config) {
  if (!config) return [];
  const main = {
    id: 'main', name: '', channelId: config.waitingRoomChannelId, notifyChannelId: config.notifyChannelId, categoryId: config.supportCaseCategoryId,
    notifyRoleIds: [], loop: config.sounds.loop,
  };
  const extra = config.waitingRooms.map((r) => ({
    id: r.id, name: r.name, channelId: r.channelId, notifyChannelId: r.notifyChannelId ?? main.notifyChannelId, categoryId: r.categoryId ?? main.categoryId,
    notifyRoleIds: r.notifyRoleIds, loop: r.loop ?? main.loop,
  }));
  return [main, ...extra].filter((room) => room.channelId);
}

const roomOf = (config, channelId) => roomsOf(config).find((room) => room.channelId === channelId) ?? null;

module.exports = { roomsOf, roomOf };
