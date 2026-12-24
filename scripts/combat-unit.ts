/** Fighting: reach, aim, footwork, signs of the enemy (server/src/modules/combat/tactics.ts). No Minecraft server. */
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import { aimBow, bestAim, GoalAway, isDrawing, isSwelling, rayToBody, safeStep, standOff } from "../server/src/modules/combat/tactics";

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

console.log("\ncombat passed");
