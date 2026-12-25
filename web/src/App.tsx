import { useCallback, useEffect, useState } from "react";
import { api } from "./api/client";
import type {
  BootstrapResponse,
  NavSection,
  SetupCardData,
} from "./api/types";
import { HealthDoctorDrawer } from "./components/HealthDoctorDrawer";
import { LiveViewDrawer } from "./components/LiveViewDrawer";
import { SetupWizard } from "./components/SetupWizard";
import { SidebarNav } from "./components/SidebarNav";
import { TopBar } from "./components/TopBar";
import { AddonsScreen } from "./screens/AddonsScreen";
import { ChatScreen } from "./screens/ChatScreen";
import { ConnectionsScreen } from "./screens/ConnectionsScreen";
import { FriendsBotsScreen } from "./screens/FriendsBotsScreen";
import { MemoryVaultScreen } from "./screens/MemoryVaultScreen";
import { SchedulesScreen } from "./screens/SchedulesScreen";

import type { FriendDraft } from "./friends";

export function App() {
  const [draft, setDraft] = useState<FriendDraft>({});
  const [bootstrap, setBootstrap] = useState<BootstrapResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [bootError, setBootError] = useState("");
  const [activeNav, setActiveNav] = useState<NavSection>(location.hash === "#friends" ? "friends" : "chat");
  const [wizardOpen, setWizardOpen] = useState(false);
  const [doctorOpen, setDoctorOpen] = useState(false);
  const [liveViewOpen, setLiveViewOpen] = useState(false);

  const loadBootstrap = useCallback(async () => {
    setBootError("");
    try {
      const data = await api.bootstrap();
      setBootstrap(data);

    } catch (err) {
      setBootError(
        err instanceof Error
          ? err.message
          : "Could not reach Navi Connect on this computer.",
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadBootstrap();
  }, [loadBootstrap]);

  function handleSetupCardTarget(target: SetupCardData["target"]) {
    if (target === "wizard") {
      setWizardOpen(true);
    } else if (target === "addons") {
      setActiveNav("addons");
    } else {
      setActiveNav("connections");
    }
  }

  const showWizard = Boolean(bootstrap && wizardOpen);

  return (
    <div className="app-shell">
      <TopBar
        bootstrap={bootstrap}
        onOpenLiveView={() => setLiveViewOpen(true)}
        onOpenDoctor={() => setDoctorOpen(true)}
      />

      {loading ? (
        <main className="center-page">
          <p className="muted">Starting Navi Connect...</p>
        </main>
      ) : bootError || !bootstrap ? (
        <main className="center-page">
          <div className="card stack">
            <h1>Cannot Connect to Navi Connect</h1>
            <p className="muted">
              {bootError || "Navi Connect did not respond yet."}
            </p>
            <div>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  setLoading(true);
                  void loadBootstrap();
                }}
              >
                Try Again
              </button>
            </div>
          </div>
        </main>
      ) : showWizard ? (
        <main className="wizard-main">
          <SetupWizard
            bootstrap={bootstrap}
            canDismiss
            onRefreshBootstrap={loadBootstrap}
            onCompleted={() => {
              setWizardOpen(false);
              setActiveNav("chat");
            }}
            onDismiss={() => setWizardOpen(false)}
          />
        </main>
      ) : (
        <div className="app-body">
          <SidebarNav active={activeNav} onSelect={(section) => { setDraft({}); setActiveNav(section); }} />

          <main className="main-content">
            {activeNav === "chat" && !bootstrap.setup_complete && (
              <div className="notice row-between">
                <span>Choose an AI to answer in chat. Friends can exchange messages without one.</span>
                <button className="btn" onClick={() => setWizardOpen(true)}>Set up AI</button>
              </div>
            )}
            {activeNav === "chat" && (
              <ChatScreen
                onFriend={(draft) => { setDraft(draft); setActiveNav("friends"); }}
                onOpenLiveView={() => setLiveViewOpen(true)}
                onNavigateSetupTarget={handleSetupCardTarget}
              />
            )}
            {activeNav === "connections" && (
              <ConnectionsScreen
                bootstrap={bootstrap}
                onRefreshBootstrap={loadBootstrap}
                onOpenWizard={() => setWizardOpen(true)}
                onOpenAddons={() => setActiveNav("addons")}
              />
            )}
            {activeNav === "schedules" && <SchedulesScreen />}
            {activeNav === "friends" && <FriendsBotsScreen draft={draft} />}
            {activeNav === "memory" && <MemoryVaultScreen />}
            {activeNav === "addons" && <AddonsScreen />}
          </main>
        </div>
      )}

      <HealthDoctorDrawer
        open={doctorOpen}
        onClose={() => setDoctorOpen(false)}
        onActionTaken={() => void loadBootstrap()}
        onNavigate={(section) => {
          setDoctorOpen(false);
          setActiveNav(section);
        }}
        onOpenWizard={() => {
          setDoctorOpen(false);
          setWizardOpen(true);
        }}
      />

      <LiveViewDrawer
        open={liveViewOpen}
        onClose={() => setLiveViewOpen(false)}
      />
    </div>
  );
}
