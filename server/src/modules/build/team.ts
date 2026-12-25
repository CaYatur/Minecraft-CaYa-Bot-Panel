import { attachOffset, type BlockProps } from "./attach";

/**
 * Several bots on one build. The structure is cut into strips and those into bands of layers; each bot takes a part,
 * builds it with the same loop as a bot on its own, and comes back for the next. A part waits until everything below it
 * and beside that is done, so no floor is left open behind finished walls. Nothing here talks to Minecraft.
 */
export interface TeamCell {
  x: number;
  y: number;
  z: number;
  name: string;
  props?: BlockProps;
  state: "open" | "done" | "failed";
  /** rounds in which it could not be placed, by whichever bot */
  fails: number;
}
export interface Share {
  cells: number[];
  /** extent along the axis the structure is cut on */
  lo: number;
  hi: number;
  /** 0 = the lowest layers */
  band: number;
  /** can be started on its own: it reaches the lowest layer */
  grounded: boolean;
  /** blocks done in the whole team when it came back without progress: no use before that number moves */
  stuckAt: number | null;
}
interface Member {
  id: string;
  name: string;
  share: Share | null;
  active: boolean;
  /** it only eats or fights: its build goes on right after */
  backSoon: boolean;
  idleSince: number;
  /** blocks this bot has no material for */
  cannot: Set<string>;
  placed: number;
  cleaned: boolean;
}
export type TeamStep =
  | { kind: "share"; cells: number[]; /** last resort: try even what hangs in the air */ forced: boolean }
  | { kind: "wait"; /** bots that are busy with something else and hold it up */ for: string[] }
  | { kind: "verify" }
  | { kind: "finished" };
export interface TeamInfo {
  id: string;
  done: number;
  total: number;
  members: Array<{ id: string; name: string; placed: number; working: boolean }>;
}
export interface TempBlock {
  x: number;
  y: number;
  z: number;
  name: string;
}

const MAX_ROUNDS = 2;
const VERIFY_ROUNDS = 2;
const IDLE_MS = 30_000;
const SOON_MS = 180_000;
const MIN_WIDTH = 3;
const MIN_CELLS = 24;
const MAX_LAYERS = 4;
const SIDES = [[0, -1, 0], [0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]] as const;
const DIRS: Record<string, [number, number]> = { north: [0, -1], east: [1, 0], south: [0, 1], west: [-1, 0] };
const key = (x: number, y: number, z: number) => `${x},${y},${z}`;

/** The column a block belongs to: what hangs on a wall goes with the wall, both halves of a bed or chest together. */
function homeColumn(c: Pick<TeamCell, "x" | "z" | "name" | "props">): [number, number] {
  const at = attachOffset(c.name, c.props);
  if (at) return [c.x + at[0], c.z + at[2]];
  const dir = DIRS[String(c.props?.facing ?? "")];
  if (dir && c.name.endsWith("_bed") && c.props?.part === "head") return [c.x - dir[0], c.z - dir[1]];
  // the left half of a double chest has the other one clockwise of its front
  if (dir && /chest$/.test(c.name) && c.props?.type === "left") return [c.x - dir[1], c.z + dir[0]];
  return [c.x, c.z];
}

/** Which band each layer is in: floors and roofs (many blocks) apart from walls, and never more than a few layers. */
export function bandsOf(cells: ReadonlyArray<Pick<TeamCell, "y">>): Map<number, number> {
  const count = new Map<number, number>();
  for (const c of cells) count.set(c.y, (count.get(c.y) ?? 0) + 1);
  const out = new Map<number, number>();
  let band = -1;
  let first = 0;
  let before = 0;
  for (const y of [...count.keys()].sort((a, b) => a - b)) {
    const n = count.get(y)!;
    if (band < 0 || y - first >= MAX_LAYERS || n > before * 1.4 || before > n * 1.4) {
      band++;
      first = y;
    }
    out.set(y, band);
    before = n;
  }
  return out;
}

