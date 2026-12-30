import { create } from "zustand";
import { api, setUnauthorizedHandler } from "./api";

export interface AuthStatus {
  required: boolean;
  authed: boolean;
  managed?: boolean;
  network?: { listening: string; port: number; fixed: boolean; lan: boolean; addresses: string[] };
}

/** null = not asked yet. */
export const useAuth = create<{ status: AuthStatus | null; unreachable: boolean }>(() => ({ status: null, unreachable: false }));

let running: Promise<void> | null = null;
/** Asks the server whether a login is needed. Several callers share one request. */
export function refreshAuth(): Promise<void> {
  running ??= api
    .get<AuthStatus>("/api/auth/status")
    .then((status) => useAuth.setState({ status, unreachable: false }))
    // the backend is down: keep what is on screen, the connection notice explains it
    .catch(() => useAuth.setState({ unreachable: true }))
    .finally(() => {
      running = null;
    });
  return running;
}

setUnauthorizedHandler(() => {
  if (useAuth.getState().status?.authed) void refreshAuth();
});

export async function login(password: string): Promise<void> {
  await api.post("/api/auth/login", { password });
  await refreshAuth();
}

export async function logout(): Promise<void> {
  await api.post("/api/auth/logout");
  // drop everything the panel had on screen
  window.location.reload();
}
