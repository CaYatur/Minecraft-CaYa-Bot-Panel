/**
 * One storage trip for the next stretch of the build (issue #19). Walks the open blocks in build
 * order and returns how many of each item to withdraw so the bot can keep placing until its free
 * slots are used up, instead of going back for every new block type.
 */
export interface StageInput {
  /** item name of every open block, in the order it will be placed */
  upcoming: Iterable<string>;
  have: (item: string) => number;
  stock: (item: string) => number;
  stackSize: (item: string) => number;
  /** room left in stacks the bot already holds */
  partialRoom: (item: string) => number;
  freeSlots: number;
  /** slots kept empty for drops and tools */
  keepFree?: number;
}

export function planStage(input: StageInput): Map<string, number> {
  const slots = Math.max(1, input.freeSlots - (input.keepFree ?? 2));
  const covered = new Map<string, number>();
  const left = new Map<string, number>();
  const fetch = new Map<string, number>();
  const room = new Map<string, number>();
  let used = 0;

  for (const item of input.upcoming) {
    if (!covered.has(item)) {
      covered.set(item, input.have(item));
      left.set(item, input.stock(item));
      room.set(item, input.partialRoom(item));
    }
    const held = covered.get(item)!;
    if (held > 0) {
      covered.set(item, held - 1);
      continue;
    }
    const stock = left.get(item)!;
    if (stock <= 0) continue; // not in storage: another step gets it
    let space = room.get(item)!;
    if (space <= 0) {
      if (used >= slots) break;
      used++;
      space = Math.max(1, input.stackSize(item));
    }
    room.set(item, space - 1);
    left.set(item, stock - 1);
    fetch.set(item, (fetch.get(item) ?? 0) + 1);
  }
  return fetch;
}
