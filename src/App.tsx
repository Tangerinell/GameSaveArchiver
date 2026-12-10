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
  BellOff,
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
import { localeOf, translator, type Language, type Translate } from "./i18n";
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
  muteCountLimitWarnings: boolean;
  muteSizeLimitWarnings: boolean;
  lastArchive: string | null;
  lastError: string | null;
  limitWarning: LimitWarning | null;
  limitReached: boolean;
};

type RecordItem = {
  id: string;
  taskId: string;
  taskName: string;
  path: string;
  createdAt: string;
  sizeBytes: number;
  overwritten: boolean;
};

type DeleteHistoryResult = {
  removedRecords: number;
  deletedFiles: number;
  failedFiles: string[];
};

type ConfirmRequest = {
  title: string;
  message: string;
  confirmLabel: string;
  onConfirm: () => void;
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
  confirmRecordDelete: boolean;
  language: Language;
  gameRunning: Record<string, boolean>;
  taskArchiveDirs: Record<string, string>;
};
type Draft = Omit<
  Task,
  "lastArchive" | "lastError" | "limitWarning" | "limitReached"
>;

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
  muteCountLimitWarnings: false,
  muteSizeLimitWarnings: false,
});

const sectionTitles = {
  tasks: "归档任务",
  history: "归档记录",
  settings: "设置",
};

function taskStatus(task: Task, gameRunning: boolean | undefined, t: Translate) {
  if (!task.gameExe) {
    return {
      label: task.enabled ? t("定时归档已启用") : t("定时归档已暂停"),
      tone: task.enabled ? "running" : "paused",
    };
  }
  if (gameRunning === undefined) {
    return { label: t("正在检测游戏进程"), tone: "monitor-paused" };
  }
  if (!task.enabled) {
    return { label: t("自动监视已暂停"), tone: "monitor-paused" };
  }
  return gameRunning
    ? { label: t("自动监视已启用 · 游戏运行中"), tone: "monitor-active" }
    : {
        label: t("自动监视已启用 · 等待游戏启动"),
        tone: "monitor-waiting",
      };
}

function limitStatusLabel(task: Task, t: Translate) {
  if (!task.limitReached && !task.limitWarning) return "";
  const paused = task.limitWarning?.paused || !task.enabled;
  return paused
    ? t("已达归档上限，任务已暂停")
    : t("已达归档上限，正在覆盖早期存档");
}

