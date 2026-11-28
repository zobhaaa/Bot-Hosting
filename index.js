const mineflayer = require('mineflayer');
const readline = require('readline');
const { Vec3 } = require('vec3');

const CONFIG = {
  host: 'play.mysticraft.xyz',
  port: 25565,
  version: '1.21.4',
  username: 'ExNu_kers01',
  loginCommand: '/login 112236',
  kitCommand: '/kit starter',
  minActionIntervalMs: 160,
  crystalCooldownMs: 220,
  anchorCooldownMs: 280,
  hitCooldownMs: 680,
  targetRange: 6.0,
  placeRange: 4.5,
  totemHealthThreshold: 14,
  gappleHealthThreshold: 11
};

let activeBot = null;
let pvpEnabled = false;
let targetPlayerName = null;

function formatKickReason(reason) {
  if (!reason) return 'Unknown reason';
  if (typeof reason === 'string') return reason;
  try {
    return JSON.stringify(reason, null, 2);
  } catch {
    return String(reason);
  }
}

function stopPvp(bot) {
  pvpEnabled = false;
  targetPlayerName = null;
  if (bot) {
    try {
      bot.clearControlStates();
    } catch {}
  }
}

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
  prompt: 'MC> '
});

rl.on('line', (line) => {
  const input = line.trim();
  if (!input) {
    rl.prompt();
    return;
  }

  if (!activeBot || !activeBot.player) {
    console.log('[LOCAL] Bot is not connected yet.');
    rl.prompt();
    return;
  }

  if (input.startsWith('.')) {
    const parts = input.slice(1).trim().split(/\s+/);
    const cmd = (parts[0] || '').toLowerCase();

    if (cmd === 'pvp') {
      const name = parts[1] || null;
      if (!name) {
        console.log('[LOCAL] Usage: .pvp <playername>');
      } else {
        targetPlayerName = name;
        pvpEnabled = true;
        console.log(`[LOCAL] PvP STARTED targeting "${targetPlayerName}"`);
      }
    } else if (cmd === 'stop') {
      stopPvp(activeBot);
      console.log('[LOCAL] PvP STOPPED and movement cleared.');
    } else if (cmd === 'help') {
      console.log('[LOCAL] Commands: .pvp <playername> | .stop | !kit | !status | Any other text/slash cmd goes to MC chat');
    } else {
      console.log('[LOCAL] Unknown dot command. Use .pvp <playername> or .stop');
    }
    rl.prompt();
    return;
  }

  if (input.startsWith('!')) {
    const [cmd] = input.slice(1).toLowerCase().split(/\s+/);
    if (cmd === 'kit') {
      activeBot.chat(CONFIG.kitCommand);
      console.log(`[LOCAL] Sent ${CONFIG.kitCommand}`);
    } else if (cmd === 'status') {
      const totems = activeBot.inventory?.items().filter((i) => i.name === 'totem_of_undying').length || 0;
      const offhandTotem = activeBot.inventory?.slots[45]?.name === 'totem_of_undying' ? 1 : 0;
      console.log(
        `[STATUS] HP: ${activeBot.health?.toFixed(1) ?? '?'} | Food: ${activeBot.food ?? '?'} | Totems: ${totems + offhandTotem} | PvP: ${pvpEnabled ? `ON (${targetPlayerName})` : 'OFF'}`
      );
    } else {
      console.log('[LOCAL] Unknown ! command.');
    }
    rl.prompt();
    return;
  }

  activeBot.chat(input);
  console.log(`[SENT] ${input}`);
  rl.prompt();
});

