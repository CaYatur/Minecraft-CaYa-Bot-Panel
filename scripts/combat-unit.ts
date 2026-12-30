/** Fighting: reach, aim, footwork, signs of the enemy (server/src/modules/combat/tactics.ts). No Minecraft server. */
import { CombatService } from "../server/src/modules/combat";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { Vec3 } from "vec3";
import { isCalm, isHostileMob } from "../server/src/modules/combat/mobs";
import { guessAttacker, offAim, ThreatBook } from "../server/src/modules/combat/threats";
import { aimBow, bestAim, GoalAway, isDrawing, isSwelling, keysFor, rayToBody, safeStep, standOff, wasTeleported, wayOut } from "../server/src/modules/combat/tactics";

const ok = (name: string, run: () => void) => {
  run();
  console.log("  ok", name);
};
const body = (x: number, y: number, z: number, more: object = {}) => ({ position: new Vec3(x, y, z), width: 0.6, height: 1.95, ...more });
const mob = (name: string, metadata: Record<number, unknown> = {}) => ({ name, metadata, width: 0.6, position: new Vec3(0, 0, 0) }) as never;
const eye = new Vec3(0, 1.62, 0);

ok("reach ends at the body, not at its middle", () => {
  const e = body(3, 0, 0);
  assert.ok(Math.abs(rayToBody(eye, bestAim(eye, e), e) - 2.7) < 1e-9);
  assert.equal(rayToBody(eye, new Vec3(3, 1.62, 2), e), Infinity);
  assert.equal(rayToBody(new Vec3(3, 1, 0), new Vec3(3, 1, 1), e) <= 0, true);
});

ok("aim stays inside low and tall bodies", () => {
  for (const [y, height] of [[0, 0.5], [0, 2.9], [3, 1.95], [-3, 1.95]] as const) {
    const e = body(2, y, 0, { height });
    const p = bestAim(eye, e);
    assert.ok(p.y >= y && p.y <= y + height, `${y} ${height} ${p.y}`);
  }
});

ok("an arrow lands on a standing and on a running enemy, near, far, above and below", () => {
  for (const [x, y] of [[4, 0], [12, 0], [30, 0], [45, 0], [15, 8], [15, -8]] as const)
    for (const speed of [0, 0.2]) {
      const e = body(x, y, 0);
      const aim = aimBow(eye, e, { x: 0, y: 0, z: speed });
      assert.ok(aim);
      const p = eye.clone();
      const v = new Vec3(-Math.sin(aim.yaw) * Math.cos(aim.pitch), Math.sin(aim.pitch), -Math.cos(aim.yaw) * Math.cos(aim.pitch)).scaled(3);
      let best = Infinity;
      for (let t = 0; t < 80; t++) {
        const centre = e.position.offset(0, 1.17, speed * t);
        for (let k = 0; k < 10; k++) best = Math.min(best, p.plus(v.scaled(k / 10)).distanceTo(centre.offset(0, 0, (speed * k) / 10)));
        p.add(v);
        v.scale(0.99);
        v.y -= 0.05;
      }
      assert.ok(best < 0.5, `${x} ${y} ${speed}: ${best}`);
    }
  assert.equal(aimBow(eye, body(400, 0, 0), { x: 0, y: 0, z: 0 }), null);
});

ok("the fuse and the drawn bow are read where each version keeps them", () => {
  for (const [version, fuse, hand] of [["1.8.8", 16, -1], ["1.9.4", 11, 5], ["1.12.2", 12, 6], ["1.13.2", 12, 6], ["1.14.4", 14, 7], ["1.16.5", 15, 7], ["1.17.1", 16, 8], ["1.21.11", 16, 8], ["26.1", 16, 8]] as const) {
    assert.equal(isSwelling(mob("creeper", { [fuse]: 1 }), version), true, version);
    assert.equal(isSwelling(mob("creeper", { [fuse]: -1, [fuse + 2]: true }), version), true, version);
    assert.equal(isSwelling(mob("creeper", { [fuse]: -1, [fuse + 2]: false }), version), false, version);
    assert.equal(isSwelling(mob("zombie", { [fuse]: 1 }), version), false, version);
    assert.equal(isDrawing(mob("skeleton", hand < 0 ? {} : { [hand]: 1 }), version), hand >= 0, version);
    assert.equal(isDrawing(mob("skeleton", hand < 0 ? {} : { [hand]: 0 }), version), false, version);
  }
});

