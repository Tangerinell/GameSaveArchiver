import { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { openPath } from "@tauri-apps/plugin-opener";
import {
  Archive,
  ArrowDownToLine,
  Check,
  Clock3,
  Folder,
  FolderOpen,
  Gamepad2,
  HardDrive,
  History,
  LoaderCircle,
  Pause,
  Play,
  Plus,
  Settings2,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import "./App.css";

type Task = {
  id: string;
  name: string;
  sourceDir: string;
  archiveDir: string;
  intervalMinutes: number;
  retentionCount: number;
  gameExe: string | null;
  enabled: boolean;
  lastArchive: string | null;
  lastError: string | null;
};

type RecordItem = {
  id: string;
  taskId: string;
  taskName: string;
  path: string;
  createdAt: string;
  sizeBytes: number;
};

type ViewState = { tasks: Task[]; history: RecordItem[]; autostart: boolean };
type Draft = Omit<Task, "lastArchive" | "lastError">;

const blankDraft = (): Draft => ({
  id: crypto.randomUUID(),
  name: "",
  sourceDir: "",
  archiveDir: "",
  intervalMinutes: 15,
  retentionCount: 30,
  gameExe: null,
  enabled: false,
});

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

function App() {
  const [data, setData] = useState<ViewState>({
    tasks: [],
    history: [],
    autostart: false,
  });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [activeSection, setActiveSection] = useState<"tasks" | "history">(
    "tasks",
  );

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

  const enabledCount = useMemo(
    () => data.tasks.filter((task) => task.enabled).length,
    [data.tasks],
  );

  async function run(action: () => Promise<unknown>) {
    setError("");
    try {
      await action();
      await refresh();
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

  async function saveDraft(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft) return;
    await run(async () => {
      await invoke("save_task", { task: draft });
      setDraft(null);
    });
  }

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

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">
            <Archive size={19} strokeWidth={2.2} />
          </div>
          <div>
            <strong>SaveBackup</strong>
            <span>GAME SAVE ARCHIVE</span>
          </div>
        </div>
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
          onClick={() => setActiveSection("history")}
        >
          <History size={17} />
          归档记录
        </button>
        <div className="sidebar-bottom">
          <div className="safe-card">
            <div className="safe-icon">
              <ShieldCheck size={17} />
            </div>
            <div>
              <b>本地保存</b>
              <span>归档文件仅保存在所选目录</span>
            </div>
          </div>
          <div className="version-line">
            <span className="online-dot" />
            后台服务正常
          </div>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <div className="breadcrumb">
            SaveBackup <span>/</span>{" "}
            {activeSection === "tasks" ? "归档任务" : "归档记录"}
          </div>
          <button
            className={`autostart ${data.autostart ? "is-on" : ""}`}
            onClick={() =>
              void run(() =>
                invoke("set_autostart", { enabled: !data.autostart }),
              )
            }
          >
            <span className="switch">
              <i />
            </span>
            开机自启
          </button>
        </header>

        <div className="content">
          <section className="page-heading">
            <div>
              <div className="eyebrow">
                <Sparkles size={13} />
                安全地保存每一次进度
              </div>
              <h1>{activeSection === "tasks" ? "你的游戏存档" : "归档记录"}</h1>
              <p>
                {activeSection === "tasks"
                  ? "自动归档游戏存档，重要进度随时可回溯。"
                  : "查看最近的归档文件，并快速打开保存位置。"}
              </p>
            </div>
            {activeSection === "tasks" && (
              <button
                className="primary-button"
                onClick={() => setDraft(blankDraft())}
              >
                <Plus size={17} />
                新建任务
              </button>
            )}
          </section>

          {error && (
            <div className="error-banner">
              <span>{error}</span>
              <button onClick={() => setError("")} aria-label="关闭">
                <X size={16} />
              </button>
            </div>
          )}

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
                    onClick={() => setDraft(blankDraft())}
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
                            className={`status-pill ${task.enabled ? "running" : "paused"}`}
                          >
                            <i />
                            {task.enabled
                              ? task.gameExe
                                ? "等待游戏触发"
                                : "定时运行"
                              : "已暂停"}
                          </span>
                        </div>
                        <div className="task-path">
                          <Folder size={13} />
                          <span title={task.sourceDir}>{task.sourceDir}</span>
                        </div>
                        <div className="task-meta">
                          <span>
                            <Clock3 size={13} />每 {task.intervalMinutes} 分钟
                          </span>
                          <span>
                            <History size={13} />
                            保留 {task.retentionCount} 份
                          </span>
                          {task.gameExe && (
                            <span>
                              <Gamepad2 size={13} />
                              跟随游戏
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
                          title="立即归档"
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
                          onClick={() => void toggleTask(task)}
                        >
                          {task.enabled ? (
                            <>
                              <Pause size={14} />
                              暂停
                            </>
                          ) : (
                            <>
                              <Play size={14} />
                              开始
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
                              archiveDir: task.archiveDir,
                              intervalMinutes: task.intervalMinutes,
                              retentionCount: task.retentionCount,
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
          ) : (
            <section className="history-panel">
              <div className="history-head">
                <div>
                  <h2>最近归档</h2>
                  <span>最多显示最近 100 份记录</span>
                </div>
                <button className="text-button" onClick={() => void refresh()}>
                  <LoaderCircle size={15} />
                  刷新
                </button>
              </div>
              {data.history.length === 0 ? (
                <div className="history-empty">
                  <History size={24} />
                  <span>完成的归档会显示在这里</span>
                </div>
              ) : (
                data.history.map((item) => (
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
                      onClick={() => void openPath(item.path)}
                    >
                      <FolderOpen size={16} />
                    </button>
                  </div>
                ))
              )}
            </section>
          )}

          <footer className="page-footer">
            <span>SaveBackup 会在后台持续运行</span>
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
              <div className="path-input">
                <input
                  required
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
            </label>
            <label className="field-label">
              归档保存目录
              <div className="path-input">
                <input
                  required
                  value={draft.archiveDir}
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
            <div className="form-columns">
              <label className="field-label">
                归档间隔（分钟）
                <input
                  type="number"
                  min={1}
                  max={10080}
                  required
                  value={draft.intervalMinutes}
                  onChange={(event) =>
                    setDraft({
                      ...draft,
                      intervalMinutes: Number(event.target.value),
                    })
                  }
                />
              </label>
              <label className="field-label">
                保留归档份数
                <input
                  type="number"
                  min={1}
                  max={10000}
                  required
                  value={draft.retentionCount}
                  onChange={(event) =>
                    setDraft({
                      ...draft,
                      retentionCount: Number(event.target.value),
                    })
                  }
                />
              </label>
            </div>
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
    </div>
  );
}

export default App;
