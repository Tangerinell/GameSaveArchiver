import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  ArrowLeft,
  Archive,
  ArrowDownToLine,
  Check,
  Clock3,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  File,
  Folder,
  FolderOpen,
  Gamepad2,
  HardDrive,
  History,
  LoaderCircle,
  Moon,
  OctagonExclamationPoint,
  Pause,
  Play,
  Plus,
  Settings2,
  Sparkles,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import "./App.css";

type IntervalUnit = "seconds" | "minutes" | "hours";
type RetentionPolicy = "overwrite" | "pause";
const intervalLabels: Record<IntervalUnit, string> = {
  seconds: "秒",
  minutes: "分钟",
  hours: "小时",
};
const repositoryUrl = "https://github.com/Tangerinell/GameSaveArchiver";

type LimitWarning = {
  kind: "count" | "size";
  current: number;
  limit: number;
  paused: boolean;
  message: string;
  createdAt: string;
};

type Task = {
  id: string;
  name: string;
  sourceDir: string;
  sourceFiles: string[];
  archiveDir: string;
  followGlobal: boolean;
  presetId: string | null;
  intervalValue: number;
  intervalUnit: IntervalUnit;
  retentionCount: number;
  retentionSizeMib: number;
  retentionPolicy: RetentionPolicy;
  gameExe: string | null;
  enabled: boolean;
  lastArchive: string | null;
  lastError: string | null;
  limitWarning: LimitWarning | null;
};

type RecordItem = {
  id: string;
  taskId: string;
  taskName: string;
  path: string;
  createdAt: string;
  sizeBytes: number;
};

type DeleteHistoryResult = {
  removedRecords: number;
  deletedFiles: number;
  failedFiles: string[];
};

type Theme = "light" | "dark";
type ArchiveDefaults = Pick<
  Task,
  | "archiveDir"
  | "intervalValue"
  | "intervalUnit"
  | "retentionCount"
  | "retentionSizeMib"
  | "retentionPolicy"
>;
type ViewState = {
  tasks: Task[];
  history: RecordItem[];
  autostart: boolean;
  theme: Theme;
  archiveDefaults: ArchiveDefaults;
  archivePresets: { id: string; name: string; defaults: ArchiveDefaults }[];
  uiScalePercent: number;
  deleteArchiveFile: boolean;
  gameRunning: Record<string, boolean>;
  taskArchiveDirs: Record<string, string>;
};
type Draft = Omit<Task, "lastArchive" | "lastError" | "limitWarning">;

const initialDefaults: ArchiveDefaults = {
  archiveDir: "",
  intervalValue: 15,
  intervalUnit: "minutes",
  retentionCount: 30,
  retentionSizeMib: 0,
  retentionPolicy: "overwrite",
};

const blankDraft = (defaults: ArchiveDefaults): Draft => ({
  ...defaults,
  followGlobal: false,
  presetId: null,
  id: crypto.randomUUID(),
  name: "",
  sourceDir: "",
  sourceFiles: [],
  gameExe: null,
  enabled: false,
});

const sectionTitles = {
  tasks: "归档任务",
  history: "归档记录",
  settings: "设置",
};

function taskStatus(task: Task, gameRunning?: boolean) {
  if (task.limitWarning) {
    return {
      label:
        task.limitWarning.paused || !task.enabled
          ? "已达归档上限，任务已暂停"
          : "已达归档上限，正在覆盖早期存档",
      tone: "limit",
    };
  }
  if (!task.gameExe) {
    return {
      label: task.enabled ? "定时归档已启用" : "定时归档已暂停",
      tone: task.enabled ? "running" : "paused",
    };
  }
  if (gameRunning === undefined) {
    return { label: "正在检测游戏进程", tone: "monitor-paused" };
  }
  if (!task.enabled) {
    return { label: "自动监视已暂停", tone: "monitor-paused" };
  }
  return gameRunning
    ? { label: "自动监视已启用 · 游戏运行中", tone: "monitor-active" }
    : { label: "自动监视已启用 · 等待游戏启动", tone: "monitor-waiting" };
}