/** Cuts the structure into strips of about the same number of blocks, and each strip into bands; every cell lands in exactly one part. */
export function cutShares(cells: ReadonlyArray<TeamCell>, bots: number, only?: ReadonlySet<number>): { axis: "x" | "z"; shares: Share[] } {
  let [x0, x1, z0, z1, y0] = [Infinity, -Infinity, Infinity, -Infinity, Infinity];
  for (const c of cells) {
    x0 = Math.min(x0, c.x);
    x1 = Math.max(x1, c.x);
    z0 = Math.min(z0, c.z);
    z1 = Math.max(z1, c.z);
    y0 = Math.min(y0, c.y);
  }
  const axis = x1 - x0 >= z1 - z0 ? "x" : "z";
  const rows = new Map<number, number[]>();
  let total = 0;
  cells.forEach((c, i) => {
    if (only && !only.has(i)) return;
    const at = homeColumn(c)[axis === "x" ? 0 : 1];
    const row = rows.get(at);
    if (row) row.push(i);
    else rows.set(at, [i]);
    total++;
  });
  const order = [...rows.keys()].sort((a, b) => a - b);
  const want = Math.max(1, Math.min(bots * 3, Math.floor(order.length / MIN_WIDTH), Math.ceil(total / MIN_CELLS)));
  const strips: Array<Pick<Share, "cells" | "lo" | "hi">> = [];
  let cur: Pick<Share, "cells" | "lo" | "hi"> | null = null;
  let given = 0;
  order.forEach((at, i) => {
    const row = rows.get(at)!;
    cur ??= { cells: [], lo: at, hi: at };
    cur.cells.push(...row);
    cur.hi = at;
    given += row.length;
    const left = order.length - i - 1;
    const full = given >= (total * (strips.length + 1)) / want && at - cur.lo + 1 >= MIN_WIDTH && left >= MIN_WIDTH;
    if (left === 0 || (full && strips.length < want - 1)) {
      strips.push(cur);
      cur = null;
    }
  });
  const bands = bandsOf(cells);
  const names = new Set(cells.map((c) => key(c.x, c.y, c.z)));
  // what hangs from a block above (lantern under a roof) waits for it, else it hangs on a temporary block and falls
  const bandOf = (c: TeamCell) => {
    const up = attachOffset(c.name, c.props)?.[1] ?? 0;
    return bands.get(up > 0 && names.has(key(c.x, c.y + up, c.z)) ? c.y + up : c.y)!;
  };
  const shares: Share[] = [];
  for (const s of strips) {
    const parts = new Map<number, number[]>();
    for (const c of s.cells.sort((a, b) => a - b)) {
      const band = bandOf(cells[c]!);
      const part = parts.get(band);
      if (part) part.push(c);
      else parts.set(band, [c]);
    }
    for (const [band, part] of parts) shares.push({ cells: part, lo: s.lo, hi: s.hi, band, grounded: part.some((c) => cells[c]!.y === y0), stuckAt: null });
  }
  return { axis, shares: shares.sort((a, b) => a.band - b.band) };
}

export class BuildTeam {
  cells: TeamCell[] = [];
  /** what the material check said; null = not made yet */
  materials: "ok" | null = null;
  error: string | null = null;
  /** one bot searched the world for these and found none: the others need not search again */
  readonly notFound = new Set<string>();
  finished = false;
  /** blocks nobody here had material for, and the bots that were busy elsewhere and may have some */
  left: { cells: number[]; bots: string[] } | null = null;
  emptySince = 0;
  private at = new Map<string, number>();
  private pool: Share[] = [];
  private members = new Map<string, Member>();
  private axis: "x" | "z" = "x";
  private doneCount = 0;
  private verifier: string | null = null;
  private checker: string | null = null;
  private rounds = 0;
  private orphans: TempBlock[] = [];
  private temps = new Map<string, string>();

  constructor(
    readonly id: string,
    /** how many bots it was planned for */
    private readonly size: number,
    private readonly now: () => number = Date.now
  ) {}

  /** The first bot brings the plan; it is the same for all of them. */
  setPlan(cells: Array<Omit<TeamCell, "state" | "fails">>) {
    if (this.cells.length) {
      if (this.cells.length !== cells.length) throw new Error("The bots read different schematics.");
      return;
    }
    this.cells = cells.map((c) => ({ ...c, state: "open", fails: 0 }));
    this.cells.forEach((c, i) => this.at.set(key(c.x, c.y, c.z), i));
    const cut = cutShares(this.cells, this.size);
    this.axis = cut.axis;
    this.pool = cut.shares;
  }

  join(id: string, name: string) {
    const old = this.members.get(id);
    if (old) return;
    this.members.set(id, { id, name, share: null, active: false, backSoon: false, idleSince: this.now(), cannot: new Set(), placed: 0, cleaned: false });
  }

  has(id: string): boolean {
    return this.members.has(id);
  }

  get memberIds(): string[] {
    return [...this.members.keys()];
  }

  /** The bot is gone: its strip goes back, its temporary blocks are for the others to remove. */
  leave(id: string, temps: readonly TempBlock[] = []) {
    const m = this.members.get(id);
    if (!m) return;
    if (m.share) this.putBack(m.share, false);
    this.members.delete(id);
    if (this.verifier === id) this.verifier = null;
    if (this.checker === id) this.checker = null;
    this.orphans.push(...temps);
    if (!this.members.size) this.emptySince = this.now();
  }

