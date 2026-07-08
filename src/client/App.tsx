import { useCallback, useRef } from "react";
import {
  DockviewReact,
  type AddPanelPositionOptions,
  type Direction,
  type DockviewApi,
  type DockviewReadyEvent,
  type IDockviewHeaderActionsProps,
  type IWatermarkPanelProps
} from "dockview-react";
import {
  Columns2,
  Maximize2,
  Minimize2,
  Plus,
  Rows2,
  TerminalSquare,
  X
} from "lucide-react";

import { TerminalPanel, type TerminalPanelParams } from "./TerminalPanel";

const LAYOUT_STORAGE_KEY = "reterm:dockview-layout:v1";
const SEQUENCE_STORAGE_KEY = "reterm:terminal-sequence:v1";

type PanelPlacement = {
  referenceGroup?: IDockviewHeaderActionsProps["group"];
  referencePanel?: string;
  direction?: Direction;
};

const components = {
  terminal: TerminalPanel
};

export function App() {
  const apiRef = useRef<DockviewApi | null>(null);

  const addRootTerminal = useCallback((api: DockviewApi) => {
    addTerminalPanel(api);
  }, []);

  const handleReady = useCallback(
    (event: DockviewReadyEvent) => {
      apiRef.current = event.api;

      if (!restoreLayout(event.api)) {
        addRootTerminal(event.api);
      }

      const disposable = event.api.onDidLayoutChange(() => {
        persistLayout(event.api);
      });

      window.addEventListener("beforeunload", () => {
        disposable.dispose();
      });
    },
    [addRootTerminal]
  );

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <TerminalSquare size={17} aria-hidden="true" />
          <span>ReTerm</span>
        </div>
        <div className="topbar-actions">
          <IconButton
            label="New terminal"
            onClick={() => {
              if (apiRef.current) {
                addTerminalPanel(apiRef.current);
              }
            }}
          >
            <Plus size={16} aria-hidden="true" />
          </IconButton>
        </div>
      </header>
      <main className="workspace dockview-theme-dark">
        <DockviewReact
          components={components}
          rightHeaderActionsComponent={HeaderActions}
          watermarkComponent={Watermark}
          singleTabMode="default"
          dndStrategy="auto"
          onReady={handleReady}
        />
      </main>
    </div>
  );
}

function HeaderActions(props: IDockviewHeaderActionsProps) {
  const maximized = props.activePanel?.api.isMaximized() ?? false;

  return (
    <div className="dock-actions">
      <IconButton
        label="New tab"
        onClick={() => {
          addTerminalPanel(props.containerApi, {
            referenceGroup: props.group,
            direction: "within"
          });
        }}
      >
        <Plus size={15} aria-hidden="true" />
      </IconButton>
      <IconButton
        label="Dock right"
        onClick={() => {
          addTerminalPanel(props.containerApi, {
            referenceGroup: props.group,
            direction: "right"
          });
        }}
      >
        <Columns2 size={15} aria-hidden="true" />
      </IconButton>
      <IconButton
        label="Dock below"
        onClick={() => {
          addTerminalPanel(props.containerApi, {
            referenceGroup: props.group,
            direction: "below"
          });
        }}
      >
        <Rows2 size={15} aria-hidden="true" />
      </IconButton>
      <IconButton
        label={maximized ? "Restore group" : "Maximize group"}
        disabled={!props.activePanel}
        onClick={() => {
          if (!props.activePanel) {
            return;
          }
          if (props.activePanel.api.isMaximized()) {
            props.activePanel.api.exitMaximized();
          } else {
            props.activePanel.api.maximize();
          }
        }}
      >
        {maximized ? (
          <Minimize2 size={15} aria-hidden="true" />
        ) : (
          <Maximize2 size={15} aria-hidden="true" />
        )}
      </IconButton>
      <IconButton
        label="Close terminal"
        disabled={!props.activePanel}
        onClick={() => props.activePanel?.api.close()}
      >
        <X size={15} aria-hidden="true" />
      </IconButton>
    </div>
  );
}

function Watermark(props: IWatermarkPanelProps) {
  return (
    <div className="watermark">
      <IconButton label="New terminal" onClick={() => addTerminalPanel(props.containerApi)}>
        <Plus size={18} aria-hidden="true" />
      </IconButton>
    </div>
  );
}

function IconButton(props: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      className="icon-button"
      type="button"
      aria-label={props.label}
      title={props.label}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      {props.children}
    </button>
  );
}

function addTerminalPanel(api: DockviewApi, placement?: PanelPlacement) {
  const identity = nextTerminalIdentity();
  const params: TerminalPanelParams = {
    createdAt: Date.now()
  };
  const position = panelPosition(placement);

  api.addPanel<TerminalPanelParams>({
    id: identity.id,
    title: identity.title,
    component: "terminal",
    params,
    renderer: "always",
    minimumWidth: 220,
    minimumHeight: 140,
    position
  });
}

function nextTerminalIdentity() {
  const current = Number(window.localStorage.getItem(SEQUENCE_STORAGE_KEY) ?? "0");
  const next = Number.isFinite(current) ? current + 1 : 1;
  window.localStorage.setItem(SEQUENCE_STORAGE_KEY, String(next));
  return {
    id: `terminal-${next}`,
    title: `terminal ${next}`
  };
}

function panelPosition(placement: PanelPlacement | undefined): AddPanelPositionOptions | undefined {
  if (placement?.referenceGroup) {
    return {
      referenceGroup: placement.referenceGroup,
      direction: placement.direction
    };
  }

  if (placement?.referencePanel) {
    return {
      referencePanel: placement.referencePanel,
      direction: placement.direction
    };
  }

  return undefined;
}

function restoreLayout(api: DockviewApi) {
  const raw = window.localStorage.getItem(LAYOUT_STORAGE_KEY);
  if (!raw) {
    return false;
  }

  try {
    api.fromJSON(JSON.parse(raw));
    return api.panels.length > 0;
  } catch {
    window.localStorage.removeItem(LAYOUT_STORAGE_KEY);
    return false;
  }
}

function persistLayout(api: DockviewApi) {
  try {
    window.localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(api.toJSON()));
  } catch {
    // Storage can be disabled; the terminal should continue to work.
  }
}