ok("no step back into a hole, a wall or lava", () => {
  const world = (special: Record<string, { name: string; boundingBox: string }>) => (x: number, y: number, z: number) =>
    special[`${x},${y},${z}`] ?? (y < 0 ? { name: "stone", boundingBox: "block" } : { name: "air", boundingBox: "empty" });
  const air = { name: "air", boundingBox: "empty" };
  const from = new Vec3(0.5, 0, 0.5);
  assert.equal(safeStep(world({}), from, 1, 0), true);
  assert.equal(safeStep(world({ "1,-1,0": air }), from, 1, 0), true);
  assert.equal(safeStep(world({ "1,-1,0": air, "1,-2,0": air }), from, 1, 0), false);
  assert.equal(safeStep(world({ "1,0,0": { name: "stone", boundingBox: "block" } }), from, 1, 0), false);
  assert.equal(safeStep(world({ "1,-1,0": { name: "lava", boundingBox: "empty" } }), from, 1, 0), false);
  assert.equal(safeStep(() => null, from, 1, 0), false);
  // an enemy who runs for some seconds is not one who was teleported, and the other way round
  assert.equal(wasTeleported(15, 3_500), false);
  assert.equal(wasTeleported(7, 80), false);
  assert.equal(wasTeleported(10, 80), true);
  assert.equal(wasTeleported(300, 9_000), true);
});

ok("away means away from all of them", () => {
  const goal = new GoalAway([{ x: 0, z: 0 }, { x: 20, z: 0 }], 12);
  assert.equal(goal.isEnd({ x: 10, y: 0, z: 0 }), false);
  assert.equal(goal.isEnd({ x: 10, y: 0, z: 12 }), true);
  assert.ok(goal.heuristic({ x: 10, y: 0, z: 0 }) > goal.heuristic({ x: 10, y: 0, z: 6 }));
});

ok("out of the reach of a zombie, inside the reach of the sword", () => {
  assert.ok(standOff(mob("zombie")) > 2.3 && standOff(mob("zombie")) < 3.1);
  assert.ok(standOff(mob("creeper")) > 3);
});

/** a body with a look: yaw 0 faces -z, as the library counts */
const someone = (id: number, x: number, z: number, more: object = {}) => ({ id, position: new Vec3(x, 64, z), yaw: 0, pitch: 0, width: 0.6, height: 1.8, isValid: true, metadata: [], ...more }) as never;
const facing = (x: number, z: number, tx: number, tz: number) => ({ yaw: Math.atan2(-(tx - x), -(tz - z)) });