function formatDate(value: string | null, language: Language) {
  if (!value) return language === "en" ? "No archives yet" : "尚无归档";
  return new Intl.DateTimeFormat(localeOf(language), {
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

function formatLimitProgress(warning: LimitWarning, t: Translate) {
  return warning.kind === "count"
    ? t("{current} / {limit} 份", {
        current: warning.current,
        limit: warning.limit,
      })
    : `${formatSize(warning.current)} / ${formatSize(warning.limit)}`;
}

function formatWarningMessage(warning: LimitWarning, t: Translate) {
  if (warning.kind === "count") {
    return warning.paused
      ? t("已达到归档份数上限（{limit} 份），任务已自动暂停。", {
          limit: warning.limit,
        })
      : t("已达到归档份数上限（{limit} 份），如不处理，最早期的存档将被覆盖。", {
          limit: warning.limit,
        });
  }
  return warning.paused
    ? t("已达到归档总大小上限（{limit} MiB），任务已自动暂停。", {
        limit: warning.limit / 1024 / 1024,
      })
    : t(
        "已达到归档总大小上限（{limit} MiB），如不处理，最早期的存档将被覆盖。",
        { limit: warning.limit / 1024 / 1024 },
      );
}

type SelectOption = { value: string; label: string };

function SelectMenu({
  value,
  options,
  onChange,
  disabled,
  label,
  placeholder,
}: {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
  label: string;
  placeholder?: string;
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
        <span>{selected?.label ?? placeholder ?? "请选择"}</span>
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
  t,
}: {
  value: ArchiveDefaults;
  onChange: (changes: Partial<ArchiveDefaults>) => void;
  t: Translate;
}) {
  return (
    <>
      <div className="form-columns">
        <label className="field-label">
          {t("归档间隔")}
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
          {t("间隔单位")}
          <SelectMenu
            label={t("间隔单位")}
            placeholder={t("请选择")}
            value={value.intervalUnit}
            options={Object.entries(intervalLabels).map(([option, label]) => ({
              value: option,
              label: t(label),
            }))}
            onChange={(next) =>
              onChange({ intervalUnit: next as IntervalUnit })
            }
          />
        </div>
      </div>
      <div className="form-columns">
        <label className="field-label">
          {t("保留归档份数")}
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
          {t("归档总大小上限（MiB）")}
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
          <small className="field-hint">{t("0 表示不限制总大小。")}</small>
        </label>
      </div>
      <div className="field-label">
        {t("达到上限后")}
        <SelectMenu
          label={t("达到上限后")}
          placeholder={t("请选择")}
          value={value.retentionPolicy}
          options={[
            { value: "overwrite", label: t("覆盖最早的归档并继续") },
            { value: "pause", label: t("强制暂停任务并提醒") },
          ]}
          onChange={(next) =>
            onChange({ retentionPolicy: next as RetentionPolicy })
          }
        />
        <small className="field-hint">
          {value.retentionPolicy === "pause"
            ? t(
                "达到份数或总大小上限时不再创建新归档，并暂停该任务，等待手动处理。",
              )
            : t(
                "达到份数或总大小上限时自动删除最早的归档，为新归档让出空间；达到上限时会发送提醒。",
              )}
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
    confirmRecordDelete: true,
    language: "zh-CN",
    gameRunning: {},
    taskArchiveDirs: {},
  });
  const t = useMemo(() => translator(data.language), [data.language]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [confirmRequest, setConfirmRequest] = useState<ConfirmRequest | null>(
    null,
  );
  useEffect(() => {
    if (!confirmRequest) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setConfirmRequest(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [confirmRequest]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [taskErrors, setTaskErrors] = useState<Record<string, string>>({});
  const [taskErrorNotice, setTaskErrorNotice] = useState<{
    taskId: string;
    taskName: string;
    message: string;
  } | null>(null);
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
    document.documentElement.lang = data.language;
  }, [data.language]);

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

  async function changeLanguage(language: Language) {
    if (language === data.language) return;
    setData((current) => ({ ...current, language }));
    try {
      await invoke("set_language", { language });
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
      title:
        field === "sourceDir"
          ? t("选择存档源目录")
          : t("选择归档保存目录"),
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
        title: t("选择默认归档目录"),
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
      title: t("选择游戏程序"),
      filters: [{ name: t("Windows 程序"), extensions: ["exe"] }],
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
        title: t("选择要额外归档的文件"),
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
        title: t("为当前任务选择归档目录"),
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
    setError("");
    setTaskErrorNotice(null);
    try {
      await invoke("archive_now", { id: task.id });
      setTaskErrors((current) => {
        const next = { ...current };
        delete next[task.id];
        return next;
      });
      await refresh();
    } catch (cause) {
      const message = String(cause);
      setTaskErrors((current) => ({
        ...current,
        [task.id]: message,
      }));
      setTaskErrorNotice({
        taskId: task.id,
        taskName: task.name,
        message,
      });
      await refresh();
    } finally {
      setBusyId(null);
    }
  }

  async function muteLimitWarning(taskId: string, kind: "count" | "size") {
    await run(() => invoke("mute_limit_warning", { id: taskId, kind }));
  }

  function clearHistory(taskId?: string) {
    const records = taskId
      ? data.history.filter((record) => record.taskId === taskId)
      : data.history;
    if (records.length === 0) return;
    const scope = taskId
      ? t("任务“{name}”", {
          name:
            data.tasks.find((task) => task.id === taskId)?.name ??
            records[0].taskName,
        })
      : t("所有任务");
    const action = data.deleteArchiveFile
      ? t("并删除对应的 ZIP 文件")
      : t("，保留 ZIP 文件");
    setConfirmRequest({
      title: t("清除归档记录"),
      message: t("清除{scope}的 {count} 条记录{action}？", {
        scope,
        count: records.length,
        action,
      }),
      confirmLabel: t("确认清除"),
      onConfirm: () => void performClearHistory(taskId),
    });
  }

  async function performClearHistory(taskId?: string) {
    setError("");
    try {
      const result = await invoke<DeleteHistoryResult>(
        "delete_archive_records",
        { taskId: taskId ?? null },
      );
      await refresh();
      if (result.failedFiles.length > 0) {
        setError(
          t(
            "已清除 {removed} 条记录，有 {failed} 个 ZIP 文件无法删除，相关记录已保留。",
            {
              removed: result.removedRecords,
              failed: result.failedFiles.length,
            },
          ),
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
        <nav className="sidebar-nav" aria-label={t("主菜单")}>
          <div className="nav-label">{t("工作区")}</div>
          <button
            className={`nav-item ${activeSection === "tasks" ? "selected" : ""}`}
            onClick={() => setActiveSection("tasks")}
          >
            <Folder size={17} />
            {t("归档任务")}
            <span className="nav-count">{data.tasks.length}</span>
          </button>
          <button
            className={`nav-item ${activeSection === "history" ? "selected" : ""}`}
            onClick={() => {
              setHistoryTaskId(null);
              setActiveSection("history");
            }}
          >
            <History size={17} />
            {t("归档记录")}
          </button>
        </nav>
        <div className="sidebar-bottom">
          <button
            className={`nav-item ${activeSection === "settings" ? "selected" : ""}`}
            onClick={() => setActiveSection("settings")}
          >
            <Settings2 size={17} />
            {t("设置")}
          </button>
          <div className="version-line">
            <span className="online-dot" />
            {appVersion
              ? t("v{version} · 后台服务正常", { version: appVersion })
              : t("后台服务正常")}
          </div>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <div className="breadcrumb">
            GameSave Archiver <span>/</span> {t(sectionTitles[activeSection])}
          </div>
          <div className="topbar-actions">
            <button className="theme-toggle" onClick={() => void toggleTheme()}>
              {data.theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
              {data.theme === "dark" ? t("浅色模式") : t("深色模式")}
            </button>
          </div>
        </header>

        <div className="content">
          <section className="page-heading">
            {activeSection === "settings" ? (
              <h1>{t("设置")}</h1>
            ) : (
              <div>
                <div className="eyebrow">
                  <Sparkles size={13} />
                  {t("安全地保存每一次进度")}
                </div>
                <h1>
                  {activeSection === "tasks"
                    ? t("你的游戏存档")
                    : activeSection === "history"
                      ? (selectedHistoryTask?.name ?? t("归档记录"))
                      : t("设置")}
                </h1>
                <p>
                  {activeSection === "tasks"
                    ? t("自动归档游戏存档，重要进度随时可回溯。")
                    : activeSection === "history" && selectedHistoryTask
                      ? t("共 {count} 条记录", {
                          count: selectedHistory.length,
                        })
                      : activeSection === "history"
                        ? t("先选择任务，再查看对应的归档记录。")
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
                {t("新建任务")}
              </button>
            )}
            {activeSection === "history" &&
              (historyTaskId ? (
                <button
                  className="secondary-button"
                  onClick={() => setHistoryTaskId(null)}
                >
                  <ArrowLeft size={15} />
                  {t("返回任务列表")}
                </button>
              ) : (
                <button
                  className="danger-button"
                  disabled={data.history.length === 0}
                  onClick={() => void clearHistory()}
                >
                  <Trash2 size={15} />
                  {t("清除全部")}
                </button>
              ))}
          </section>

          {error && (
            <div className="error-banner">
              <span>{error}</span>
              <button onClick={() => setError("")} aria-label={t("关闭")}>
                <X size={16} />
              </button>
            </div>
          )}

          {activeSection === "tasks" && taskErrorNotice && (
            <div className="error-banner task-error-banner" role="alert">
              <span>
                {t("任务“{name}”归档失败：{error}", {
                  name: taskErrorNotice.taskName,
                  error: taskErrorNotice.message,
                })}
              </span>
              <button
                onClick={() => setTaskErrorNotice(null)}
                aria-label={t("关闭")}
              >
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
                    {task.limitWarning
                      ? t("任务“{name}”：{message}", {
                          name: task.name,
                          message: formatWarningMessage(task.limitWarning, t),
                        })
                      : t("任务“{name}”", { name: task.name })}
                  </strong>
                  <span>
                    {t("当前进度")}{" "}
                    {task.limitWarning
                      ? formatLimitProgress(task.limitWarning, t)
                      : ""}
                    {t("。")}
                    {task.limitWarning?.paused
                      ? t(
                          "清理旧归档、调整上限，或在设置中改为“覆盖最早的归档并继续”后，可重新启用该任务。",
                        )
                      : t(
                          "任务仍在继续归档；如不处理，最早期的存档会被自动删除。清理旧归档或调高上限后，可继续保留更多存档。",
                        )}
                  </span>
                </div>
                <div className="limit-alert-actions">
                  <button
                    type="button"
                    className="limit-alert-mute"
                    onClick={() =>
                      task.limitWarning &&
                      void muteLimitWarning(task.id, task.limitWarning.kind)
                    }
                  >
                    {t("不再提醒")}
                  </button>
                  <button
                    type="button"
                    className="limit-alert-confirm"
                    onClick={() => void dismissLimitWarning(task.id)}
                  >
                    <Check size={15} />
                    {t("我已确认")}
                  </button>
                </div>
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
                    <span>{t("归档任务")}</span>
                    <strong>
                      {data.tasks.length}
                      <small> {t("个")}</small>
                    </strong>
                  </div>
                </div>
                <div className="summary-card">
                  <div className="summary-icon green">
                    <Play size={17} />
                  </div>
                  <div>
                    <span>{t("正在运行")}</span>
                    <strong>
                      {enabledCount}
                      <small> {t("个")}</small>
                    </strong>
                  </div>
                </div>
                <div className="summary-card">
                  <div className="summary-icon amber">
                    <HardDrive size={18} />
                  </div>
                  <div>
                    <span>{t("已创建归档")}</span>
                    <strong>
                      {data.history.length}
                      <small> {t("份")}</small>
                    </strong>
                  </div>
                </div>
                <div className="summary-card summary-note">
                  <div className="note-check">
                    <Check size={16} />
                  </div>
                  <div>
                    <b>{t("自动验证归档")}</b>
                    <span>{t("每份 ZIP 完成后都会检查完整性")}</span>
                  </div>
                </div>
              </section>

              <div className="section-head">
                <div>
                  <h2>{t("任务列表")}</h2>
                  <span>{t("管理你的存档归档计划")}</span>
                </div>
                <button className="text-button" onClick={() => void refresh()}>
                  <LoaderCircle size={15} className={loading ? "spin" : ""} />
                  {t("刷新")}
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
                  <h3>{t("准备好守护你的游戏进度了吗？")}</h3>
                  <p>{t("创建第一个归档任务，选择存档文件夹和保存位置。")}</p>
                  <button
                    className="primary-button"
                    disabled={loading}
                    onClick={() => setDraft(blankDraft(data.archiveDefaults))}
                  >
                    <Plus size={17} />
                    {t("创建第一个任务")}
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
                            className={`status-pill ${taskStatus(task, data.gameRunning[task.id], t).tone}`}
                          >
                            <i />
                            {taskStatus(task, data.gameRunning[task.id], t).label}
                          </span>
                          {(task.limitReached || task.limitWarning) && (
                            <span className="status-pill limit">
                              <i />
                              {limitStatusLabel(task, t)}
                            </span>
                          )}
                          <span
                            className={`task-kind ${task.gameExe ? "process-kind" : "timer-kind"}`}
                          >
                            {task.gameExe ? (
                              <>
                                <Gamepad2 size={11} />
                                {t("进程监视")}
                              </>
                            ) : (
                              <>
                                <Clock3 size={11} />
                                {t("定时任务")}
                              </>
                            )}
                          </span>
                        </div>
                        {task.sourceFiles.length > 0 && (
                          <div className="task-path">
                            <File size={13} />
                            <span title={task.sourceFiles.join("\n")}>
                              {t("{count} 个指定文件", {
                                count: task.sourceFiles.length,
                              })}
                            </span>
                          </div>
                        )}
                        <div className="task-path">
                          <Folder size={13} />
                          <span title={task.sourceDir}>
                            {task.sourceDir ||
                              t("未指定源目录，仅归档指定文件")}
                          </span>
                          {task.sourceDir && (
                            <button
                              type="button"
                              className="path-open"
                              title={t("打开存档源目录")}
                              aria-label={t("打开存档源目录")}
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
                            title={t("打开该任务的归档文件夹")}
                            aria-label={t("打开该任务的归档文件夹")}
                            onClick={() => void openTaskArchive(task.id)}
                          >
                            <FolderOpen size={12} />
                          </button>
                        </div>
                        <div className="task-meta">
                          <span>
                            <Clock3 size={13} />{" "}
                            {t("每 {value} {unit}", {
                              value: effectiveSettings(task).intervalValue,
                              unit: t(
                                intervalLabels[
                                  effectiveSettings(task).intervalUnit
                                ],
                              ),
                            })}
                          </span>
                          <span>
                            <History size={13} />
                            {t("最多 {count} 份", {
                              count: effectiveSettings(task).retentionCount,
                            })}
                            {effectiveSettings(task).retentionSizeMib > 0 &&
                              ` · ${effectiveSettings(task).retentionSizeMib} MiB`}
                            {effectiveSettings(task).retentionPolicy === "pause"
                              ? t(" · 达上限暂停")
                              : t(" · 达上限覆盖")}
                          </span>
                          {task.muteCountLimitWarnings && (
                            <span className="task-muted">
                              <BellOff size={13} />
                              {t("份数提醒已关闭")}
                            </span>
                          )}
                          {task.muteSizeLimitWarnings && (
                            <span className="task-muted">
                              <BellOff size={13} />
                              {t("容量提醒已关闭")}
                            </span>
                          )}
                          {task.followGlobal && (
                            <span>
                              {data.archivePresets.find(
                                (preset) => preset.id === task.presetId,
                              )?.name ?? t("默认预设")}
                            </span>
                          )}
                          <span>
                            {task.lastArchive
                              ? t("上次归档 {date}", {
                                  date: formatDate(
                                    task.lastArchive,
                                    data.language,
                                  ),
                                })
                              : t("尚无归档")}
                          </span>
                        </div>
                        {(taskErrors[task.id] || task.lastError) && (
                          <div className="task-error">
                            {t("最近失败：{error}", {
                              error: taskErrors[task.id] ?? task.lastError ?? "",
                            })}
                          </div>
                        )}
                      </div>
                      <div className="task-actions">
                        <button
                          className="icon-button"
                          title={t("手动立即归档")}
                          aria-label={t("手动立即归档")}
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
                                ? t("暂停由游戏进程触发的自动归档")
                                : t("启用由游戏进程触发的自动归档")
                              : task.enabled
                                ? t("暂停定时归档")
                                : t("启用定时归档")
                          }
                          onClick={() => void toggleTask(task)}
                        >
                          {task.enabled ? (
                            <>
                              <Pause size={14} />
                              {task.gameExe ? t("暂停自动") : t("暂停定时")}
                            </>
                          ) : (
                            <>
                              <Play size={14} />
                              {task.gameExe ? t("启用自动") : t("启用定时")}
                            </>
                          )}
                        </button>
                        <button
                          className="icon-button"
                          title={t("编辑任务")}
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
                              muteCountLimitWarnings:
                                task.muteCountLimitWarnings,
                              muteSizeLimitWarnings:
                                task.muteSizeLimitWarnings,
                            })
                          }
                        >
                          <Settings2 size={17} />
                        </button>
                        <button
                          className="icon-button danger-icon"
                          title={t("删除任务")}
                          onClick={() =>
                            setConfirmRequest({
                              title: t("删除任务"),
                              message: t(
                                "删除任务“{name}”？该任务的专属归档文件夹及其中所有 ZIP 文件也会被删除，此操作无法撤销。",
                                { name: task.name },
                              ),
                              confirmLabel: t("确认删除"),
                              onConfirm: () =>
                                void run(() =>
                                  invoke("delete_task", { id: task.id }),
                                ),
                            })
                          }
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
                <span>{t("完成的归档会按任务显示在这里")}</span>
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
                        <small>
                          {t("最近归档 {date}", {
                            date: formatDate(latest ?? null, data.language),
                          })}
                        </small>
                      </span>
                      <span className="history-task-count">
                        {t("{count} 条记录", { count })}
                      </span>
                      <ChevronRight size={17} />
                    </button>
                    <div className="history-task-shortcuts">
                      {task.sourceDir && (
                        <button
                          type="button"
                          className="path-open"
                          title={t("打开存档源目录")}
                          aria-label={t("打开存档源目录")}
                          onClick={() => void openFolder(task.sourceDir)}
                        >
                          <Folder size={13} />
                        </button>
                      )}
                      <button
                        type="button"
                        className="path-open"
                        title={t("打开该任务的归档文件夹")}
                        aria-label={t("打开该任务的归档文件夹")}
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
                  <h2>{t("归档记录")}</h2>
                  <span>
                    {t("共 {count} 条记录", {
                      count: selectedHistory.length,
                    })}
                  </span>
                </div>
                <button
                  className="danger-button"
                  disabled={selectedHistory.length === 0}
                  onClick={() => void clearHistory(historyTaskId ?? undefined)}
                >
                  <Trash2 size={15} />
                  {t("清除此任务记录")}
                </button>
              </div>
              {selectedHistory.length === 0 ? (
                <div className="history-empty">
                  <History size={24} />
                  <span>{t("这个任务目前没有归档记录")}</span>
                </div>
              ) : (
                selectedHistory.slice(0, visibleHistory).map((item) => (
                  <div className="history-row" key={item.id}>
                    <div className="history-file-icon">
                      <Archive size={18} />
                    </div>
                    <div className="history-info">
                      <div className="history-title">
                        <b>{item.taskName}</b>
                        {item.overwritten && (
                          <span
                            className="history-overwritten"
                            title={t(
                              "该归档文件已被后续归档覆盖，此记录仅保留历史信息。",
                            )}
                          >
                            {t("已被覆盖")}
                          </span>
                        )}
                      </div>
                      <span>{item.path}</span>
                    </div>
                    <div className="history-size">
                      {formatSize(item.sizeBytes)}
                    </div>
                    <div className="history-time">
                      {formatDate(item.createdAt, data.language)}
                    </div>
                    <button
                      className="icon-button"
                      title={t("打开归档文件")}
                      onClick={() =>
                        void run(() => invoke("open_archive", { id: item.id }))
                      }
                    >
                      <FolderOpen size={16} />
                    </button>
                    <button
                      className="icon-button danger-icon"
                      title={t("删除归档记录")}
                      aria-label={t("删除归档记录")}
                      onClick={() => {
                        const remove = () =>
                          void run(() =>
                            invoke("delete_archive_record", { id: item.id }),
                          );
                        if (!data.confirmRecordDelete) {
                          remove();
                          return;
                        }
                        setConfirmRequest({
                          title: t("删除归档记录"),
                          message: data.deleteArchiveFile
                            ? t(
                                "删除这条记录和磁盘上的 ZIP 文件？此操作无法撤销。",
                              )
                            : t(
                                "删除这条归档记录？磁盘上的 ZIP 文件会保留。",
                              ),
                          confirmLabel: t("确认删除"),
                          onConfirm: remove,
                        });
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
                  {t("加载更多记录")}
                </button>              )}
            </section>
          ) : (
            <div className="settings-page">
              <section className="settings-section settings-appearance">
                <div className="settings-section-heading">
                  <div>
                    <h2>{t("界面缩放")}</h2>
                    <p>{t("调整窗口内文字和控件的整体大小")}</p>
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
                  aria-label={t("界面缩放")}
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
              <section className="settings-section settings-language">
                <div className="settings-section-heading">
                  <div>
                    <h2>{t("语言")}</h2>
                    <p>{t("切换语言后立即生效")}</p>
                  </div>
                </div>
                <div className="field-label settings-language-picker">
                  {t("界面语言")}
                  <SelectMenu
                    label={t("界面语言")}
                    placeholder={t("请选择")}
                    value={data.language}
                    disabled={loading}
                    options={[
                      { value: "zh-CN", label: t("简体中文") },
                      { value: "en", label: t("English") },
                    ]}
                    onChange={(next) =>
                      void changeLanguage(next as Language)
                    }
                  />
                </div>
              </section>
              <section className="settings-section settings-startup">
                <div>
                  <h2>{t("开机自启")}</h2>
                  <p>{t("登录 Windows 时在后台启动 GameSave Archiver")}</p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-label={t("开机自启")}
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
                  {data.autostart ? t("已开启") : t("已关闭")}
                </button>
              </section>
              <section className="settings-section settings-delete-records">
                <div className="settings-section-heading">
                  <div>
                    <h2>{t("删除归档记录")}</h2>
                    <p>
                      {data.deleteArchiveFile
                        ? t("删除记录时也会删除对应的 ZIP 文件。")
                        : t("删除记录只会移除列表条目，ZIP 文件会保留。")}
                    </p>
                  </div>
                </div>
                <div className="field-label">
                  {t("删除方式")}
                  <SelectMenu
                    label={t("删除方式")}
                    placeholder={t("请选择")}
                    value={data.deleteArchiveFile ? "file" : "record"}
                    disabled={loading}
                    options={[
                      { value: "record", label: t("仅删除记录，保留 ZIP") },
                      { value: "file", label: t("删除记录并删除 ZIP") },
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
                <div className="settings-confirm-delete">
                  <label className="field-label follow-global">
                    <input
                      type="checkbox"
                      checked={data.confirmRecordDelete}
                      disabled={loading}
                      onChange={(event) =>
                        void run(() =>
                          invoke("set_confirm_record_delete", {
                            enabled: event.target.checked,
                          }),
                        )
                      }
                    />
                    {t("删除单条记录前显示确认提示")}
                  </label>
                  <small className="field-hint">
                    {t(
                      "仅对删除单条归档记录生效；清除全部记录和删除任务始终需要确认。",
                    )}
                  </small>
                </div>
              </section>
              <form
                className="settings-section settings-defaults"
                onSubmit={(event) => void saveSettings(event)}
              >
                <div className="settings-section-heading">
                  <div>
                    <h2>{t("归档预设")}</h2>
                    <p>{t("为不同游戏设置并复用目录和保留规则")}</p>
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
                    {t("新建预设")}
                  </button>
                </div>
                <fieldset disabled={loading || savingSettings}>
                  <div className="field-label settings-preset-picker">
                    {t("当前预设")}
                    <SelectMenu
                      label={t("当前预设")}
                      placeholder={t("请选择")}
                      value={presetId ?? ""}
                      options={[
                        { value: "", label: t("默认预设") },
                        ...data.archivePresets.map((preset) => ({
                          value: preset.id,
                          label: preset.name,
                        })),
                        ...(presetId && !selectedPreset
                          ? [{ value: presetId, label: t("新预设") }]
                          : []),
                      ]}
                      onChange={(next) => selectPreset(next || null)}
                    />
                  </div>
                  {presetId && (
                    <label className="field-label">
                      {t("预设名称")}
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
                    {t("归档目录")}
                    <div className="path-input">
                      <input
                        value={displayedSettings.archiveDir}
                        onChange={(event) =>
                          editSettings({ archiveDir: event.target.value })
                        }
                        placeholder={t("选择全局归档目录")}
                      />
                      {displayedSettings.archiveDir && (
                        <button
                          type="button"
                          className="path-clear"
                          title={t("清除路径")}
                          aria-label={t("清除路径")}
                          onClick={() => editSettings({ archiveDir: "" })}
                        >
                          <X size={14} />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void chooseDefaultFolder()}
                      >
                        <FolderOpen size={16} />
                        {t("浏览")}
                      </button>
                    </div>
                  </label>
                  <ArchiveLimitFields
                    value={displayedSettings}
                    onChange={editSettings}
                    t={t}
                  />
                  <div className="modal-footer">
                    {settingsSaved && (
                      <span className="settings-feedback" role="status">
                        {t("已保存")}
                      </span>
                    )}
                    <button type="submit" className="primary-button">
                      <Check size={16} />
                      {t("保存预设")}
                    </button>
                  </div>
                </fieldset>
              </form>
              <section className="settings-section settings-about">
                <div className="settings-section-heading">
                  <div>
                    <h2>{t("关于")}</h2>
                    <p>{t("版本信息与项目仓库")}</p>
                  </div>
                </div>
                <div className="about-rows">
                  <div className="about-row">
                    <span>{t("版本号")}</span>
                    <strong>
                      {appVersion ? `v${appVersion}` : t("未知")}
                    </strong>
                  </div>
                  <div className="about-row">
                    <span>GitHub</span>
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
            <span>{t("GameSave Archiver 会在后台持续运行")}</span>
            <span>{t("任务配置保存在本机")}</span>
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
                    ? t("编辑归档任务")
                    : t("新建归档任务")}
                </h2>
                <p>{t("配置存档来源和自动归档方式")}</p>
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
              {t("任务名称")}
              <input
                required
                autoFocus
                value={draft.name}
                onChange={(event) =>
                  setDraft({ ...draft, name: event.target.value })
                }
                placeholder={t("例如：艾尔登法环")}
              />
            </label>
            <label className="field-label">
              {t("存档源目录")}
              {draft.sourceFiles.length > 0 && (
                <span className="field-hint inline-hint">{t("（可选）")}</span>
              )}
              <div className="path-input">
                <input
                  required={draft.sourceFiles.length === 0}
                  value={draft.sourceDir}
                  onChange={(event) =>
                    setDraft({ ...draft, sourceDir: event.target.value })
                  }
                  placeholder={t("选择游戏存档所在文件夹")}
                />
                {draft.sourceDir && (
                  <button
                    type="button"
                    className="path-clear"
                    title={t("清除路径")}
                    aria-label={t("清除路径")}
                    onClick={() => setDraft({ ...draft, sourceDir: "" })}
                  >
                    <X size={14} />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void chooseFolder("sourceDir")}
                >
                  <FolderOpen size={16} />
                  {t("浏览")}
                </button>
              </div>
              <small className="field-hint">
                {t(
                  "整个文件夹会被归档。也可以不选文件夹，只添加下方的个别文件。",
                )}
              </small>
            </label>
            <div className="field-label source-files-field">
              {t("指定归档文件（可选）")}
              <div className="source-files-head">
                <small className="field-hint">
                  {t("可添加文件夹之外、或需要单独确认的个别文件。")}
                </small>
                <button
                  type="button"
                  className="secondary-button source-files-add"
                  onClick={() => void chooseSourceFiles()}
                >
                  <File size={14} />
                  {t("选择文件")}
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
                        title={t("移除这个文件")}
                        aria-label={t("移除 {file}", { file })}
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
              {t("跟随全局配置")}
            </label>
            {draft.followGlobal && (
              <div className="field-label">
                {t("归档预设")}
                <SelectMenu
                  label={t("归档预设")}
                  placeholder={t("请选择")}
                  value={draft.presetId ?? ""}
                  options={[
                    { value: "", label: t("默认预设") },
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
                  {t(
                    "当前预设尚未设置归档目录。点击保存后会弹出目录选择框。",
                  )}
                </div>
              )}
            <fieldset
              className="task-archive-fields"
              disabled={draft.followGlobal}
            >
              <label className="field-label">
                {t("归档保存目录")}
                <div className="path-input">
                  <input
                    required
                    value={effectiveSettings(draft).archiveDir}
                    onChange={(event) =>
                      setDraft({ ...draft, archiveDir: event.target.value })
                    }
                    placeholder={t("选择 ZIP 归档的保存位置")}
                  />
                  {effectiveSettings(draft).archiveDir && (
                    <button
                      type="button"
                      className="path-clear"
                      title={t("清除路径")}
                      aria-label={t("清除路径")}
                      onClick={() =>
                        setDraft({ ...draft, archiveDir: "" })
                      }
                    >
                      <X size={14} />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void chooseFolder("archiveDir")}
                  >
                    <FolderOpen size={16} />
                    {t("浏览")}
                  </button>
                </div>
              </label>
              <ArchiveLimitFields
                value={effectiveSettings(draft)}
                onChange={(changes) => setDraft({ ...draft, ...changes })}
                t={t}
              />
            </fieldset>
            <label className="field-label follow-global">
              <input
                type="checkbox"
                checked={!draft.muteCountLimitWarnings}
                onChange={(event) =>
                  setDraft({
                    ...draft,
                    muteCountLimitWarnings: !event.target.checked,
                  })
                }
              />
              {t("份数达到上限时提醒")}
            </label>
            <label className="field-label follow-global">
              <input
                type="checkbox"
                checked={!draft.muteSizeLimitWarnings}
                onChange={(event) =>
                  setDraft({
                    ...draft,
                    muteSizeLimitWarnings: !event.target.checked,
                  })
                }
              />
              {t("容量达到上限时提醒")}
            </label>
            <label className="field-label">
              {t("跟随游戏启动（可选）")}
              <div className="path-input">
                <input
                  value={draft.gameExe ?? ""}
                  onChange={(event) =>
                    setDraft({ ...draft, gameExe: event.target.value || null })
                  }
                  placeholder={t("选择游戏 .exe，留空则按间隔归档")}
                />
                {draft.gameExe && (
                  <button
                    type="button"
                    className="path-clear"
                    title={t("清除路径")}
                    aria-label={t("清除路径")}
                    onClick={() => setDraft({ ...draft, gameExe: null })}
                  >
                    <X size={14} />
                  </button>
                )}
                <button type="button" onClick={() => void chooseGame()}>
                  <Gamepad2 size={16} />
                  {t("选择程序")}
                </button>
              </div>
              <small className="field-hint">
                {t("检测到游戏运行时开始归档，游戏退出后再保存一份。")}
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
                {t("取消")}
              </button>
              <button type="submit" className="primary-button">
                <Check size={16} />
                {t("保存任务")}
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
                <h2 id="archive-directory-title">
                  {t("需要选择归档目录")}
                </h2>
                <p>{t("当前预设没有归档目录。选择一个文件夹后即可保存任务。")}</p>
              </div>
              <button
                type="button"
                className="close-modal"
                disabled={choosingArchiveDirectory}
                aria-label={t("关闭")}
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
                {t("返回任务")}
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
                {t("选择目录")}
              </button>
            </div>
          </section>
        </div>
      )}
      {confirmRequest && (
        <div
          className="modal-backdrop confirm-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setConfirmRequest(null);
          }}
        >
          <section
            className="task-modal confirm-modal"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="confirm-dialog-title"
            aria-describedby="confirm-dialog-message"
          >
            <div className="modal-heading">
              <div>
                <div className="modal-icon modal-icon-danger">
                  <Trash2 size={19} />
                </div>
                <h2 id="confirm-dialog-title">{confirmRequest.title}</h2>
                <p id="confirm-dialog-message">{confirmRequest.message}</p>
              </div>
              <button
                type="button"
                className="close-modal"
                aria-label={t("关闭")}
                onClick={() => setConfirmRequest(null)}
              >
                <X size={18} />
              </button>
            </div>
            <div className="modal-footer">
              <button
                type="button"
                className="secondary-button"
                onClick={() => setConfirmRequest(null)}
              >
                {t("取消")}
              </button>
              <button
                type="button"
                className="danger-button"
                autoFocus
                onClick={() => {
                  const { onConfirm } = confirmRequest;
                  setConfirmRequest(null);
                  onConfirm();
                }}
              >
                <Trash2 size={15} />
                {confirmRequest.confirmLabel}
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

export default App;
