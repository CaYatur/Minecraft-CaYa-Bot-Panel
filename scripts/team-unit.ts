/** Several bots on one build: how the work is cut, handed out and taken back. No Minecraft server needed. */
import { BuildTeam, bandsOf, cutShares, type TeamCell } from "../server/src/modules/build/team";
import { guardStructure, partOfBuild } from "../server/src/modules/build/place";

let failed = 0;
const assert = (name: string, ok: boolean, detail = "") => {
  console.log(`  ${ok ? "ok" : "FAIL"} ${name}${ok ? "" : ` ${detail}`}`);
  if (!ok) failed++;
};
type Plan = Array<Omit<TeamCell, "state" | "fails">>;
/** floor, walls and a flat roof */
function house(w: number, l: number, h = 4): Plan {
  const out: Plan = [];
  for (let y = 0; y <= h; y++)
    for (let z = 0; z < l; z++)
      for (let x = 0; x < w; x++) if (y === 0 || y === h || x === 0 || z === 0 || x === w - 1 || z === l - 1) out.push({ x, y, z, name: y === h ? "oak_planks" : "stone" });
  return out;
}
const full = (p: Plan): TeamCell[] => p.map((c) => ({ ...c, state: "open", fails: 0 }));

{
  const cells = full(house(20, 9));
  const { axis, shares } = cutShares(cells, 3);
  const seen = shares.flatMap((s) => s.cells);
  assert("every block in exactly one strip", seen.length === cells.length && new Set(seen).size === cells.length);
  assert("cut along the longer side, more strips than bots", axis === "x" && shares.length > 3, `${axis} ${shares.length}`);
  {
    const lamp = full([...house(12, 6), { x: 5, y: 3, z: 3, name: "lantern", props: { hanging: "true" } }]);
    const at = lamp.findIndex((c) => c.name === "lantern");
    const roof = lamp.findIndex((c) => c.x === 5 && c.y === 4 && c.z === 3);
    assert("a lantern goes with the roof it hangs from", roof >= 0 && cutShares(lamp, 3).shares.some((s) => s.cells.includes(at) && s.cells.includes(roof)));
  }
  assert("floor, walls and roof are bands", bandsOf(cells).get(0) === 0 && bandsOf(cells).get(1) === 1 && bandsOf(cells).get(3) === 1 && bandsOf(cells).get(4) === 2);
  const strips = shares.filter((s) => s.band === 0);
  assert("strips are at least 3 wide and do not overlap", strips.every((s, i) => s.hi - s.lo >= 2 && (i === 0 || s.lo > strips[i - 1]!.hi)));
  const sizes = strips.map((s) => s.cells.length);
  assert("about the same size", Math.max(...sizes) < 3 * Math.min(...sizes), sizes.join());
  assert("a small build stays whole", new Set(cutShares(full(house(3, 3, 1)), 3).shares.map((s) => s.lo)).size === 1);
  assert("one block", cutShares(full([{ x: 5, y: 5, z: 5, name: "stone" }]), 4).shares.length === 1);
}
{
  // things that hang together, moved over every possible cut
  let ok = true;
  for (let x = 1; x < 19; x++) {
    const cells = full([
      ...house(20, 9),
      { x, y: 2, z: 9, name: "wall_torch", props: { facing: "east" } },
      { x: x - 1, y: 2, z: 9, name: "stone" },
      { x, y: 1, z: 10, name: "red_bed", props: { facing: "east", part: "head" } },
      { x: x - 1, y: 1, z: 10, name: "red_bed", props: { facing: "east", part: "foot" } },
      { x, y: 1, z: 11, name: "chest", props: { facing: "south", type: "left" } },
      { x: x - 1, y: 1, z: 11, name: "chest", props: { facing: "south", type: "right" } }
    ]);
    const { axis, shares } = cutShares(cells, 4);
    const n = cells.length - 6;
    if (axis !== "x" && x === 1) assert("test plan is cut along x", false);
    for (const i of [0, 2, 4]) if (!shares.some((s) => s.cells.includes(n + i) && s.cells.includes(n + i + 1))) ok = false;
  }
  assert("torch and wall, bed halves, double chest stay together", ok);
}