ok("only somebody who can have done it is blamed for a blow", () => {
  const victim = someone(1, 0, 0, { username: "ward" });
  const friend = someone(2, 2, 0, { username: "friend", ...facing(2, 0, 9, 0) });
  const foe = someone(3, 0, 3, { username: "foe", ...facing(0, 3, 0, 0) });
  const swung = (ids: number[]) => (e: { id: number }) => (ids.includes(e.id) ? 100 : Infinity);
  const see = () => true;
  assert.ok(offAim(foe, victim) < 0.4 && offAim(friend, victim) > 2.5);
  assert.equal(guessAttacker(victim, [friend, foe], swung([]) as never, see), null, "a fall next to two players");
  assert.equal(guessAttacker(victim, [friend, foe], swung([2]) as never, see), null, "the friend digs, looking away");
  assert.equal(guessAttacker(victim, [friend, foe], swung([2, 3]) as never, see), foe);
  assert.equal(guessAttacker(victim, [friend, foe], swung([3]) as never, () => false), null, "through a wall");
  const archer = someone(4, 0, 20, { username: "archer", heldItem: { name: "bow" }, ...facing(0, 20, 0, 0) });
  assert.equal(guessAttacker(victim, [friend, archer], swung([]) as never, see), archer);
  const zombie = someone(5, 1, 1, { name: "zombie" });
  assert.equal(guessAttacker(victim, [friend, zombie], swung([]) as never, see), zombie);
  const wolf = someone(6, 1, 1, { name: "wolf", ...facing(1, 1, 5, 5) });
  assert.equal(guessAttacker(victim, [wolf], swung([]) as never, see), null, "a wolf that only stands there");
});

ok("the game's word on who hit whom comes before any guess", () => {
  const client = new EventEmitter();
  const [me, foe] = [someone(1, 0, 0), someone(7, 1, 0, { name: "zombie" })];
  const blows: Array<{ attacker: unknown }> = [];
  const book = new ThreatBook({ _client: client, entities: { 1: me, 7: foe }, world: {} } as never, (b) => void blows.push(b));
  client.emit("damage_event", { entityId: 1, sourceCauseId: 8, sourceTypeId: 0 });
  assert.equal(blows.length, 1);
  assert.equal(blows[0]!.attacker, foe);
  assert.equal(book.has(foe), false);
  book.mark(foe);
  assert.ok(book.has(foe) && book.hitAgo(foe) < 500);
  assert.equal(book.has(someone(8, 1, 0, { name: "zombie" })), false, "another zombie is another zombie");
  book.close();
  assert.equal(client.listenerCount("damage_event"), 0);
});

ok("a guard goes to its player first, not after a zombie it would give up at once", () => {
  const zombie = someone(5, 60, 0, { name: "zombie" });
  const pick = (guardAt: number) => {
    const bot = { entity: someone(1, guardAt, 0), players: { ward: { entity: someone(2, 62, 0, { username: "ward" }) } }, entities: { 5: zombie }, registry: { entitiesByName: {} } };
    const guard = Object.assign(Object.create(CombatService.prototype), {
      bot,
      instance: { bot, config: { combat: {} } },
      companion: { protectPlayers: ["ward"], protectSettings: { protectAggro: "threats", whitelist: [], retaliateMobs: true, retaliatePlayers: true, range: 16 } },
      threats: { has: () => true, hitAgo: () => 100, drawn: () => false },
      dying: new Set(),
      unreachableTargets: new Map()
    });
    return guard.wardThreat(null)?.e ?? null;
  };
  assert.equal(pick(45), zombie);
  assert.equal(pick(20), null, "40 blocks away");
});

ok("a guard draws every attacker onto itself before it finishes one of them", () => {
  const client = new EventEmitter();
  const [near, far, creeper] = [someone(5, 3, 1, { name: "zombie" }), someone(6, 3, -2, { name: "zombie" }), someone(7, 20, 20, { name: "creeper" })];
  const bot = { _client: client, version: "1.21.11", entity: someone(1, 4, 0), players: { ward: { entity: someone(2, 2, 0, { username: "ward" }) } }, entities: { 5: near, 6: far }, registry: { entitiesByName: {} } };
  const threats = new ThreatBook(bot as never, () => undefined);
  const guard = Object.assign(Object.create(CombatService.prototype), {
    bot,
    instance: { bot, config: { combat: {} } },
    companion: { protectPlayers: ["ward"], protectSettings: { protectAggro: "threats", whitelist: [], retaliateMobs: true, retaliatePlayers: true, range: 16 } },
    threats,
    dying: new Set(),
    unreachableTargets: new Map()
  });
  threats.mark(near as never);
  threats.mark(far as never);
  assert.equal(guard.wardThreat(null)?.e, near);
  threats.draw(near as never);
  assert.equal(guard.wardThreat(near)?.e, far, "hit once, the first one comes after the bot: the other one still beats the player");
  threats.draw(far as never);
  assert.equal(guard.wardThreat(far)?.e, far, "both drawn: it finishes the one it is at");
  threats.astray(far as never);
  assert.equal(guard.wardThreat(near)?.e, far, "it went for the player again");
  threats.draw(creeper as never);
  assert.equal(threats.drawn(creeper as never), false, "a creeper stays with whom it follows");
  threats.close();
});