  setActive(id: string, active: boolean, backSoon = false) {
    const m = this.members.get(id);
    if (!m) return;
    m.active = active;
    m.backSoon = backSoon;
    m.idleSince = this.now();
    if (!active && this.verifier === id) this.verifier = null;
    if (!active && this.checker === id) this.checker = null;
  }

  /** Busy with something else for so long that the others no longer wait for it. It may still come back. */
  isAway(id: string): boolean {
    const m = this.members.get(id);
    return Boolean(m && !m.active && this.now() - m.idleSince > (m.backSoon ? SOON_MS : IDLE_MS));
  }

  /** Nothing left to do here, also for a bot that comes back only now. */
  get over(): boolean {
    return this.finished && !this.left;
  }

  /** One bot looks whether there is enough material, the others wait for it. */
  claimCheck(id: string): boolean {
    this.checker ??= id;
    return this.checker === id;
  }

  isOpenAt(x: number, y: number, z: number): TeamCell | null {
    const i = this.at.get(key(x, y, z));
    const c = i === undefined ? undefined : this.cells[i];
    return c?.state === "open" ? c : null;
  }

  /** False when it was marked like that before. */
  mark(id: string, cell: number, done: boolean, placed: boolean): boolean {
    const c = this.cells[cell]!;
    if ((c.state === "done") === done) return false;
    c.state = done ? "done" : "open";
    this.doneCount += done ? 1 : -1;
    const m = this.members.get(id);
    if (m && placed) m.placed += done ? 1 : -1;
    return true;
  }

  /** `at` = where the bot stands, to give it something near. */
  next(id: string, at: { x: number; z: number }): TeamStep {
    const m = this.members.get(id);
    if (!m) throw new Error("The bot is no longer in this team.");
    if (this.error) throw new Error(this.error);
    if (this.finished && !this.reopen(m)) return { kind: "finished" };
    // strips of bots that have been busy with something else for long
    for (const o of this.members.values()) {
      if (o !== m && o.share && !o.active && this.now() - o.idleSince > IDLE_MS) {
        this.putBack(o.share, false);
        o.share = null;
      }
    }
    if (m.share) {
      const open = this.open(m.share);
      if (open.length) return { kind: "share", cells: open, forced: false };
      m.share = null;
    }
    this.pool = this.pool.filter((s) => this.open(s).length);
    const busy = [...this.members.values()].filter((o) => o !== m && o.share);
    const mine = this.pool.filter((s) => this.open(s).some((c) => !m.cannot.has(this.cells[c]!.name)));
    const unfinished = [...this.pool, ...busy.map((o) => o.share!)].filter((s) => this.open(s).length);
    const free = (s: Share) => !unfinished.some((u) => u.band < s.band && u.lo <= s.hi + 2 && u.hi >= s.lo - 2);
    const ready = mine.filter((s) => free(s) && (s.stuckAt === null ? s.grounded || this.touches(s) : s.stuckAt !== this.doneCount && this.touches(s)));
    const here = this.axis === "x" ? at.x : at.z;
    const cost = (s: Share) =>
      // not right beside a teammate, if there is a choice
      (busy.some((o) => o.share!.lo <= s.hi + 2 && o.share!.hi >= s.lo - 2) ? 10_000 : 0) + Math.abs((s.lo + s.hi) / 2 - here);
    const best = (list: Share[]) => list.reduce<Share | null>((a, b) => (!a || cost(b) < cost(a) ? b : a), null);
    let pick = best(ready);
    const forced = !pick && !busy.length;
    if (forced) pick = best(mine.filter((s) => s.band === Math.min(...mine.map((o) => o.band))));
    if (pick) {
      this.pool = this.pool.filter((s) => s !== pick);
      m.share = pick;
      return { kind: "share", cells: this.open(pick), forced };
    }
    const wait = (others: Member[]): TeamStep => ({ kind: "wait", for: others.some((o) => o.active) ? [] : others.map((o) => o.id) });
    if (busy.length) return wait(busy);
    if (this.pool.length) {
      // nothing this bot has material for
      const cells = this.pool.flatMap((s) => this.open(s));
      const able = [...this.members.values()].filter((o) => o !== m && cells.some((c) => !o.cannot.has(this.cells[c]!.name)));
      const here = able.filter((o) => !this.isAway(o.id));
      if (here.length) return wait(here);
      for (const c of cells) this.cells[c]!.state = "failed";
      this.left = { cells, bots: able.map((o) => o.name) };
      this.pool = [];
    }
    if (this.verifier && this.verifier !== id) return { kind: "wait", for: [] };
    this.verifier = id;
    return { kind: "verify" };
  }