function createBot() {
  stopPvp(activeBot);

  const bot = mineflayer.createBot({
    host: CONFIG.host,
    port: CONFIG.port,
    version: CONFIG.version,
    username: CONFIG.username,
    auth: 'offline',
    hideErrors: false
  });

  activeBot = bot;

  let loginSent = false;
  let kitSent = false;
  let tickBusy = false;
  let lastActionTime = 0;
  let lastCrystalTime = 0;
  let lastAnchorTime = 0;
  let lastHitTime = 0;
  let lastPearlTime = 0;
  let lastEatTime = 0;
  let lastLookTime = 0;
  let isEating = false;
  let strafeDir = 1;
  let lastStrafeSwitch = 0;
  let lastHealth = 20;
  let timers = [];

  function schedule(fn, ms) {
    const id = setTimeout(fn, ms);
    timers.push(id);
    return id;
  }

  function clearAllTimers() {
    for (const id of timers) clearTimeout(id);
    timers = [];
  }

  function isValidVec3(v) {
    return (
      v &&
      Number.isFinite(v.x) &&
      Number.isFinite(v.y) &&
      Number.isFinite(v.z) &&
      Math.abs(v.x) < 3e7 &&
      Math.abs(v.y) < 3e7 &&
      Math.abs(v.z) < 3e7
    );
  }

  // Update look angles safely without spamming force-look packets every tick
  function aimAt(pos, now = Date.now(), force = false) {
    if (!bot.entity || !isValidVec3(bot.entity.position) || !isValidVec3(pos)) return;
    if (!force && now - lastLookTime < 85) return;

    const eyePos = bot.entity.position.offset(0, bot.entity.height ? bot.entity.height * 0.85 : 1.62, 0);
    const dx = pos.x - eyePos.x;
    const dy = pos.y - eyePos.y;
    const dz = pos.z - eyePos.z;
    const horizDist = Math.hypot(dx, dz);
    if (horizDist < 1e-4 && Math.abs(dy) < 1e-4) return;

    const yaw = Math.atan2(-dx, -dz);
    const rawPitch = Math.atan2(dy, Math.max(horizDist, 1e-4));
    const pitch = Math.max(-1.5, Math.min(1.5, rawPitch));

    if (!Number.isFinite(yaw) || !Number.isFinite(pitch)) return;
    lastLookTime = now;
    bot.entity.yaw = yaw;
    bot.entity.pitch = pitch;
  }

  function canAct(now) {
    return !isEating && now - lastActionTime >= CONFIG.minActionIntervalMs;
  }

  function markActed(now) {
    lastActionTime = now;
  }

  function findItem(name) {
    if (!bot.inventory) return null;
    return bot.inventory.items().find((item) => item.name === name) || null;
  }

  function findSword() {
    if (!bot.inventory) return null;
    const priority = ['netherite_sword', 'diamond_sword', 'iron_sword', 'stone_sword', 'wooden_sword'];
    for (const name of priority) {
      const found = findItem(name);
      if (found) return found;
    }
    return bot.inventory.items().find((item) => item.name.endsWith('_sword')) || null;
  }

  async function equipItem(item, dest = 'hand') {
    if (!item || !bot.inventory) return false;
    try {
      if (dest === 'off-hand') {
        if (bot.inventory.slots[45]?.name === item.name) return true;
        await bot.equip(item, 'off-hand');
        return true;
      }
      if (bot.heldItem && bot.heldItem.slot === item.slot && dest === 'hand') return true;
      await bot.equip(item, dest);
      return true;
    } catch {
      return false;
    }
  }

  async function equipStarterArmor() {
    const armorMap = [
      { item: findItem('diamond_helmet') || findItem('netherite_helmet'), slot: 'head' },
      { item: findItem('diamond_chestplate') || findItem('netherite_chestplate'), slot: 'torso' },
      { item: findItem('diamond_leggings') || findItem('netherite_leggings'), slot: 'legs' },
      { item: findItem('diamond_boots') || findItem('netherite_boots'), slot: 'feet' }
    ];

    for (const entry of armorMap) {
      if (entry.item) {
        await equipItem(entry.item, entry.slot);
      }
    }
  }

  async function handleAutoTotem() {
    if (!bot.inventory || !bot.inventory.slots) return;
    const offhand = bot.inventory.slots[45];
    const totem = findItem('totem_of_undying');
    if (!totem) return;

    if (!offhand || offhand.name !== 'totem_of_undying') {
      await equipItem(totem, 'off-hand');
      return;
    }

    const slot9 = bot.inventory.slots[44];
    if (!slot9 || slot9.name !== 'totem_of_undying') {
      const spareTotem = bot.inventory.items().find((i) => i.name === 'totem_of_undying' && i.slot !== 45);
      if (spareTotem) {
        try {
          await bot.moveSlotItem(spareTotem.slot, 44);
        } catch {}
      }
    }
  }

  async function handleAutoHeal(now) {
    if (isEating || now - lastEatTime < 1900) return false;
    if (typeof bot.health === 'number' && bot.health > CONFIG.gappleHealthThreshold) return false;

    const gapple = findItem('golden_apple') || findItem('enchanted_golden_apple');
    if (!gapple) return false;

    isEating = true;
    lastEatTime = now;
    try {
      await equipItem(gapple, 'hand');
      await bot.consume();
    } catch {} finally {
      isEating = false;
    }
    return true;
  }

  function getSelectedTarget() {
    if (!targetPlayerName || !bot.entity || !isValidVec3(bot.entity.position)) return null;
    const lowerWanted = targetPlayerName.toLowerCase();

    for (const entity of Object.values(bot.entities)) {
      if (!entity || entity === bot.entity) continue;
      if (entity.type !== 'player' || !entity.username) continue;
      if (!isValidVec3(entity.position)) continue;
      if (entity.username.toLowerCase() === lowerWanted) {
        return entity;
      }
    }
    return null;
  }

  function getNearestCrystal(maxDist = 5.2) {
    if (!bot.entity || !isValidVec3(bot.entity.position)) return null;
    let best = null;
    let bestDist = Infinity;

    for (const entity of Object.values(bot.entities)) {
      if (!entity || entity.name !== 'end_crystal' || !isValidVec3(entity.position)) continue;
      const dist = bot.entity.position.distanceTo(entity.position);
      if (dist <= maxDist && dist < bestDist) {
        best = entity;
        bestDist = dist;
      }
    }
    return best;
  }

  function findNearbyAnchor(target) {
    if (!target || !isValidVec3(target.position)) return null;
    const center = target.position.floored();
    for (let dx = -2; dx <= 2; dx++) {
      for (let dy = -1; dy <= 2; dy++) {
        for (let dz = -2; dz <= 2; dz++) {
          const pos = center.offset(dx, dy, dz);
          const block = bot.blockAt(pos);
          if (block && block.name === 'respawn_anchor') {
            if (bot.entity.position.distanceTo(pos.offset(0.5, 0.5, 0.5)) <= CONFIG.placeRange) {
              return block;
            }
          }
        }
      }
    }
    return null;
  }

  function findBlastSpot(target) {
    if (!target || !isValidVec3(target.position)) return null;
    const base = target.position.floored();
    const offsets = [
      new Vec3(1, -1, 0), new Vec3(-1, -1, 0),
      new Vec3(0, -1, 1), new Vec3(0, -1, -1),
      new Vec3(1, -1, 1), new Vec3(-1, -1, -1),
      new Vec3(1, -1, -1), new Vec3(-1, -1, 1)
    ];

    for (const off of offsets) {
      const supportPos = base.plus(off);
      const abovePos = supportPos.offset(0, 1, 0);
      const abovePos2 = supportPos.offset(0, 2, 0);

      const supportBlock = bot.blockAt(supportPos);
      const aboveBlock = bot.blockAt(abovePos);
      const aboveBlock2 = bot.blockAt(abovePos2);

      if (!supportBlock || !aboveBlock || !aboveBlock2) continue;

      const dist = bot.entity.position.distanceTo(abovePos.offset(0.5, 0, 0.5));
      if (dist > CONFIG.placeRange) continue;

      if (aboveBlock.name === 'air' && aboveBlock2.name === 'air') {
        const isObsidian = supportBlock.name === 'obsidian' || supportBlock.name === 'bedrock';
        if (isObsidian || (supportBlock.boundingBox === 'block' && supportBlock.name !== 'air')) {
          return { supportBlock, abovePos, isObsidian };
        }
      }
    }
    return null;
  }

  function updateMovement(target, now) {
    if (!pvpEnabled || !target || !bot.entity || !isValidVec3(bot.entity.position) || !isValidVec3(target.position)) {
      bot.clearControlStates();
      return;
    }

    const aimPos = target.position.offset(0, target.height ? target.height * 0.8 : 1.5, 0);
    aimAt(aimPos, now);

    const dist = bot.entity.position.distanceTo(target.position);

    if (now - lastStrafeSwitch > 450 + Math.random() * 350) {
      strafeDir *= -1;
      lastStrafeSwitch = now;
    }

    if (bot.health < lastHealth && bot.entity.onGround) {
      bot.setControlState('jump', true);
      schedule(() => {
        try { bot.setControlState('jump', false); } catch {}
      }, 90);
    }
    lastHealth = bot.health;

    bot.setControlState('forward', dist > 1.9);
    bot.setControlState('back', false);
    bot.setControlState('left', strafeDir < 0 && dist < 4.5);
    bot.setControlState('right', strafeDir > 0 && dist < 4.5);
    bot.setControlState('sprint', dist > 2.6);

    if (dist <= 3.8 && dist > 1.6 && bot.entity.onGround && Math.random() < 0.12) {
      bot.setControlState('jump', true);
      schedule(() => {
        try { bot.setControlState('jump', false); } catch {}
      }, 85);
    }
  }

  bot.on('physicsTick', async () => {
    if (tickBusy || !bot.entity || !isValidVec3(bot.entity.position)) return;
    tickBusy = true;

    try {
      const now = Date.now();
      await handleAutoTotem();

      if (!pvpEnabled) {
        bot.clearControlStates();
        return;
      }

      const target = getSelectedTarget();
      if (!target) {
        bot.clearControlStates();
        return;
      }

      updateMovement(target, now);

      const dist = bot.entity.position.distanceTo(target.position);
      if (dist > CONFIG.targetRange || !canAct(now)) return;

      if (await handleAutoHeal(now)) return;

      const crystalEntity = getNearestCrystal(5.0);
      if (crystalEntity && now - lastCrystalTime >= CONFIG.crystalCooldownMs) {
        if (crystalEntity.position.distanceTo(target.position) <= 4.2) {
          markActed(now);
          lastCrystalTime = now;
          aimAt(crystalEntity.position, now, true);
          try {
            bot.attack(crystalEntity);
          } catch {}
          return;
        }
      }

      const existingAnchor = findNearbyAnchor(target);
      const glowstone = findItem('glowstone');
      if (existingAnchor && glowstone && now - lastAnchorTime >= CONFIG.anchorCooldownMs) {
        markActed(now);
        lastAnchorTime = now;
        try {
          const charges = existingAnchor.getProperties()?.charges ?? 0;
          aimAt(existingAnchor.position.offset(0.5, 0.5, 0.5), now, true);
          if (charges === 0) {
            await equipItem(glowstone, 'hand');
            await bot.activateBlock(existingAnchor);
          } else {
            const detonateItem = findItem('totem_of_undying') || findSword();
            if (detonateItem) await equipItem(detonateItem, 'hand');
            await bot.activateBlock(existingAnchor);
          }
        } catch {}
        return;
      }

      const crystalItem = findItem('end_crystal');
      const obsidianItem = findItem('obsidian');
      const anchorItem = findItem('respawn_anchor');
      const spot = findBlastSpot(target);

      if (spot && crystalItem && now - lastCrystalTime >= CONFIG.crystalCooldownMs) {
        markActed(now);
        lastCrystalTime = now;
        try {
          let baseBlock = spot.supportBlock;
          if (!spot.isObsidian && obsidianItem) {
            await equipItem(obsidianItem, 'hand');
            aimAt(baseBlock.position.offset(0.5, 0.5, 0.5), now, true);
            await bot.placeBlock(baseBlock, new Vec3(0, 1, 0));
            baseBlock = bot.blockAt(baseBlock.position);
          }
          if (baseBlock && (baseBlock.name === 'obsidian' || baseBlock.name === 'bedrock')) {
            await equipItem(crystalItem, 'hand');
            aimAt(baseBlock.position.offset(0.5, 1.0, 0.5), now, true);
            await bot.placeBlock(baseBlock, new Vec3(0, 1, 0));
          }
        } catch {}
        return;
      }

      if (spot && anchorItem && glowstone && now - lastAnchorTime >= CONFIG.anchorCooldownMs) {
        markActed(now);
        lastAnchorTime = now;
        try {
          await equipItem(anchorItem, 'hand');
          aimAt(spot.supportBlock.position.offset(0.5, 1.0, 0.5), now, true);
          await bot.placeBlock(spot.supportBlock, new Vec3(0, 1, 0));
        } catch {}
        return;
      }

      const pearl = findItem('ender_pearl');
      if (pearl && dist > 4.5 && now - lastPearlTime > 3200) {
        markActed(now);
        lastPearlTime = now;
        try {
          await equipItem(pearl, 'hand');
          aimAt(target.position.offset(0, 1.2, 0), now, true);
          bot.activateItem();
        } catch {}
        return;
      }

      const sword = findSword();
      if (sword && dist <= 3.6 && now - lastHitTime >= CONFIG.hitCooldownMs) {
        markActed(now);
        lastHitTime = now;
        try {
          await equipItem(sword, 'hand');
          aimAt(target.position.offset(0, target.height ? target.height * 0.8 : 1.5, 0), now, true);
          bot.attack(target);
        } catch {}
      }
    } finally {
      tickBusy = false;
    }
  });

  bot.once('spawn', () => {
    schedule(() => {
      if (!loginSent && bot.player) {
        bot.chat(CONFIG.loginCommand);
        loginSent = true;
      }
      schedule(() => {
        if (!kitSent && bot.player) {
          bot.chat(CONFIG.kitCommand);
          kitSent = true;
          schedule(async () => {
            await equipStarterArmor();
            await handleAutoTotem();
          }, 1200);
        }
      }, 2200);
    }, 1500);
  });

  bot.on('message', (jsonMsg) => {
    const text = jsonMsg.toString().trim();
    if (!text) return;
    try {
      readline.clearLine(process.stdout, 0);
      readline.cursorTo(process.stdout, 0);
    } catch {}
    console.log('[CHAT]', text);
    rl.prompt(true);

    if (/\/login\b/i.test(text) && !/successfully|logged in|already/i.test(text)) {
      schedule(() => {
        if (bot.player) bot.chat(CONFIG.loginCommand);
      }, 1000);
    }
  });

  bot.on('death', () => {
    kitSent = false;
    isEating = false;
    try {
      bot.clearControlStates();
    } catch {}
    schedule(() => {
      try { bot.respawn(); } catch {}
      schedule(() => {
        if (!kitSent && bot.player) {
          bot.chat(CONFIG.kitCommand);
          kitSent = true;
          schedule(async () => {
            await equipStarterArmor();
            await handleAutoTotem();
          }, 1200);
        }
      }, 1800);
    }, 1000);
  });

  bot.on('kicked', (reason) => {
    console.log('\n[KICKED]', formatKickReason(reason));
  });

  bot.on('error', (err) => {
    console.log('\n[ERROR]', err.message);
  });

  bot.on('end', (reason) => {
    clearAllTimers();
    stopPvp(bot);
    tickBusy = false;
    console.log('\n[DISCONNECTED]', reason);
    setTimeout(createBot, 6000);
  });

  return bot;
}

createBot();
rl.prompt();