function formatDate(value: string | null) {
  if (!value) return "尚无归档";
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

function formatLimitProgress(warning: LimitWarning) {
  return warning.kind === "count"
    ? `${warning.current} / ${warning.limit} 份`
    : `${formatSize(warning.current)} / ${formatSize(warning.limit)}`;
}

type SelectOption = { value: string; label: string };

function SelectMenu({
  value,
  options,
  onChange,
  disabled,
  label,
}: {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
  label: string;
}) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [placement, setPlacement] = useState<"down" | "up">("down");
  const [menuStyle, setMenuStyle] = useState<React.CSSProperties>({});
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const selectedIndex = Math.max(
    0,
    options.findIndex((option) => option.value === value),
  );

  function openMenu() {
    if (disabled || options.length === 0) return;
    setActiveIndex(selectedIndex);
    const rect = triggerRef.current?.getBoundingClientRect();
    if (rect) {
      const scale =
        Number.parseFloat(
          getComputedStyle(document.documentElement).getPropertyValue(
            "--ui-scale",
          ),
        ) || 1;
      const menuHeight = Math.min(244, options.length * 34 + 10) * scale;
      const openUp =
        window.innerHeight - rect.bottom < menuHeight + 10 &&
        rect.top > menuHeight + 10;
      setPlacement(openUp ? "up" : "down");
      setMenuStyle({
        left: rect.left,
        width: rect.width,
        top: openUp ? undefined : rect.bottom + 6,
        bottom: openUp ? window.innerHeight - rect.top + 6 : undefined,
        fontSize: `${10 * scale}px`,
      });
    }
    setOpen(true);
  }

  function choose(option: SelectOption) {
    onChange(option.value);
    setOpen(false);
    triggerRef.current?.focus();
  }

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node;
      if (
        !rootRef.current?.contains(target) &&
        !popoverRef.current?.contains(target)
      ) {
        setOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    }
    function closeForLayoutChange() {
      setOpen(false);
    }
    function onScroll(event: Event) {
      if (
        event.target instanceof Node &&
        popoverRef.current?.contains(event.target)
      ) {
        return;
      }
      setOpen(false);
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", closeForLayoutChange);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", closeForLayoutChange);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open]);

  function handleKeyDown(event: React.KeyboardEvent<HTMLButtonElement>) {
    if (disabled) return;
    if (!open) {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(event.key)) {
        event.preventDefault();
        openMenu();
      }
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((index) => (index + 1) % options.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex(
        (index) => (index - 1 + options.length) % options.length,
      );
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      choose(options[activeIndex]);
    } else if (event.key === "Tab") {
      setOpen(false);
    }
  }

  const selected = options.find((option) => option.value === value);

  return (
    <div
      className={`select-menu ${open ? "is-open" : ""} ${disabled ? "is-disabled" : ""}`}
      ref={rootRef}
    >
      <button
        type="button"
        ref={triggerRef}
        className="select-trigger"
        role="combobox"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : openMenu())}
        onKeyDown={handleKeyDown}
      >
        <span>{selected?.label ?? "请选择"}</span>
        <ChevronDown size={15} aria-hidden="true" />
      </button>
      {open &&
        createPortal(
          <div
            className={`select-popover ${placement === "up" ? "is-up" : ""}`}
            style={menuStyle}
            ref={popoverRef}
            role="listbox"
            aria-label={label}
          >
            {options.map((option, index) => (
              <button
                type="button"
                key={option.value}
                role="option"
                aria-selected={option.value === value}
                className={`select-option ${option.value === value ? "is-selected" : ""} ${index === activeIndex ? "is-active" : ""}`}
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => choose(option)}
              >
                <span>{option.label}</span>
                {option.value === value && <Check size={14} />}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </div>
  );
}

function ArchiveLimitFields({
  value,
  onChange,
}: {
  value: ArchiveDefaults;
  onChange: (changes: Partial<ArchiveDefaults>) => void;
}) {
  return (
    <>
      <div className="form-columns">
        <label className="field-label">
          归档间隔
          <input
            type="number"
            min={1}
            max={4294967295}
            required
            value={value.intervalValue}
            onChange={(event) =>
              onChange({ intervalValue: Number(event.target.value) })
            }
          />
        </label>
        <div className="field-label">
          间隔单位
          <SelectMenu
            label="间隔单位"
            value={value.intervalUnit}
            options={Object.entries(intervalLabels).map(([value, label]) => ({
              value,
              label,
            }))}
            onChange={(next) =>
              onChange({ intervalUnit: next as IntervalUnit })
            }
          />
        </div>
      </div>
      <div className="form-columns">
        <label className="field-label">
          保留归档份数
          <input
            type="number"
            min={1}
            max={10000}
            required
            value={value.retentionCount}
            onChange={(event) =>
              onChange({ retentionCount: Number(event.target.value) })
            }
          />
        </label>
        <label className="field-label">
          归档总大小上限（MiB）
          <input
            type="number"
            min={0}
            max={4294967295}
            required
            value={value.retentionSizeMib}
            onChange={(event) =>
              onChange({ retentionSizeMib: Number(event.target.value) })
            }
          />
          <small className="field-hint">0 表示不限制总大小。</small>
        </label>
      </div>
      <div className="field-label">
        达到上限后
        <SelectMenu
          label="达到上限后"
          value={value.retentionPolicy}
          options={[
            { value: "overwrite", label: "覆盖最早的归档并继续" },
            { value: "pause", label: "强制暂停任务并提醒" },
          ]}
          onChange={(next) =>
            onChange({ retentionPolicy: next as RetentionPolicy })
          }
        />
        <small className="field-hint">
          {value.retentionPolicy === "pause"
            ? "达到份数或总大小上限时不再创建新归档，并暂停该任务，等待手动处理。"
            : "达到份数或总大小上限时自动删除最早的归档，为新归档让出空间；达到上限时会发送提醒。"}
        </small>
      </div>
    </>
  );
}

function App() {
  const [data, setData] = useState<ViewState>({
    tasks: [],
    history: [],
    autostart: false,
    theme: "light",
    archiveDefaults: initialDefaults,
    archivePresets: [],
    uiScalePercent: 100,
    deleteArchiveFile: false,
    gameRunning: {},
    taskArchiveDirs: {},
  });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [visibleHistory, setVisibleHistory] = useState(100);
  const [historyTaskId, setHistoryTaskId] = useState<string | null>(null);
  const [settings, setSettings] = useState<ArchiveDefaults | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsSaved, setSettingsSaved] = useState(false);
  const [presetId, setPresetId] = useState<string | null>(null);
  const [presetName, setPresetName] = useState("");
  const [appVersion, setAppVersion] = useState("");
  const [taskError, setTaskError] = useState("");
  const [showArchiveDirectoryPrompt, setShowArchiveDirectoryPrompt] =
    useState(false);
  const [choosingArchiveDirectory, setChoosingArchiveDirectory] =
    useState(false);
  const [activeSection, setActiveSection] =
    useState<keyof typeof sectionTitles>("tasks");
  const selectedPreset = data.archivePresets.find(
    (preset) => preset.id === presetId,
  );
  const historyTasks = useMemo(() => {
    const summaries = new Map<
      string,
      { count: number; latest: string | undefined }
    >();
    for (const record of data.history) {
      const summary = summaries.get(record.taskId);
      if (summary) {
        summary.count += 1;
      } else {
        summaries.set(record.taskId, { count: 1, latest: record.createdAt });
      }
    }
    return data.tasks.flatMap((task) => {
      const summary = summaries.get(task.id);
      return summary ? [{ task, ...summary }] : [];
    });
  }, [data.tasks, data.history]);
  const selectedHistoryTask = data.tasks.find(
    (task) => task.id === historyTaskId,
  );
  const selectedHistory = useMemo(
    () => data.history.filter((record) => record.taskId === historyTaskId),
    [data.history, historyTaskId],
  );
  const displayedSettings =
    settings ?? selectedPreset?.defaults ?? data.archiveDefaults;

  function effectiveSettings(task: Draft) {
    if (!task.followGlobal) return task;
    return (
      data.archivePresets.find((preset) => preset.id === task.presetId)
        ?.defaults ?? data.archiveDefaults
    );
  }

  function selectPreset(id: string | null) {
    setPresetId(id);
    setPresetName(
      data.archivePresets.find((preset) => preset.id === id)?.name ?? "",
    );
    setSettings(null);
    setSettingsSaved(false);
  }

  function editSettings(changes: Partial<ArchiveDefaults>) {
    setSettings({ ...displayedSettings, ...changes });
    setSettingsSaved(false);
  }

  const refresh = useCallback(async () => {
    try {
      setData(await invoke<ViewState>("get_state"));
    } catch (cause) {
      setError(String(cause));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), 3000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  useEffect(() => {
    getVersion()
      .then(setAppVersion)
      .catch(() => setAppVersion(""));
  }, []);

  useEffect(() => {
    if (loading) return;
    // The window is created hidden; reveal it once the first state has rendered.
    void invoke("show_window").catch(() => {});
  }, [loading]);

  const enabledCount = useMemo(
    () => data.tasks.filter((task) => task.enabled).length,
    [data.tasks],
  );
  const limitTasks = useMemo(
    () => data.tasks.filter((task) => task.limitWarning),
    [data.tasks],
  );

  useEffect(() => {
    document.documentElement.dataset.theme = data.theme;
  }, [data.theme]);

  useEffect(() => {
    const scale = data.uiScalePercent / 100;
    document.documentElement.style.setProperty("--ui-scale", String(scale));
    document.documentElement.style.setProperty(
      "--ui-app-width",
      `${100 / scale}vw`,
    );
    document.documentElement.style.setProperty(
      "--ui-app-height",
      `${100 / scale}dvh`,
    );
  }, [data.uiScalePercent]);

  async function changeUiScale(scale: number) {
    setData((current) => ({ ...current, uiScalePercent: scale }));
    try {
      await invoke("set_ui_scale", { scale });
    } catch (cause) {
      setError(String(cause));
      await refresh();
    }
  }

  async function toggleTheme() {
    const theme = data.theme === "dark" ? "light" : "dark";
    setData((current) => ({ ...current, theme }));
    try {
      await invoke("set_theme", { theme });
    } catch (cause) {
      setError(String(cause));
    }
  }

  async function run(action: () => Promise<unknown>) {
    setError("");
    try {
      await action();
      await refresh();
    } catch (cause) {
      setError(String(cause));
    }
  }

  async function openFolder(path: string) {
    setError("");
    try {
      await invoke("open_folder", { path });
    } catch (cause) {
      setError(String(cause));
    }
  }

  async function openTaskArchive(taskId: string) {
    setError("");
    try {
      await invoke("open_task_archive_dir", { id: taskId });
    } catch (cause) {
      setError(String(cause));
    }
  }

  async function chooseFolder(field: "sourceDir" | "archiveDir") {
    const selected = await open({
      directory: true,
      multiple: false,
      title: field === "sourceDir" ? "选择存档源目录" : "选择归档保存目录",
    });
    if (typeof selected === "string")
      setDraft((current) =>
        current ? { ...current, [field]: selected } : current,
      );
  }

  async function chooseDefaultFolder() {
    try {
      const selected = await open({
        directory: true,
        title: "选择默认归档目录",
      });
      if (typeof selected === "string") editSettings({ archiveDir: selected });
    } catch (cause) {
      setError(String(cause));
    }
  }

  async function saveSettings(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (savingSettings) return;
    setSavingSettings(true);
    try {
      await invoke("set_archive_defaults", {
        defaults: displayedSettings,
        presetId,
        name: presetName,
      });
      setData((current) =>
        presetId === null
          ? { ...current, archiveDefaults: displayedSettings }
          : {
              ...current,
              archivePresets: current.archivePresets.some(
                (preset) => preset.id === presetId,
              )
                ? current.archivePresets.map((preset) =>
                    preset.id === presetId
                      ? {
                          ...preset,
                          name: presetName,
                          defaults: displayedSettings,
                        }
                      : preset,
                  )
                : [
                    ...current.archivePresets,
                    {
                      id: presetId,
                      name: presetName,
                      defaults: displayedSettings,
                    },
                  ],
            },
      );
      setSettings(null);
      setSettingsSaved(true);
      setError("");
    } catch (cause) {
      setError(String(cause));
    } finally {
      setSavingSettings(false);
    }
  }

  async function chooseGame() {
    const selected = await open({
      multiple: false,
      title: "选择游戏程序",
      filters: [{ name: "Windows 程序", extensions: ["exe"] }],
    });
    if (typeof selected === "string")
      setDraft((current) =>
        current ? { ...current, gameExe: selected } : current,
      );
  }

  async function chooseSourceFiles() {
    try {
      const selected = await open({
        multiple: true,
        title: "选择要额外归档的文件",
      });
      if (!selected) return;
      const picked = Array.isArray(selected) ? selected : [selected];
      setDraft((current) =>
        current
          ? {
              ...current,
              sourceFiles: Array.from(
                new Set([...current.sourceFiles, ...picked]),
              ),
            }
          : current,
      );
    } catch (cause) {
      setError(String(cause));
    }
  }

  async function dismissLimitWarning(taskId: string) {
    await run(() => invoke("dismiss_limit_warning", { id: taskId }));
  }

  async function saveDraft(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft) return;
    if (draft.followGlobal && !effectiveSettings(draft).archiveDir.trim()) {
      setTaskError("");
      setShowArchiveDirectoryPrompt(true);
      return;
    }
    setTaskError("");
    try {
      await invoke("save_task", { task: draft });
      setDraft(null);
      await refresh();
    } catch (cause) {
      setTaskError(String(cause));
    }
  }

  async function chooseArchiveDirectoryForTask() {
    if (!draft || choosingArchiveDirectory) return;
    setChoosingArchiveDirectory(true);
    setTaskError("");
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: "为当前任务选择归档目录",
      });
      if (typeof selected !== "string") return;
      await invoke("save_task_with_archive_directory", {
        task: draft,
        archiveDir: selected,
      });
      setShowArchiveDirectoryPrompt(false);
      setDraft(null);
      await refresh();
    } catch (cause) {
      setTaskError(String(cause));
    } finally {
      setChoosingArchiveDirectory(false);
    }
  }

  useEffect(() => {
    if (!draft) setTaskError("");
  }, [draft]);

  async function toggleTask(task: Task) {
    await run(() =>
      invoke("set_task_enabled", { id: task.id, enabled: !task.enabled }),
    );
  }

  async function archiveNow(task: Task) {
    setBusyId(task.id);
    await run(() => invoke("archive_now", { id: task.id }));
    setBusyId(null);
  }

  async function clearHistory(taskId?: string) {
    const records = taskId
      ? data.history.filter((record) => record.taskId === taskId)
      : data.history;
    if (records.length === 0) return;
    const scope = taskId
      ? `任务“${data.tasks.find((task) => task.id === taskId)?.name ?? records[0].taskName}”`
      : "所有任务";
    const action = data.deleteArchiveFile
      ? "并删除对应的 ZIP 文件"
      : "，保留 ZIP 文件";
    if (!window.confirm(`清除${scope}的 ${records.length} 条记录${action}？`)) {
      return;
    }

    setError("");
    try {
      const result = await invoke<DeleteHistoryResult>(
        "delete_archive_records",
        { taskId: taskId ?? null },
      );
      await refresh();
      if (result.failedFiles.length > 0) {
        setError(
          `已清除 ${result.removedRecords} 条记录，有 ${result.failedFiles.length} 个 ZIP 文件无法删除，相关记录已保留。`,
        );
      }
    } catch (cause) {
      setError(String(cause));
    }
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">
            <Archive size={19} strokeWidth={2.2} />
          </div>
          <div>
            <strong>
              GameSave
              <br />
              Archiver
            </strong>
          </div>
        </div>
        <nav className="sidebar-nav" aria-label="主菜单">
          <div className="nav-label">工作区</div>
          <button
            className={`nav-item ${activeSection === "tasks" ? "selected" : ""}`}
            onClick={() => setActiveSection("tasks")}
          >
            <Folder size={17} />
            归档任务<span className="nav-count">{data.tasks.length}</span>
          </button>
          <button
            className={`nav-item ${activeSection === "history" ? "selected" : ""}`}
            onClick={() => {
              setHistoryTaskId(null);
              setActiveSection("history");
            }}
          >
            <History size={17} />
            归档记录
          </button>
        </nav>
        <div className="sidebar-bottom">
          <button
            className={`nav-item ${activeSection === "settings" ? "selected" : ""}`}
            onClick={() => setActiveSection("settings")}
          >
            <Settings2 size={17} />
            设置
          </button>
          <div className="version-line">
            <span className="online-dot" />
            {appVersion ? `v${appVersion} · 后台服务正常` : "后台服务正常"}
          </div>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <div className="breadcrumb">
            GameSave Archiver <span>/</span> {sectionTitles[activeSection]}
          </div>
          <div className="topbar-actions">
            <button className="theme-toggle" onClick={() => void toggleTheme()}>
              {data.theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
              {data.theme === "dark" ? "浅色模式" : "深色模式"}
            </button>
          </div>
        </header>

        <div className="content">
          <section className="page-heading">
            {activeSection === "settings" ? (
              <h1>设置</h1>
            ) : (
              <div>
                <div className="eyebrow">
                  <Sparkles size={13} />
                  安全地保存每一次进度
                </div>
                <h1>
                  {activeSection === "tasks"
                    ? "你的游戏存档"
                    : activeSection === "history"
                      ? (selectedHistoryTask?.name ?? "归档记录")
                      : "设置"}
                </h1>
                <p>
                  {activeSection === "tasks"
                    ? "自动归档游戏存档，重要进度随时可回溯。"
                    : activeSection === "history" && selectedHistoryTask
                      ? `共 ${selectedHistory.length} 条记录`
                      : activeSection === "history"
                        ? "先选择任务，再查看对应的归档记录。"
                        : ""}
                </p>
              </div>
            )}
            {activeSection === "tasks" && (
              <button
                className="primary-button"
                disabled={loading}
                onClick={() => setDraft(blankDraft(data.archiveDefaults))}
              >
                <Plus size={17} />
                新建任务
              </button>
            )}
            {activeSection === "history" &&
              (historyTaskId ? (
                <button
                  className="secondary-button"
                  onClick={() => setHistoryTaskId(null)}
                >
                  <ArrowLeft size={15} />
                  返回任务列表
                </button>
              ) : (
                <button
                  className="danger-button"
                  disabled={data.history.length === 0}
                  onClick={() => void clearHistory()}
                >
                  <Trash2 size={15} />
                  清除全部
                </button>
              ))}
          </section>

          {error && (
            <div className="error-banner">
              <span>{error}</span>
              <button onClick={() => setError("")} aria-label="关闭">
                <X size={16} />
              </button>
            </div>
          )}

          {activeSection === "tasks" &&
            limitTasks.map((task) => (
              <section
                className="limit-alert"
                role="alert"
                aria-live="assertive"
                key={task.id}
              >
                <div className="limit-alert-icon">
                  <OctagonExclamationPoint size={21} />
                </div>
                <div className="limit-alert-body">
                  <strong>
                    任务“{task.name}”：{task.limitWarning?.message}
                  </strong>
                  <span>
                    当前进度{" "}
                    {task.limitWarning
                      ? formatLimitProgress(task.limitWarning)
                      : ""}
                    。
                    {task.limitWarning?.paused
                      ? "清理旧归档、调整上限，或在设置中改为“覆盖最早的归档并继续”后，可重新启用该任务。"
                      : "任务仍在继续归档；如不处理，最早期的存档会被自动删除。清理旧归档或调高上限后，可继续保留更多存档。"}
                  </span>
                </div>
                <button
                  type="button"
                  className="limit-alert-confirm"
                  onClick={() => void dismissLimitWarning(task.id)}
                >
                  <Check size={15} />
                  我已确认
                </button>
              </section>
            ))}

          {activeSection === "tasks" ? (
            <>
              <section className="summary-grid">
                <div className="summary-card">
                  <div className="summary-icon purple">
                    <Archive size={18} />
                  </div>
                  <div>
                    <span>归档任务</span>
                    <strong>
                      {data.tasks.length}
                      <small> 个</small>
                    </strong>
                  </div>
                </div>
                <div className="summary-card">
                  <div className="summary-icon green">
                    <Play size={17} />
                  </div>
                  <div>
                    <span>正在运行</span>
                    <strong>
                      {enabledCount}
                      <small> 个</small>
                    </strong>
                  </div>
                </div>
                <div className="summary-card">
                  <div className="summary-icon amber">
                    <HardDrive size={18} />
                  </div>
                  <div>
                    <span>已创建归档</span>
                    <strong>
                      {data.history.length}
                      <small> 份</small>
                    </strong>
                  </div>
                </div>
                <div className="summary-card summary-note">
                  <div className="note-check">
                    <Check size={16} />
                  </div>
                  <div>
                    <b>自动验证归档</b>
                    <span>每份 ZIP 完成后都会检查完整性</span>
                  </div>
                </div>
              </section>

              <div className="section-head">
                <div>
                  <h2>任务列表</h2>
                  <span>管理你的存档归档计划</span>
                </div>
                <button className="text-button" onClick={() => void refresh()}>
                  <LoaderCircle size={15} className={loading ? "spin" : ""} />
                  刷新
                </button>
              </div>

              {data.tasks.length === 0 ? (
                <div className="empty-card">
                  <div className="empty-art">
                    <div className="empty-orbit orbit-one" />
                    <div className="empty-orbit orbit-two" />
                    <div className="empty-center">
                      <Gamepad2 size={29} />
                    </div>
                    <div className="empty-mini mini-one">
                      <Folder size={14} />
                    </div>
                    <div className="empty-mini mini-two">
                      <Archive size={13} />
                    </div>
                  </div>
                  <h3>准备好守护你的游戏进度了吗？</h3>
                  <p>创建第一个归档任务，选择存档文件夹和保存位置。</p>
                  <button
                    className="primary-button"
                    disabled={loading}
                    onClick={() => setDraft(blankDraft(data.archiveDefaults))}
                  >
                    <Plus size={17} />
                    创建第一个任务
                  </button>
                </div>
              ) : (
                <div className="task-list">
                  {data.tasks.map((task) => (
                    <article className="task-card" key={task.id}>
                      <div className="task-icon">
                        <Gamepad2 size={20} />
                      </div>
                      <div className="task-main">
                        <div className="task-title-line">
                          <h3>{task.name}</h3>
                          <span
                            className={`status-pill ${taskStatus(task, data.gameRunning[task.id]).tone}`}
                          >
                            <i />
                            {taskStatus(task, data.gameRunning[task.id]).label}
                          </span>
                          <span
                            className={`task-kind ${task.gameExe ? "process-kind" : "timer-kind"}`}
                          >
                            {task.gameExe ? (
                              <>
                                <Gamepad2 size={11} />
                                进程监视
                              </>
                            ) : (
                              <>
                                <Clock3 size={11} />
                                定时任务
                              </>
                            )}
                          </span>
                        </div>
                        <div className="task-path">
                          <Folder size={13} />
                          <span title={task.sourceDir}>
                            {task.sourceDir || "未指定源目录，仅归档指定文件"}
                          </span>
                          {task.sourceDir && (
                            <button
                              type="button"
                              className="path-open"
                              title="打开存档源目录"
                              aria-label="打开存档源目录"
                              onClick={() => void openFolder(task.sourceDir)}
                            >
                              <FolderOpen size={12} />
                            </button>
                          )}
                        </div>
                        <div className="task-path">
                          <Archive size={13} />
                          <span
                            title={
                              data.taskArchiveDirs[task.id] ??
                              effectiveSettings(task).archiveDir
                            }
                          >
                            {data.taskArchiveDirs[task.id] ??
                              effectiveSettings(task).archiveDir}
                          </span>
                          <button
                            type="button"
                            className="path-open"
                            title="打开该任务的归档文件夹"
                            aria-label="打开该任务的归档文件夹"
                            onClick={() => void openTaskArchive(task.id)}
                          >
                            <FolderOpen size={12} />
                          </button>
                        </div>
                        <div className="task-meta">
                          <span>
                            <Clock3 size={13} />每{" "}
                            {effectiveSettings(task).intervalValue}{" "}
                            {
                              intervalLabels[
                                effectiveSettings(task).intervalUnit
                              ]
                            }
                          </span>
                          <span>
                            <History size={13} />
                            最多 {effectiveSettings(task).retentionCount} 份
                            {effectiveSettings(task).retentionSizeMib > 0 &&
                              ` · ${effectiveSettings(task).retentionSizeMib} MiB`}
                            {effectiveSettings(task).retentionPolicy === "pause"
                              ? " · 达上限暂停"
                              : " · 达上限覆盖"}
                          </span>
                          {task.sourceFiles.length > 0 && (
                            <span title={task.sourceFiles.join("\n")}>
                              <File size={13} />
                              {task.sourceFiles.length} 个指定文件
                            </span>
                          )}
                          {task.followGlobal && (
                            <span>
                              {data.archivePresets.find(
                                (preset) => preset.id === task.presetId,
                              )?.name ?? "默认预设"}
                            </span>
                          )}
                          <span>上次归档 {formatDate(task.lastArchive)}</span>
                        </div>
                        {task.lastError && (
                          <div className="task-error">
                            最近失败：{task.lastError}
                          </div>
                        )}
                      </div>
                      <div className="task-actions">
                        <button
                          className="icon-button"
                          title="手动立即归档"
                          aria-label="手动立即归档"
                          disabled={busyId === task.id}
                          onClick={() => void archiveNow(task)}
                        >
                          {busyId === task.id ? (
                            <LoaderCircle size={17} className="spin" />
                          ) : (
                            <ArrowDownToLine size={17} />
                          )}
                        </button>
                        <button
                          className={`action-button ${task.enabled ? "pause-action" : "play-action"}`}
                          title={
                            task.gameExe
                              ? task.enabled
                                ? "暂停由游戏进程触发的自动归档"
                                : "启用由游戏进程触发的自动归档"
                              : task.enabled
                                ? "暂停定时归档"
                                : "启用定时归档"
                          }
                          onClick={() => void toggleTask(task)}
                        >
                          {task.enabled ? (
                            <>
                              <Pause size={14} />
                              {task.gameExe ? "暂停自动" : "暂停定时"}
                            </>
                          ) : (
                            <>
                              <Play size={14} />
                              {task.gameExe ? "启用自动" : "启用定时"}
                            </>
                          )}
                        </button>
                        <button
                          className="icon-button"
                          title="编辑任务"
                          onClick={() =>
                            setDraft({
                              id: task.id,
                              name: task.name,
                              sourceDir: task.sourceDir,
                              sourceFiles: task.sourceFiles,
                              archiveDir: task.archiveDir,
                              followGlobal: task.followGlobal,
                              presetId: task.presetId,
                              intervalValue: task.intervalValue,
                              intervalUnit: task.intervalUnit,
                              retentionCount: task.retentionCount,
                              retentionSizeMib: task.retentionSizeMib,
                              retentionPolicy: task.retentionPolicy,
                              gameExe: task.gameExe,
                              enabled: task.enabled,
                            })
                          }
                        >
                          <Settings2 size={17} />
                        </button>
                        <button
                          className="icon-button danger-icon"
                          title="删除任务"
                          onClick={() => {
                            if (
                              window.confirm(
                                `删除任务“${task.name}”？已生成的归档文件不会删除。`,
                              )
                            )
                              void run(() =>
                                invoke("delete_task", { id: task.id }),
                              );
                          }}
                        >
                          <Trash2 size={16} />
                        </button>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </>
          ) : activeSection === "history" && !historyTaskId ? (
            historyTasks.length === 0 ? (
              <div className="history-empty history-task-empty">
                <History size={24} />
                <span>完成的归档会按任务显示在这里</span>
              </div>
            ) : (
              <div className="history-task-list">
                {historyTasks.map(({ task, count, latest }) => (
                  <div className="history-task-card" key={task.id}>
                    <button
                      type="button"
                      className="history-task-main"
                      onClick={() => {
                        setHistoryTaskId(task.id);
                        setVisibleHistory(100);
                      }}
                    >
                      <span className="history-file-icon">
                        <Gamepad2 size={18} />
                      </span>
                      <span className="history-task-name">
                        <b>{task.name}</b>
                        <small>最近归档 {formatDate(latest ?? null)}</small>
                      </span>
                      <span className="history-task-count">{count} 条记录</span>
                      <ChevronRight size={17} />
                    </button>
                    <div className="history-task-shortcuts">
                      {task.sourceDir && (
                        <button
                          type="button"
                          className="path-open"
                          title="打开存档源目录"
                          aria-label="打开存档源目录"
                          onClick={() => void openFolder(task.sourceDir)}
                        >
                          <Folder size={13} />
                        </button>
                      )}
                      <button
                        type="button"
                        className="path-open"
                        title="打开该任务的归档文件夹"
                        aria-label="打开该任务的归档文件夹"
                        onClick={() => void openTaskArchive(task.id)}
                      >
                        <Archive size={13} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )
          ) : activeSection === "history" ? (
            <section className="history-panel">
              <div className="history-head">
                <div>
                  <h2>归档记录</h2>
                  <span>共 {selectedHistory.length} 条记录</span>
                </div>
                <button
                  className="danger-button"
                  disabled={selectedHistory.length === 0}
                  onClick={() => void clearHistory(historyTaskId ?? undefined)}
                >
                  <Trash2 size={15} />
                  清除此任务记录
                </button>
              </div>
              {selectedHistory.length === 0 ? (
                <div className="history-empty">
                  <History size={24} />
                  <span>这个任务目前没有归档记录</span>
                </div>
              ) : (
                selectedHistory.slice(0, visibleHistory).map((item) => (
                  <div className="history-row" key={item.id}>
                    <div className="history-file-icon">
                      <Archive size={18} />
                    </div>
                    <div className="history-info">
                      <b>{item.taskName}</b>
                      <span>{item.path}</span>
                    </div>
                    <div className="history-size">
                      {formatSize(item.sizeBytes)}
                    </div>
                    <div className="history-time">
                      {formatDate(item.createdAt)}
                    </div>
                    <button
                      className="icon-button"
                      title="打开归档文件"
                      onClick={() =>
                        void run(() => invoke("open_archive", { id: item.id }))
                      }
                    >
                      <FolderOpen size={16} />
                    </button>
                    <button
                      className="icon-button danger-icon"
                      title="删除归档记录"
                      aria-label="删除归档记录"
                      onClick={() => {
                        if (
                          window.confirm(
                            data.deleteArchiveFile
                              ? "删除这条记录和磁盘上的 ZIP 文件？此操作无法撤销。"
                              : "删除这条归档记录？磁盘上的 ZIP 文件会保留。",
                          )
                        ) {
                          void run(() =>
                            invoke("delete_archive_record", { id: item.id }),
                          );
                        }
                      }}
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                ))
              )}
              {selectedHistory.length > visibleHistory && (
                <button
                  className="text-button"
                  onClick={() => setVisibleHistory((count) => count + 100)}
                >
                  加载更多记录
                </button>
              )}
            </section>
          ) : (
            <div className="settings-page">
              <section className="settings-section settings-appearance">
                <div className="settings-section-heading">
                  <div>
                    <h2>界面缩放</h2>
                    <p>调整窗口内文字和控件的整体大小</p>
                  </div>
                  <output>{data.uiScalePercent}%</output>
                </div>
                <input
                  className="scale-slider"
                  type="range"
                  min={80}
                  max={125}
                  step={5}
                  value={data.uiScalePercent}
                  aria-label="界面缩放"
                  disabled={loading}
                  onChange={(event) =>
                    void changeUiScale(Number(event.target.value))
                  }
                />
                <div className="scale-range">
                  <span>80%</span>
                  <span>125%</span>
                </div>
              </section>
              <section className="settings-section settings-startup">
                <div>
                  <h2>开机自启</h2>
                  <p>登录 Windows 时在后台启动 GameSave Archiver</p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-label="开机自启"
                  aria-checked={data.autostart}
                  disabled={loading}
                  className={`autostart ${data.autostart ? "is-on" : ""}`}
                  onClick={() =>
                    void run(() =>
                      invoke("set_autostart", { enabled: !data.autostart }),
                    )
                  }
                >
                  <span className="switch" aria-hidden="true">
                    <i />
                  </span>
                  {data.autostart ? "已开启" : "已关闭"}
                </button>
              </section>
              <section className="settings-section settings-delete-records">
                <div className="settings-section-heading">
                  <div>
                    <h2>删除归档记录</h2>
                    <p>
                      {data.deleteArchiveFile
                        ? "删除记录时也会删除对应的 ZIP 文件。"
                        : "删除记录只会移除列表条目，ZIP 文件会保留。"}
                    </p>
                  </div>
                </div>
                <div className="field-label">
                  删除方式
                  <SelectMenu
                    label="删除方式"
                    value={data.deleteArchiveFile ? "file" : "record"}
                    disabled={loading}
                    options={[
                      { value: "record", label: "仅删除记录，保留 ZIP" },
                      { value: "file", label: "删除记录并删除 ZIP" },
                    ]}
                    onChange={(next) =>
                      void run(() =>
                        invoke("set_delete_archive_file", {
                          deleteFile: next === "file",
                        }),
                      )
                    }
                  />
                </div>
              </section>
              <form
                className="settings-section settings-defaults"
                onSubmit={(event) => void saveSettings(event)}
              >
                <div className="settings-section-heading">
                  <div>
                    <h2>归档预设</h2>
                    <p>为不同游戏设置并复用目录和保留规则</p>
                  </div>
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={() => {
                      selectPreset(crypto.randomUUID());
                      setSettings({ ...data.archiveDefaults });
                    }}
                  >
                    <Plus size={16} />
                    新建预设
                  </button>
                </div>
                <fieldset disabled={loading || savingSettings}>
                  <div className="field-label settings-preset-picker">
                    当前预设
                    <SelectMenu
                      label="当前预设"
                      value={presetId ?? ""}
                      options={[
                        { value: "", label: "默认预设" },
                        ...data.archivePresets.map((preset) => ({
                          value: preset.id,
                          label: preset.name,
                        })),
                        ...(presetId && !selectedPreset
                          ? [{ value: presetId, label: "新预设" }]
                          : []),
                      ]}
                      onChange={(next) => selectPreset(next || null)}
                    />
                  </div>
                  {presetId && (
                    <label className="field-label">
                      预设名称
                      <input
                        required
                        value={presetName}
                        onChange={(event) => {
                          setPresetName(event.target.value);
                          setSettingsSaved(false);
                        }}
                      />
                    </label>
                  )}
                  <label className="field-label">
                    归档目录
                    <div className="path-input">
                      <input
                        value={displayedSettings.archiveDir}
                        onChange={(event) =>
                          editSettings({ archiveDir: event.target.value })
                        }
                        placeholder="选择全局归档目录"
                      />
                      <button
                        type="button"
                        onClick={() => void chooseDefaultFolder()}
                      >
                        <FolderOpen size={16} />
                        浏览
                      </button>
                    </div>
                  </label>
                  <ArchiveLimitFields
                    value={displayedSettings}
                    onChange={editSettings}
                  />
                  <div className="modal-footer">
                    {settingsSaved && (
                      <span className="settings-feedback" role="status">
                        已保存
                      </span>
                    )}
                    <button type="submit" className="primary-button">
                      <Check size={16} />
                      保存预设
                    </button>
                  </div>
                </fieldset>
              </form>
              <section className="settings-section settings-about">
                <div className="settings-section-heading">
                  <div>
                    <h2>关于</h2>
                    <p>版本信息与项目仓库</p>
                  </div>
                </div>
                <div className="about-rows">
                  <div className="about-row">
                    <span>版本号</span>
                    <strong>{appVersion ? `v${appVersion}` : "未知"}</strong>
                  </div>
                  <div className="about-row">
                    <span>GitHub 仓库</span>
                    <button
                      type="button"
                      className="about-link"
                      onClick={() => void openUrl(repositoryUrl)}
                    >
                      Tangerinell/GameSaveArchiver
                      <ExternalLink size={13} />
                    </button>
                  </div>
                </div>
              </section>
            </div>
          )}

          <footer className="page-footer">
            <span>GameSave Archiver 会在后台持续运行</span>
            <span>任务配置保存在本机</span>
          </footer>
        </div>
      </main>

      {draft && (
        <div
          className="modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setDraft(null);
          }}
        >
          <form
            className="task-modal"
            onSubmit={(event) => void saveDraft(event)}
          >
            <div className="modal-heading">
              <div>
                <div className="modal-icon">
                  <Archive size={19} />
                </div>
                <h2>
                  {data.tasks.some((task) => task.id === draft.id)
                    ? "编辑归档任务"
                    : "新建归档任务"}
                </h2>
                <p>配置存档来源和自动归档方式</p>
              </div>
              <button
                type="button"
                className="close-modal"
                onClick={() => setDraft(null)}
              >
                <X size={18} />
              </button>
            </div>
            <label className="field-label">
              任务名称
              <input
                required
                autoFocus
                value={draft.name}
                onChange={(event) =>
                  setDraft({ ...draft, name: event.target.value })
                }
                placeholder="例如：艾尔登法环"
              />
            </label>
            <label className="field-label">
              存档源目录
              {draft.sourceFiles.length > 0 && (
                <span className="field-hint inline-hint">（可选）</span>
              )}
              <div className="path-input">
                <input
                  required={draft.sourceFiles.length === 0}
                  value={draft.sourceDir}
                  onChange={(event) =>
                    setDraft({ ...draft, sourceDir: event.target.value })
                  }
                  placeholder="选择游戏存档所在文件夹"
                />
                <button
                  type="button"
                  onClick={() => void chooseFolder("sourceDir")}
                >
                  <FolderOpen size={16} />
                  浏览
                </button>
              </div>
              <small className="field-hint">
                整个文件夹会被归档。也可以不选文件夹，只添加下方的个别文件。
              </small>
            </label>
            <div className="field-label source-files-field">
              指定归档文件（可选）
              <div className="source-files-head">
                <small className="field-hint">
                  可添加文件夹之外、或需要单独确认的个别文件。
                </small>
                <button
                  type="button"
                  className="secondary-button source-files-add"
                  onClick={() => void chooseSourceFiles()}
                >
                  <File size={14} />
                  选择文件
                </button>
              </div>
              {draft.sourceFiles.length > 0 && (
                <ul className="source-file-list">
                  {draft.sourceFiles.map((file) => (
                    <li key={file}>
                      <File size={13} />
                      <span title={file}>{file}</span>
                      <button
                        type="button"
                        className="source-file-remove"
                        title="移除这个文件"
                        aria-label={`移除 ${file}`}
                        onClick={() =>
                          setDraft({
                            ...draft,
                            sourceFiles: draft.sourceFiles.filter(
                              (selected) => selected !== file,
                            ),
                          })
                        }
                      >
                        <X size={13} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <label className="field-label follow-global">
              <input
                type="checkbox"
                checked={draft.followGlobal}
                onChange={(event) =>
                  setDraft({ ...draft, followGlobal: event.target.checked })
                }
              />
              跟随全局配置
            </label>
            {draft.followGlobal && (
              <div className="field-label">
                归档预设
                <SelectMenu
                  label="归档预设"
                  value={draft.presetId ?? ""}
                  options={[
                    { value: "", label: "默认预设" },
                    ...data.archivePresets.map((preset) => ({
                      value: preset.id,
                      label: preset.name,
                    })),
                  ]}
                  onChange={(next) =>
                    setDraft({ ...draft, presetId: next || null })
                  }
                />
              </div>
            )}
            {draft.followGlobal &&
              !effectiveSettings(draft).archiveDir.trim() && (
                <div className="inline-warning" role="status">
                  当前预设尚未设置归档目录。点击保存后会弹出目录选择框。
                </div>
              )}
            <fieldset
              className="task-archive-fields"
              disabled={draft.followGlobal}
            >
              <label className="field-label">
                归档保存目录
                <div className="path-input">
                  <input
                    required
                    value={effectiveSettings(draft).archiveDir}
                    onChange={(event) =>
                      setDraft({ ...draft, archiveDir: event.target.value })
                    }
                    placeholder="选择 ZIP 归档的保存位置"
                  />
                  <button
                    type="button"
                    onClick={() => void chooseFolder("archiveDir")}
                  >
                    <FolderOpen size={16} />
                    浏览
                  </button>
                </div>
              </label>
              <ArchiveLimitFields
                value={effectiveSettings(draft)}
                onChange={(changes) => setDraft({ ...draft, ...changes })}
              />
            </fieldset>
            <label className="field-label">
              跟随游戏启动（可选）
              <div className="path-input">
                <input
                  value={draft.gameExe ?? ""}
                  onChange={(event) =>
                    setDraft({ ...draft, gameExe: event.target.value || null })
                  }
                  placeholder="选择游戏 .exe，留空则按间隔归档"
                />
                <button type="button" onClick={() => void chooseGame()}>
                  <Gamepad2 size={16} />
                  选择程序
                </button>
              </div>
              <small className="field-hint">
                检测到游戏运行时开始归档，游戏退出后再保存一份。
              </small>
            </label>
            {taskError && (
              <div className="error-banner" role="alert">
                {taskError}
              </div>
            )}
            <div className="modal-footer">
              <button
                type="button"
                className="secondary-button"
                onClick={() => setDraft(null)}
              >
                取消
              </button>
              <button type="submit" className="primary-button">
                <Check size={16} />
                保存任务
              </button>
            </div>
          </form>
        </div>
      )}
      {showArchiveDirectoryPrompt && draft && (
        <div
          className="modal-backdrop archive-directory-backdrop"
          onMouseDown={(event) => {
            if (
              event.target === event.currentTarget &&
              !choosingArchiveDirectory
            ) {
              setShowArchiveDirectoryPrompt(false);
              setTaskError("");
            }
          }}
        >
          <section
            className="task-modal archive-directory-prompt"
            role="dialog"
            aria-modal="true"
            aria-labelledby="archive-directory-title"
          >
            <div className="modal-heading">
              <div>
                <div className="modal-icon">
                  <FolderOpen size={19} />
                </div>
                <h2 id="archive-directory-title">需要选择归档目录</h2>
                <p>当前预设没有归档目录。选择一个文件夹后即可保存任务。</p>
              </div>
              <button
                type="button"
                className="close-modal"
                disabled={choosingArchiveDirectory}
                aria-label="关闭"
                onClick={() => {
                  setShowArchiveDirectoryPrompt(false);
                  setTaskError("");
                }}
              >
                <X size={18} />
              </button>
            </div>
            {taskError && (
              <div className="error-banner" role="alert">
                {taskError}
              </div>
            )}
            <div className="modal-footer">
              <button
                type="button"
                className="secondary-button"
                disabled={choosingArchiveDirectory}
                onClick={() => {
                  setShowArchiveDirectoryPrompt(false);
                  setTaskError("");
                }}
              >
                返回任务
              </button>
              <button
                type="button"
                className="primary-button"
                disabled={choosingArchiveDirectory}
                onClick={() => void chooseArchiveDirectoryForTask()}
              >
                {choosingArchiveDirectory ? (
                  <LoaderCircle size={16} className="spin" />
                ) : (
                  <FolderOpen size={16} />
                )}
                选择目录
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

export default App;