  /** What was left for want of material is open again for a bot that was away at that time. */
  private reopen(m: Member): boolean {
    const cells = this.left?.cells.filter((c) => this.cells[c]!.state === "failed" && !m.cannot.has(this.cells[c]!.name)) ?? [];
    if (!cells.length) return false;
    for (const c of cells) this.cells[c]!.state = "open";
    this.pool = cutShares(this.cells, 1, new Set(cells)).shares;
    this.left = null;
    this.rounds = 0;
    this.finished = false;
    return true;
  }

  /** The bot is through with its strip; what is still open goes to the others or is tried again later. */
  handBack(id: string, result: { failed: number[]; progress: boolean; /** the loop gave up on what is left */ stuck?: boolean; noMaterial?: Iterable<string> }) {
    const m = this.members.get(id);
    if (!m) return;
    for (const n of result.noMaterial ?? []) m.cannot.add(n);
    const share = m.share;
    m.share = null;
    if (!share) return;
    for (const c of result.stuck ? this.open(share) : result.failed) {
      const cell = this.cells[c]!;
      if (cell.state === "done") continue;
      cell.state = ++cell.fails >= MAX_ROUNDS ? "failed" : "open";
    }
    this.putBack(share, !result.progress);
  }

  /** Cells the verifying bot found missing or wrong. */
  verified(id: string, damaged: number[]) {
    if (this.verifier !== id) return;
    this.verifier = null;
    if (!damaged.length || this.rounds++ >= VERIFY_ROUNDS) {
      for (const c of damaged) {
        this.mark(id, c, false, false);
        this.cells[c]!.state = "failed"; // still wrong after the last repair: say so
      }
      this.finished = true;
      return;
    }
    for (const c of damaged) this.mark(id, c, false, false);
    this.pool = cutShares(this.cells, this.members.size, new Set(damaged)).shares;
  }

  /** A block the pathfinder of one of the bots put down: only one of them writes it down. */
  claimTemp(id: string, x: number, y: number, z: number): boolean {
    const k = key(x, y, z);
    const by = this.temps.get(k);
    if (by && by !== id && this.members.has(by)) return false;
    this.temps.set(k, id);
    return true;
  }

  takeOrphans(): TempBlock[] {
    const out = this.orphans;
    this.orphans = [];
    return out;
  }

  /** True for the last one to finish cleaning up. One that is busy elsewhere does it again when it comes back. */
  cleaned(id: string): boolean {
    const m = this.members.get(id);
    if (m) m.cleaned = true;
    return [...this.members.values()].every((o) => o.cleaned || !o.active);
  }

  get failed(): number {
    return this.cells.reduce((n, c) => n + (c.state === "failed" ? 1 : 0), 0);
  }

  get done(): number {
    return this.doneCount;
  }

  info(): TeamInfo {
    return {
      id: this.id,
      done: this.doneCount,
      total: this.cells.length,
      members: [...this.members.values()].map((m) => ({ id: m.id, name: m.name, placed: m.placed, working: m.active && Boolean(m.share) }))
    };
  }

  private open(s: Share): number[] {
    return s.cells.filter((c) => this.cells[c]!.state === "open");
  }

  private putBack(s: Share, stuck: boolean) {
    const open = this.open(s);
    if (open.length) this.pool.push({ ...s, cells: open, stuckAt: stuck ? this.doneCount : null });
  }

  /** One of its open cells is next to a finished one. */
  private touches(s: Share): boolean {
    return this.open(s).some((i) => {
      const c = this.cells[i]!;
      return SIDES.some(([x, y, z]) => {
        const n = this.at.get(key(c.x + x, c.y + y, c.z + z));
        return n !== undefined && this.cells[n]!.state === "done";
      });
    });
  }
}

const teams = new Map<string, BuildTeam>();
let counter = 0;

export function createTeam(size: number): BuildTeam {
  for (const [id, t] of teams) if (!t.memberIds.length && (t.finished || Date.now() - t.emptySince > 600_000)) teams.delete(id);
  const team = new BuildTeam(`team-${Date.now().toString(36)}-${++counter}`, size);
  team.emptySince = Date.now();
  teams.set(team.id, team);
  return team;
}

/** Also there while everybody is away (the server restarts), so the bots find back together. */
export function findTeam(id: string | undefined): BuildTeam | null {
  return (id && teams.get(id)) || null;
}

export function endTeam(id: string) {
  teams.delete(id);
}
