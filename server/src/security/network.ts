import * as fs from "fs";
import * as os from "os";
import * as path from "path";

/** "Reachable from my network" switch. Read at start; a password is needed for it to count. */
export class NetworkSettings {
  private lan = false;
  constructor(private readonly file: string) {
    try {
      this.lan = (JSON.parse(fs.readFileSync(file, "utf8")) as { lan?: unknown }).lan === true;
    } catch {
      this.lan = false;
    }
  }
  wanted = (): boolean => this.lan;
  set = (on: boolean): void => {
    this.lan = on;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify({ lan: on }));
  };
}

/** CAYA_HOST wins. Otherwise this computer only, unless the switch is on and a password protects the panel. */
export function bindHost(envHost: string | undefined, lanWanted: boolean, hasPassword: boolean): string {
  if (envHost) return envHost;
  return lanWanted && hasPassword ? "0.0.0.0" : "127.0.0.1";
}

/** Addresses other devices on the network can use. */
export function lanAddresses(): string[] {
  const out: string[] = [];
  for (const rows of Object.values(os.networkInterfaces())) {
    for (const a of rows ?? []) if (a.family === "IPv4" && !a.internal && !a.address.startsWith("169.254.")) out.push(a.address);
  }
  return out;
}