/** Plays a build. A cell can be placed when it lies on the ground or touches a finished one. */
function play(plan: Plan, bots: string[], hook?: (t: BuildTeam, turn: number) => void, impossible: (c: TeamCell, bot: string) => boolean = () => false, away: (bot: string, turn: number) => boolean = () => false) {
  let time = 0;
  const team = new BuildTeam("t", bots.length, () => time);
  const alive = new Set(bots);
  for (const b of bots) team.join(b, b);
  team.setPlan(plan);
  const work = new Map<string, { cells: number[]; forced: boolean; progress: boolean; failed: number[] }>();
  const doubles: string[] = [];
  let closedIn = 0;
  let turn = 0;
  for (; turn < 20_000 && !team.finished; turn++) {
    time += 100;
    hook?.(team, turn);
    for (const b of [...alive]) {
      if (!team.has(b)) {
        alive.delete(b);
        work.delete(b);
        continue;
      }
      if (away(b, turn)) {
        if (!away(b, turn - 1)) team.setActive(b, false);
        work.delete(b); // its task was taken off the bot
        continue;
      }
      team.setActive(b, true);
      const w = work.get(b);
      if (!w) {
        const s = team.next(b, { x: 0, z: 0 });
        if (s.kind === "share") work.set(b, { cells: s.cells, forced: s.forced, progress: false, failed: [] });
        if (s.kind === "verify") team.verified(b, []);
        continue;
      }
      const solid = (c: TeamCell) => c.y === 0 || [[0, -1, 0], [0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]].some(([x, y, z]) => team.cells.some((o) => o.state === "done" && o.x === c.x + x! && o.y === c.y + y! && o.z === c.z + z!));
      const open = w.cells.filter((i) => team.cells[i]!.state === "open" && !w.failed.includes(i));
      const next = open.find((i) => solid(team.cells[i]!) && !impossible(team.cells[i]!, b));
      if (next !== undefined) {
        for (const [o, ow] of work) if (o !== b && ow.cells.includes(next)) doubles.push(`${b}/${o}`);
        const c = team.cells[next]!;
        if (c.y > 0 && team.cells.some((o) => o.state === "open" && o.y === 0 && Math.abs(o.x - c.x) <= 2)) closedIn++;
        team.mark(b, next, true, true);
        w.progress = true;
      } else {
        if (w.forced) w.failed.push(...open);
        team.handBack(b, { failed: w.failed, progress: w.progress });
        work.delete(b);
      }
    }
  }
  return { team, turn, doubles, closedIn };
}
{
  const plan = house(24, 9);
  const one = play(plan, ["a"]);
  const three = play(plan, ["a", "b", "c"]);
  assert("one bot finishes it", one.team.finished && one.team.done === plan.length && one.team.failed === 0);
  assert("three bots finish it, no block twice", three.team.finished && three.team.done === plan.length && !three.doubles.length, JSON.stringify(three.team.info()));
  assert("nothing is built over an open floor next to it", three.closedIn === 0, String(three.closedIn));
  assert("three are clearly faster", three.turn * 2 < one.turn, `${three.turn} / ${one.turn}`);
  assert("everyone did a part", three.team.info().members.every((m) => m.placed > plan.length / 8), JSON.stringify(three.team.info().members));
}
{
  // a bridge: only the ends stand on the ground
  const plan: Plan = [];
  for (let x = 0; x < 30; x++) for (let z = 0; z < 4; z++) for (let y = 0; y < 6; y++) if (y === 5 || x < 2 || x > 27) plan.push({ x, y, z, name: "stone" });
  const r = play(plan, ["a", "b", "c"]);
  assert("a bridge grows from its ends", r.team.finished && r.team.failed === 0 && r.team.done === plan.length, JSON.stringify(r.team.info()));
  const air = play([...plan, { x: 15, y: 20, z: 0, name: "stone" }], ["a", "b"]);
  assert("a block in mid-air fails alone, the rest is built", air.team.finished && air.team.failed === 1 && air.team.done === plan.length);
}
{
  const plan = house(24, 9);
  const left = play(plan, ["a", "b", "c"], (t, turn) => {
    if (turn === 40) t.leave("b", [{ x: 1, y: 1, z: 1, name: "dirt" }]);
  });
  assert("a bot that leaves: the others do its part", left.team.finished && left.team.done === plan.length && left.team.failed === 0);
  assert("its temporary blocks are passed on once", left.team.takeOrphans().length === 1 && left.team.takeOrphans().length === 0);
  const none = play(plan, ["a", "b"], (t, turn) => {
    if (turn === 30) {
      t.leave("a");
      t.leave("b");
      t.join("a", "a");
    }
  });
  assert("all gone and one back: goes on where it was", none.team.finished && none.team.done === plan.length);
}
{
  let time = 0;
  const team = new BuildTeam("t", 2, () => time);
  team.join("a", "a");
  team.join("b", "b");
  team.setPlan(house(20, 9));
  team.setActive("a", true);
  team.setActive("b", true);
  const a = team.next("a", { x: 0, z: 0 });
  team.setActive("a", false); // eats something
  time = 10_000;
  const again = team.next("a", { x: 0, z: 0 });
  assert("a short break keeps the strip", a.kind === "share" && again.kind === "share" && a.cells.join() === again.cells.join());
  team.setActive("a", false);
  time += 40_000;
  const taken = new Set<number>();
  for (;;) {
    const s = team.next("b", { x: 0, z: 0 });
    if (s.kind !== "share") break;
    for (const c of s.cells) {
      taken.add(c);
      team.mark("b", c, true, true);
    }
    team.handBack("b", { failed: [], progress: true });
  }
  assert("a long break gives it to the others", a.kind === "share" && a.cells.every((c) => taken.has(c)));
}
{
  const plan = house(20, 9);
  const some = play(plan, ["a", "b"], undefined, (c, b) => b === "a" && c.name === "oak_planks");
  assert("what one cannot place, the other does", some.team.finished && some.team.failed === 0, JSON.stringify(some.team.info()));
  const team = new BuildTeam("t", 2);
  team.join("a", "a");
  team.join("b", "b");
  team.setPlan(plan);
  const names = new Set(plan.map((c) => c.name));
  for (const b of ["a", "b"]) {
    team.next(b, { x: 0, z: 0 });
    team.handBack(b, { failed: [], progress: false, noMaterial: names });
  }
  assert("nobody has material: it ends and says so", team.next("a", { x: 0, z: 0 }).kind === "verify" && team.failed === plan.length);
}
{
  // a has everything but the roof, b has it and is busy with something else
  const plan = house(20, 9);
  const roof = plan.filter((c) => c.name === "oak_planks").length;
  const start = (b: "never" | "fight") => {
    let time = 0;
    const team = new BuildTeam("t", 2, () => time);
    team.join("a", "Anna");
    team.join("b", "Ben");
    team.setPlan(plan);
    team.setActive("a", true);
    if (b === "fight") {
      team.setActive("b", true);
      team.setActive("b", false, true);
    }
    const work = (id: string, cannot: string[]) => {
      for (;;) {
        const s = team.next(id, { x: 0, z: 0 });
        if (s.kind === "verify") {
          team.verified(id, []);
          continue;
        }
        if (s.kind !== "share") return s;
        const can = s.cells.filter((c) => !cannot.includes(team.cells[c]!.name));
        for (const c of can) team.mark(id, c, true, true);
        team.handBack(id, { failed: [], progress: can.length > 0, noMaterial: cannot });
      }
    };
    return { team, work, at: (t: number) => (time = t) };
  };
  {
    const { team, work, at } = start("never");
    const soon = work("a", ["oak_planks"]);
    assert("a team waits a while for the bot with the material, and knows which one", soon.kind === "wait" && soon.for.join() === "b", JSON.stringify(soon));
    at(31_000);
    const end = work("a", ["oak_planks"]);
    assert("but not for ever: what is left is reported", end.kind === "finished" && team.failed === roof && team.left?.cells.length === roof && team.left.bots.join() === "Ben", JSON.stringify([end, team.failed, team.left?.bots]));
    assert("the bot that is there cleans up as the last one", team.isAway("b") && team.cleaned("a"));
    team.leave("a");
    assert("the one that comes back later has work", !team.over);
    team.setActive("b", true);
    assert("and does the rest", work("b", []).kind === "finished" && team.failed === 0 && team.over && team.done === plan.length, `${team.failed} ${team.done}`);
  }
  {
    const { team, work, at } = start("never");
    at(31_000);
    work("a", ["oak_planks"]);
    team.setActive("b", true);
    assert("without the material it is over then", work("b", ["oak_planks"]).kind === "finished" && work("b", ["oak_planks"]).kind === "finished" && team.failed === roof && work("a", ["oak_planks"]).kind === "finished");
  }
  {
    const { team, work, at } = start("fight");
    work("a", ["oak_planks"]);
    at(90_000);
    assert("a bot in a fight is waited for longer", work("a", ["oak_planks"]).kind === "wait");
    team.setActive("b", true);
    work("b", []);
    const end = work("a", ["oak_planks"]).kind;
    assert("it comes back and all is built", end === "finished" && team.failed === 0 && team.left === null);
  }
}
{
  // b goes away for a minute in the middle of it, the others take its strip, then it is back
  const plan = house(24, 9);
  let before = "";
  const r = play(plan, ["a", "b", "c"], (t, turn) => {
    if (turn === 39) before = JSON.stringify(t.info().members);
  }, undefined, (b, turn) => b === "b" && turn >= 40 && turn < 440);
  assert("a bot that is back after a minute takes nothing the others have", r.team.finished && r.team.failed === 0 && r.team.done === plan.length && !r.doubles.length, before + r.doubles.join());
}
{
  const team = new BuildTeam("t", 1);
  team.join("a", "a");
  team.setPlan(house(9, 5));
  for (let round = 0; round < 6 && !team.finished; round++) {
    team.cells.forEach((_, i) => team.mark("a", i, true, true));
    team.handBack("a", { failed: [], progress: true });
    if (team.next("a", { x: 0, z: 0 }).kind === "verify") team.verified("a", [7]);
  }
  assert("a block that stays broken is reported, not counted as done", team.finished && team.failed === 1 && team.done === team.cells.length - 1, `${team.failed} ${team.done}`);
}
{
  const bot = {} as Parameters<typeof partOfBuild>[0];
  const log = { name: "oak_log", position: { x: 1, y: 2, z: 3 } };
  assert("without a build every block may be gathered", !partOfBuild(bot, log));
  guardStructure(bot, { plannedName: (x: number, y: number, z: number) => (x === 1 && y === 2 && z === 3 ? "oak_log" : undefined) } as unknown as Parameters<typeof guardStructure>[1]);
  assert("the posts of its own house are no trees", partOfBuild(bot, log) && !partOfBuild(bot, { ...log, position: { x: 1, y: 2, z: 4 } }) && !partOfBuild(bot, { name: "dirt", position: log.position }) && !partOfBuild(bot, { name: "oak_log", position: null }));
}
{
  const team = new BuildTeam("t", 2);
  team.join("a", "a");
  team.join("b", "b");
  team.setPlan(house(20, 9));
  for (let i = 0; i < team.cells.length; i++) team.mark("a", i, true, true);
  const v = team.next("a", { x: 0, z: 0 });
  assert("one checks, the other waits", v.kind === "verify" && team.next("b", { x: 0, z: 0 }).kind === "wait");
  team.verified("a", [3, 4]);
  const s = team.next("b", { x: 0, z: 0 });
  assert("damage is handed out again", s.kind === "share" && s.cells.join() === "3,4" && !team.finished);
  team.mark("b", 3, true, true);
  team.mark("b", 4, true, true);
  team.handBack("b", { failed: [], progress: true });
  const w = team.next("b", { x: 0, z: 0 });
  team.setActive("b", false); // called away while checking
  assert("another one takes over the check", w.kind === "verify" && team.next("a", { x: 0, z: 0 }).kind === "verify");
  team.verified("a", []);
  team.setActive("b", true);
  assert("then it is finished", team.finished && !team.cleaned("a") && team.cleaned("b"));
  assert("a temporary block is written down once", team.claimTemp("a", 1, 2, 3) && !team.claimTemp("b", 1, 2, 3) && team.claimTemp("a", 1, 2, 3));
}
console.log(failed ? `${failed} FAILED` : "team unit passed");
process.exit(failed ? 1 : 0);