ok("an archer that shoots at the bot is met from further away than one that does not", () => {
  // looking along +x is a yaw of -90 degrees, so one at x = 14 has the bot in front of it at +90
  const archer = (x: number, metadata: Record<number, unknown>, yaw = Math.PI / 2) => someone(5, x, 0, { name: "skeleton", yaw, pitch: 0, metadata });
  const pick = (e: ReturnType<typeof archer>, hit = false) => {
    const bot = { version: "1.21.11", entity: someone(1, 0, 0), entities: { 5: e }, registry: { entitiesByName: {} }, blockAt: () => null, world: { raycast: () => null } };
    const one = Object.assign(Object.create(CombatService.prototype), {
      bot,
      instance: { bot, config: { combat: {} } },
      companion: { protectPlayers: [], protectSettings: {} },
      threats: { has: () => hit },
      dying: new Set(),
      unreachableTargets: new Map()
    });
    return one.pickSelfGuardTarget("mob", 12);
  };
  assert.ok(pick(archer(10, {})), "near enough anyway");
  assert.equal(pick(archer(14, {})), null, "its bow is not drawn");
  assert.ok(pick(archer(14, { 8: 1 })), "it aims at the bot");
  assert.equal(pick(archer(14, { 8: 1 }, -Math.PI / 2)), null, "it aims at somebody else");
  assert.ok(pick(archer(14, {}), true), "it has just hit the bot");
  assert.equal(pick(archer(18, { 8: 1 }), true), null, "out of its range");
});

ok("an enderman is left alone until it is provoked, old names are known", () => {
  const keys = ["a", "b", "creepy"];
  assert.equal(isCalm(mob("enderman", { 2: false }), keys), true);
  assert.equal(isCalm(mob("enderman", { 2: true }), keys), false);
  assert.equal(isCalm(mob("zombie"), keys), false);
  for (const n of ["CaveSpider", "LavaSlime", "vindication_illager", "minecraft:parched"]) assert.ok(isHostileMob(n), n);
  assert.equal(isHostileMob("wolf"), false);
});

ok("between several enemies the feet go where there is room, whichever way the eyes look", () => {
  const me = new Vec3(0, 64, 0);
  assert.equal(wayOut(me, [new Vec3(9, 64, 0)], { x: 0, z: 0 }), null);
  const way = wayOut(me, [new Vec3(1.5, 64, 0), new Vec3(1, 64, 1.2)], { x: 0, z: 0 })!;
  assert.ok(way.x < 0 && way.z < 0);
  for (const yaw of [0, 0.7, 1.6, 2.4, 3.1, -0.9, -2.2])
    for (const a of [0, 0.8, 1.7, 2.9, -1.2]) {
      const want = { x: Math.cos(a), z: Math.sin(a) };
      const k = keysFor(yaw, want);
      // the way the keys push, as the game adds them up
      const f = Number(k.forward) - Number(k.back);
      const r = Number(k.right) - Number(k.left);
      const x = -Math.sin(yaw) * f + Math.cos(yaw) * r;
      const z = -Math.cos(yaw) * f - Math.sin(yaw) * r;
      assert.ok((x * want.x + z * want.z) / Math.hypot(x, z) > 0.9, `${yaw} ${a}`);
    }
});

console.log("\ncombat passed");
