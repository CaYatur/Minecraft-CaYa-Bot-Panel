import { useEffect } from "react";
import { Route, Routes } from "react-router-dom";
import { refreshAuth, useAuth } from "./lib/auth";
import { socket } from "./lib/socket";
import { Login } from "./pages/Login";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { Layout } from "./components/Layout";
import { BotDetail } from "./pages/BotDetail";
import { Dashboard } from "./pages/Dashboard";
import { Automations } from "./pages/Automations";
import { Mcp } from "./pages/Mcp";
import { Schematics } from "./pages/Schematics";
import { Settings } from "./pages/Settings";
import { Accounts } from "./pages/Accounts";
import { Servers } from "./pages/Servers";

export default function App() {
  const status = useAuth((s) => s.status);
  const authed = Boolean(status?.authed);
  const unreachable = useAuth((s) => s.unreachable);

  useEffect(() => {
    void refreshAuth();
  }, []);
  useEffect(() => {
    if (!authed) return;
    socket.connect();
    return () => void socket.disconnect();
  }, [authed]);
  // backend not up yet: ask again until it answers
  useEffect(() => {
    if (status || !unreachable) return;
    const timer = setInterval(() => void refreshAuth(), 1500);
    return () => clearInterval(timer);
  }, [status, unreachable]);

  if (status && !authed) return <Login />;
  // nothing is asked from the API before it is clear whether a login is needed
  if (!status && !unreachable) return null;
  return (
    <Layout>
      <ErrorBoundary>
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/bots/:id" element={<BotDetail />} />
          <Route path="/automations" element={<Automations />} />
          <Route path="/schematics" element={<Schematics />} />
          <Route path="/mcp" element={<Mcp />} />
          <Route path="/servers" element={<Servers />} />
          <Route path="/accounts" element={<Accounts />} />
          <Route path="/settings" element={<Settings />} />
        </Routes>
      </ErrorBoundary>
    </Layout>
  );
}
