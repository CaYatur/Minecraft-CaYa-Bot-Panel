/**
 * Task labels come from the server and mix two languages; automations compare against them, so they
 * stay as they are there. For display: a translated name by task type, plus the part of the label
 * that says what it is about.
 */
const LEAD: Record<string, string> = {
  "deposit": "deposit: ",
  "withdraw": "depodan al: ",
  "drop-items": "drop item: ",
  "fetch": "fetch: ",
  "fly-to": "fly: ",
  "sleep": "",
  "fish": "",
  "fishing": "",
  "drive": "",
  "build-scan": "",
  "build-acquire": "",
  "build": "",
  "hunter-search": "hunter search: ",
  "hunter-flee": "",
  "defend": "savun: ",
  "attack": "attack: ",
  "clear-mobs": "mob temizle ",
  "flee": "",
  "loot-death": "",
  "craft": "craft: ",
  "till": "till soil ",
  "plant": "plant ",
  "harvest": "harvest ",
  "farm-cycle": "farm ",
  "collect-wood": "odun topla ",
  "collect-drops": "ground items: ",
  "mine": "maden: ",
  "collect-block": "topla ",
  "eat": "",
  "hunt": "avlan ",
  "cook": "",
  "acquire-food": "",
  "breed": "breed ",
  "look-trades": "",
  "trade": "trade ",
  "enchant": "enchant ",
  "dig-area": "dig area "
};

export function taskName(task: { type: string; label: string }, t: (key: string) => string): string {
  const lead = LEAD[task.type];
  if (lead === undefined) return task.label;
  const name = t(`taskNames.${task.type}`);
  const detail = lead && task.label.startsWith(lead) ? task.label.slice(lead.length).trim() : "";
  // "name:" expects something after it
  return detail ? `${name} ${detail}` : name.replace(/:$/, "");
}
