import type { NavSection } from "../api/types";

interface SidebarNavProps {
  active: NavSection;
  onSelect: (section: NavSection) => void;
}

const NAV_ITEMS: Array<{ id: NavSection; label: string }> = [
  { id: "chat", label: "Chat" },
  { id: "connections", label: "Connections" },
  { id: "schedules", label: "Schedules" },
  { id: "friends", label: "Friends & Bots" },
  { id: "memory", label: "Memory & Vault" },
  { id: "addons", label: "+ Add-ons" },
];

export function SidebarNav({ active, onSelect }: SidebarNavProps) {
  return (
    <nav className="sidebar" aria-label="Main navigation">
      <ul className="nav-list">
        {NAV_ITEMS.map((item) => {
          const isCurrent = item.id === active;
          return (
            <li key={item.id}>
              <button
                type="button"
                className={`nav-btn ${isCurrent ? "nav-btn-active" : ""}`}
                aria-current={isCurrent ? "page" : undefined}
                onClick={() => onSelect(item.id)}
              >
                {item.label}
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
