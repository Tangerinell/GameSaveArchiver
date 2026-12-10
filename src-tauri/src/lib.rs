use std::{
    collections::{HashMap, HashSet},
    fs::{self, File},
    io::{Read, Seek, Write},
    path::{Path, PathBuf},
    sync::{
        Mutex,
        atomic::{AtomicU8, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

use chrono::{DateTime, Datelike, Local, Timelike, Utc};
use serde::{Deserialize, Serialize};
use sysinfo::{ProcessesToUpdate, System};
use tauri::{
    AppHandle, Manager, State, WindowEvent,
    menu::{Menu, MenuItem},
    tray::{MouseButton, TrayIconBuilder, TrayIconEvent},
};
use tauri_plugin_autostart::ManagerExt as AutostartManagerExt;
use tauri_plugin_opener::OpenerExt;
use tempfile::NamedTempFile;
use uuid::Uuid;
use walkdir::WalkDir;
use zip::{CompressionMethod, ZipArchive, ZipWriter, write::SimpleFileOptions};

const TASK_MARKER: &str = ".gamesave-task";
const LEGACY_TASK_MARKER: &str = ".savebackup-task";

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
enum Language {
    #[default]
    #[serde(rename = "zh-CN")]
    ZhCn,
    #[serde(rename = "en")]
    En,
}

static LANGUAGE: AtomicU8 = AtomicU8::new(0);

fn language() -> Language {
    if LANGUAGE.load(Ordering::Relaxed) == 1 {
        Language::En
    } else {
        Language::ZhCn
    }
}

fn set_language_value(language: Language) {
    LANGUAGE.store(
        if language == Language::En { 1 } else { 0 },
        Ordering::Relaxed,
    );
}

fn detect_system_language() -> Language {
    match sys_locale::get_locale() {
        Some(locale) if locale.to_ascii_lowercase().starts_with("zh") => Language::ZhCn,
        Some(_) => Language::En,
        None => Language::ZhCn,
    }
}

macro_rules! msg {
    ($zh:expr, $en:expr $(, $args:expr)* $(,)?) => {
        if language() == Language::En {
            format!($en $(, $args)*)
        } else {
            format!($zh $(, $args)*)
        }
    };
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum RetentionPolicy {
    /// Remove the oldest managed archives until both limits are satisfied.
    #[default]
    Overwrite,
    /// Stop archiving and wait for the user when a limit is reached.
    Pause,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum LimitKind {
    Count,
    Size,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LimitWarning {
    kind: LimitKind,
    current: u64,
    limit: u64,
    /// True when the task stopped archiving instead of overwriting old archives.
    #[serde(default)]
    paused: bool,
    message: String,
    created_at: DateTime<Utc>,
}

impl LimitWarning {
    fn count(task: &ArchiveTask, current: usize, paused: bool) -> Self {
        let limit = u64::from(task.retention_count);
        Self {
            kind: LimitKind::Count,
            current: current as u64,
            limit,
            paused,
            message: if paused {
                msg!(
                    "已达到归档份数上限（{limit} 份），任务已自动暂停。",
                    "Archive count limit reached ({limit} archives). The task was paused automatically."
                )
            } else {
                msg!(
                    "已达到归档份数上限（{limit} 份），如不处理，最早期的存档将被覆盖。",
                    "Archive count limit reached ({limit} archives). Older archives will be overwritten if no action is taken."
                )
            },
            created_at: Utc::now(),
        }
    }

    fn size(task: &ArchiveTask, current: u64, paused: bool) -> Self {
        let limit = task.retention_bytes();
        Self {
            kind: LimitKind::Size,
            current,
            limit,
            paused,
            message: if paused {
                msg!(
                    "已达到归档总大小上限（{} MiB），任务已自动暂停。",
                    "Archive size limit reached ({} MiB). The task was paused automatically.",
                    task.retention_size_mib
                )
            } else {
                msg!(
                    "已达到归档总大小上限（{} MiB），如不处理，最早期的存档将被覆盖。",
                    "Archive size limit reached ({} MiB). Older archives will be overwritten if no action is taken.",
                    task.retention_size_mib
                )
            },
            created_at: Utc::now(),
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ArchiveTask {
    id: String,
    name: String,
    source_dir: String,
    #[serde(default)]
    source_files: Vec<String>,
    archive_dir: String,
    #[serde(default)]
    follow_global: bool,
    #[serde(default)]
    preset_id: Option<String>,
    #[serde(alias = "intervalMinutes")]
    interval_value: u32,
    #[serde(default)]
    interval_unit: IntervalUnit,
    retention_count: u32,
    #[serde(default)]
    retention_size_mib: u32,
    #[serde(default)]
    retention_policy: RetentionPolicy,
    game_exe: Option<String>,
    enabled: bool,
    #[serde(default)]
    mute_count_limit_warnings: bool,
    #[serde(default)]
    mute_size_limit_warnings: bool,
    #[serde(default)]
    last_archive: Option<DateTime<Utc>>,
    #[serde(default)]
    last_error: Option<String>,
    #[serde(default)]
    limit_warning: Option<LimitWarning>,
    /// The task is currently at a retention limit and will overwrite archives.
    #[serde(default)]
    limit_reached: bool,
}

#[derive(Clone, Copy, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum IntervalUnit {
    Seconds,
    #[default]
    Minutes,
    Hours,
}

impl ArchiveTask {
    fn with_defaults(mut self, data: &AppData) -> Self {
        if self.follow_global {
            let defaults = self
                .preset_id
                .as_ref()
                .and_then(|id| data.archive_presets.iter().find(|preset| &preset.id == id))
                .map_or(&data.archive_defaults, |preset| &preset.defaults);
            self.archive_dir.clone_from(&defaults.archive_dir);
            self.interval_value = defaults.interval_value;
            self.interval_unit = defaults.interval_unit;
            self.retention_count = defaults.retention_count;
            self.retention_size_mib = defaults.retention_size_mib;
            self.retention_policy = defaults.retention_policy;
        }
        self
    }

    fn interval(&self) -> Duration {
        let seconds_per_unit = match self.interval_unit {
            IntervalUnit::Seconds => 1,
            IntervalUnit::Minutes => 60,
            IntervalUnit::Hours => 3600,
        };
        Duration::from_secs(u64::from(self.interval_value) * seconds_per_unit)
    }

    fn retention_bytes(&self) -> u64 {
        u64::from(self.retention_size_mib) * 1024 * 1024
    }

    fn mutes_limit_warning(&self, kind: LimitKind) -> bool {
        match kind {
            LimitKind::Count => self.mute_count_limit_warnings,
            LimitKind::Size => self.mute_size_limit_warnings,
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ArchiveRecord {
    id: String,
    task_id: String,
    task_name: String,
    path: String,
    created_at: DateTime<Utc>,
    size_bytes: u64,
    /// The ZIP was deleted by retention cleanup after this record was created.
    #[serde(default)]
    overwritten: bool,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AppData {
    tasks: Vec<ArchiveTask>,
    history: Vec<ArchiveRecord>,
    #[serde(default)]
    theme: Theme,
    #[serde(default)]
    archive_defaults: ArchiveDefaults,
    #[serde(default)]
    archive_presets: Vec<ArchivePreset>,
    #[serde(default = "default_ui_scale")]
    ui_scale_percent: u16,
    #[serde(default)]
    delete_archive_file: bool,
    #[serde(default = "default_confirm_record_delete")]
    confirm_record_delete: bool,
    #[serde(default)]
    language: Language,
}

impl Default for AppData {
    fn default() -> Self {
        Self {
            tasks: Vec::new(),
            history: Vec::new(),
            theme: Theme::default(),
            archive_defaults: ArchiveDefaults::default(),
            archive_presets: Vec::new(),
            ui_scale_percent: default_ui_scale(),
            delete_archive_file: false,
            confirm_record_delete: default_confirm_record_delete(),
            language: Language::default(),
        }
    }
}

fn default_ui_scale() -> u16 {
    100
}

fn default_confirm_record_delete() -> bool {
    true
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ArchivePreset {
    id: String,
    name: String,
    defaults: ArchiveDefaults,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ArchiveDefaults {
    archive_dir: String,
    interval_value: u32,
    interval_unit: IntervalUnit,
    retention_count: u32,
    retention_size_mib: u32,
    #[serde(default)]
    retention_policy: RetentionPolicy,
}

impl Default for ArchiveDefaults {
    fn default() -> Self {
        Self {
            archive_dir: String::new(),
            interval_value: 15,
            interval_unit: IntervalUnit::Minutes,
            retention_count: 30,
            retention_size_mib: 0,
            retention_policy: RetentionPolicy::Overwrite,
        }
    }
}

#[derive(Clone, Copy, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Theme {
    #[default]
    Light,
    Dark,
}

struct AppState {
    file: PathBuf,
    data: Mutex<AppData>,
    busy: Mutex<HashSet<String>>,
    game_running: Mutex<HashMap<String, bool>>,
}

impl AppState {
    fn save(&self) -> Result<(), String> {
        let data = self
            .data
            .lock()
            .map_err(|_| msg!("配置锁定失败", "Configuration lock failed"))?;
        self.write_data(&data)
    }

    fn write_data(&self, data: &AppData) -> Result<(), String> {
        let bytes = serde_json::to_vec_pretty(data).map_err(|e| e.to_string())?;
        let parent = self
            .file
            .parent()
            .ok_or_else(|| msg!("配置目录无效", "Invalid configuration directory"))?;
        fs::create_dir_all(parent)
            .map_err(|e| msg!("无法创建配置目录：{e}", "Cannot create configuration directory: {e}"))?;
        let mut temp = NamedTempFile::new_in(parent)
            .map_err(|e| msg!("无法写入配置：{e}", "Cannot write configuration: {e}"))?;
        temp.write_all(&bytes)
            .map_err(|e| msg!("无法写入配置：{e}", "Cannot write configuration: {e}"))?;
        temp.persist(&self.file)
            .map_err(|e| msg!("无法保存配置：{}", "Cannot save configuration: {}", e.error))?;
        Ok(())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ViewState {
    tasks: Vec<ArchiveTask>,
    history: Vec<ArchiveRecord>,
    autostart: bool,
    theme: Theme,
    archive_defaults: ArchiveDefaults,
    archive_presets: Vec<ArchivePreset>,
    ui_scale_percent: u16,
    delete_archive_file: bool,
    confirm_record_delete: bool,
    language: Language,
    game_running: HashMap<String, bool>,
    task_archive_dirs: HashMap<String, String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DeleteHistoryResult {
    removed_records: usize,
    deleted_files: usize,
    failed_files: Vec<String>,
}

fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

#[tauri::command]
fn show_window(app: AppHandle) {
    // A login launch passes `--hidden` and must stay in the notification area.
    if std::env::args().any(|arg| arg == "--hidden") {
        return;
    }
    show_main_window(&app);
}

#[tauri::command]
fn get_state(app: AppHandle, state: State<'_, AppState>) -> Result<ViewState, String> {
    let data = state
        .data
        .lock()
        .map_err(|_| msg!("配置锁定失败", "Configuration lock failed"))?;
    let game_running = state
        .game_running
        .lock()
        .map_err(|_| msg!("进程状态锁定失败", "Process state lock failed"))?
        .clone();
    let autostart = app.autolaunch().is_enabled().unwrap_or(false);
    let task_archive_dirs = data
        .tasks
        .iter()
        .map(|task| {
            let resolved = task.clone().with_defaults(&data);
            let directory = if resolved.archive_dir.trim().is_empty() {
                String::new()
            } else {
                resolve_task_archive_dir(Path::new(&resolved.archive_dir), &resolved)
                    .to_string_lossy()
                    .into_owned()
            };
            (task.id.clone(), directory)
        })
        .collect();
    Ok(ViewState {
        tasks: data.tasks.clone(),
        history: data.history.clone(),
        autostart,
        theme: data.theme,
        archive_defaults: data.archive_defaults.clone(),
        archive_presets: data.archive_presets.clone(),
        ui_scale_percent: data.ui_scale_percent,
        delete_archive_file: data.delete_archive_file,
        confirm_record_delete: data.confirm_record_delete,
        language: data.language,
        game_running,
        task_archive_dirs,
    })
}

#[tauri::command]
fn set_ui_scale(scale: u16, state: State<'_, AppState>) -> Result<(), String> {
    if !(80..=125).contains(&scale) || scale % 5 != 0 {
        return Err(msg!(
            "缩放比例须为 80% 到 125%，每次调整 5%",
            "Scale must be between 80% and 125% in steps of 5%"
        ));
    }
    let mut data = state
        .data
        .lock()
        .map_err(|_| msg!("配置锁定失败", "Configuration lock failed"))?;
    let previous = std::mem::replace(&mut data.ui_scale_percent, scale);
    if let Err(error) = state.write_data(&data) {
        data.ui_scale_percent = previous;
        return Err(error);
    }
    Ok(())
}

#[tauri::command]
fn set_delete_archive_file(delete_file: bool, state: State<'_, AppState>) -> Result<(), String> {
    let mut data = state
        .data
        .lock()
        .map_err(|_| msg!("配置锁定失败", "Configuration lock failed"))?;
    let previous = std::mem::replace(&mut data.delete_archive_file, delete_file);
    if let Err(error) = state.write_data(&data) {
        data.delete_archive_file = previous;
        return Err(error);
    }
    Ok(())
}

#[tauri::command]
fn set_confirm_record_delete(enabled: bool, state: State<'_, AppState>) -> Result<(), String> {
    let mut data = state
        .data
        .lock()
        .map_err(|_| msg!("配置锁定失败", "Configuration lock failed"))?;
    let previous = std::mem::replace(&mut data.confirm_record_delete, enabled);
    if let Err(error) = state.write_data(&data) {
        data.confirm_record_delete = previous;
        return Err(error);
    }
    Ok(())
}

#[tauri::command]
fn set_archive_defaults(
    defaults: ArchiveDefaults,
    preset_id: Option<String>,
    name: Option<String>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    validate_archive_limits(defaults.interval_value, defaults.retention_count)?;
    if !defaults.archive_dir.trim().is_empty() && !Path::new(&defaults.archive_dir).is_absolute() {
        return Err(msg!(
            "默认归档目录须为绝对路径",
            "The default archive directory must be an absolute path"
        ));
    }
    let mut data = state
        .data
        .lock()
        .map_err(|_| msg!("配置锁定失败", "Configuration lock failed"))?;
    let previous_dir = match preset_id.as_ref() {
        Some(id) => data
            .archive_presets
            .iter()
            .find(|preset| &preset.id == id)
            .map(|preset| preset.defaults.archive_dir.as_str()),
        None => Some(data.archive_defaults.archive_dir.as_str()),
    };
    if previous_dir != Some(defaults.archive_dir.as_str()) {
        for task in data
            .tasks
            .iter()
            .filter(|task| task.follow_global && task.preset_id == preset_id)
        {
            let source = task.source_dir.trim();
            archive_paths((!source.is_empty()).then_some(source), &defaults.archive_dir)
                .map_err(|error| msg!("任务“{}”：{error}", "Task \"{}\": {error}", task.name))?;
        }
    }
    if let Some(id) = preset_id {
        let name = name.as_deref().unwrap_or_default().trim();
        if name.is_empty() {
            return Err(msg!("请填写预设名称", "Please enter a preset name"));
        }
        if data
            .archive_presets
            .iter()
            .any(|preset| preset.id != id && preset.name == name)
        {
            return Err(msg!("已有同名预设", "A preset with this name already exists"));
        }
        let previous = data.archive_presets.clone();
        let preset = ArchivePreset {
            id: id.clone(),
            name: name.into(),
            defaults,
        };
        if let Some(existing) = data
            .archive_presets
            .iter_mut()
            .find(|preset| preset.id == id)
        {
            *existing = preset;
        } else {
            data.archive_presets.push(preset);
        }
        if let Err(error) = state.write_data(&data) {
            data.archive_presets = previous;
            return Err(error);
        }
        return Ok(());
    }
    let previous = std::mem::replace(&mut data.archive_defaults, defaults);
    if let Err(error) = state.write_data(&data) {
        data.archive_defaults = previous;
        return Err(error);
    }
    Ok(())
}

fn validate_archive_limits(interval: u32, retention: u32) -> Result<(), String> {
    if interval == 0 {
        return Err(msg!(
            "归档间隔至少为 1 个所选单位",
            "The archive interval must be at least 1 of the selected unit"
        ));
    }
    if retention == 0 {
        return Err(msg!("至少保留 1 份归档", "Keep at least 1 archive"));
    }
    Ok(())
}

#[tauri::command]
fn set_theme(theme: Theme, state: State<'_, AppState>) -> Result<(), String> {
    let mut data = state
        .data
        .lock()
        .map_err(|_| msg!("配置锁定失败", "Configuration lock failed"))?;
    data.theme = theme;
    drop(data);
    state.save()
}

fn save_task_inner(
    mut task: ArchiveTask,
    picked_archive_dir: Option<String>,
    state: &AppState,
) -> Result<(), String> {
    if task.name.trim().is_empty() {
        return Err(msg!("请填写任务名称", "Please enter a task name"));
    }
    if task.source_dir.trim().is_empty() && task.source_files.is_empty() {
        return Err(msg!(
            "请选择存档源目录，或至少添加一个归档文件",
            "Choose a save source folder or add at least one file"
        ));
    }
    for file in &task.source_files {
        if !Path::new(file).is_file() {
            return Err(msg!(
                "归档文件不存在或无法访问：{file}",
                "Archive file does not exist or cannot be accessed: {file}"
            ));
        }
    }
    if let Some(game_exe) = &task.game_exe {
        if !game_exe.is_empty() && !Path::new(game_exe).is_file() {
            return Err(msg!("游戏程序路径无效", "Invalid game executable path"));
        }
    }

    let mut data = state
        .data
        .lock()
        .map_err(|_| msg!("配置锁定失败", "Configuration lock failed"))?;
    let mut updated = data.clone();
    if let Some(directory) = picked_archive_dir {
        if !task.follow_global || !Path::new(&directory).is_absolute() {
            return Err(msg!(
                "选择的归档目录无效",
                "The selected archive directory is invalid"
            ));
        }
        match task.preset_id.as_deref() {
            Some(id) => {
                let preset = updated
                    .archive_presets
                    .iter_mut()
                    .find(|preset| preset.id == id)
                    .ok_or_else(|| {
                        msg!(
                            "找不到所选归档预设",
                            "The selected archive preset was not found"
                        )
                    })?;
                preset.defaults.archive_dir.clone_from(&directory);
            }
            None => updated.archive_defaults.archive_dir.clone_from(&directory),
        }
        task.archive_dir = directory;
    }
    if task.follow_global
        && task.preset_id.as_ref().is_some_and(|id| {
            !updated
                .archive_presets
                .iter()
                .any(|preset| &preset.id == id)
        })
    {
        return Err(msg!(
            "找不到所选预设",
            "The selected preset was not found"
        ));
    }
    let effective = task.clone().with_defaults(&updated);
    validate_archive_limits(effective.interval_value, effective.retention_count)?;
    let source = effective.source_dir.trim();
    archive_paths(
        (!source.is_empty()).then_some(source),
        &effective.archive_dir,
    )?;
    if let Some(existing) = updated
        .tasks
        .iter_mut()
        .find(|existing| existing.id == task.id)
    {
        task.last_archive = existing.last_archive;
        task.last_error.clone_from(&existing.last_error);
        task.limit_warning.clone_from(&existing.limit_warning);
        task.limit_reached = existing.limit_reached;
        if task
            .limit_warning
            .as_ref()
            .is_some_and(|warning| task.mutes_limit_warning(warning.kind))
        {
            task.limit_warning = None;
        }
        *existing = task;
    } else {
        updated.tasks.push(task);
    }
    state.write_data(&updated)?;
    *data = updated;
    Ok(())
}

#[tauri::command]
fn save_task(task: ArchiveTask, state: State<'_, AppState>) -> Result<(), String> {
    save_task_inner(task, None, &state)
}

#[tauri::command]
fn save_task_with_archive_directory(
    task: ArchiveTask,
    archive_dir: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    save_task_inner(task, Some(archive_dir), &state)
}

#[tauri::command]
fn set_task_enabled(id: String, enabled: bool, state: State<'_, AppState>) -> Result<(), String> {
    let mut data = state
        .data
        .lock()
        .map_err(|_| msg!("配置锁定失败", "Configuration lock failed"))?;
    let task = data
        .tasks
        .iter_mut()
        .find(|task| task.id == id)
        .ok_or_else(|| msg!("找不到该任务", "Task not found"))?;
    task.enabled = enabled;
    drop(data);
    state.save()
}

#[tauri::command]
fn dismiss_limit_warning(id: String, state: State<'_, AppState>) -> Result<(), String> {
    let mut data = state
        .data
        .lock()
        .map_err(|_| msg!("配置锁定失败", "Configuration lock failed"))?;
    let task = data
        .tasks
        .iter_mut()
        .find(|task| task.id == id)
        .ok_or_else(|| msg!("找不到该任务", "Task not found"))?;
    task.limit_warning = None;
    drop(data);
    state.save()
}

#[tauri::command]
fn mute_limit_warning(
    id: String,
    kind: LimitKind,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let mut data = state
        .data
        .lock()
        .map_err(|_| msg!("配置锁定失败", "Configuration lock failed"))?;
    let task = data
        .tasks
        .iter_mut()
        .find(|task| task.id == id)
        .ok_or_else(|| msg!("找不到该任务", "Task not found"))?;
    match kind {
        LimitKind::Count => task.mute_count_limit_warnings = true,
        LimitKind::Size => task.mute_size_limit_warnings = true,
    }
    if task
        .limit_warning
        .as_ref()
        .is_some_and(|warning| warning.kind == kind)
    {
        task.limit_warning = None;
    }
    drop(data);
    state.save()
}

#[tauri::command]
fn delete_task(id: String, state: State<'_, AppState>) -> Result<(), String> {
    let mut data = state
        .data
        .lock()
        .map_err(|_| msg!("配置锁定失败", "Configuration lock failed"))?;
    let task = data
        .tasks
        .iter()
        .find(|task| task.id == id)
        .cloned()
        .ok_or_else(|| msg!("找不到该任务", "Task not found"))?;
    let resolved = task.with_defaults(&data);
    if !resolved.archive_dir.trim().is_empty() {
        remove_task_archive_folders(Path::new(&resolved.archive_dir), &id)?;
    }
    data.tasks.retain(|task| task.id != id);
    data.history.retain(|record| record.task_id != id);
    drop(data);
    state.save()
}

#[tauri::command]
fn archive_now(id: String, app: AppHandle) -> Result<ArchiveRecord, String> {
    perform_archive(&app, &id)
}

#[tauri::command]
fn delete_archive_record(id: String, state: State<'_, AppState>) -> Result<(), String> {
    let mut data = state
        .data
        .lock()
        .map_err(|_| msg!("配置锁定失败", "Configuration lock failed"))?;
    if data.delete_archive_file {
        let path = data
            .history
            .iter()
            .find(|record| record.id == id)
            .map(|record| PathBuf::from(&record.path))
            .ok_or_else(|| msg!("找不到这条归档记录", "Archive record not found"))?;
        match fs::remove_file(path) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => {
                return Err(msg!(
                    "无法删除 ZIP 文件：{error}",
                    "Cannot delete ZIP file: {error}"
                ));
            }
        }
    }
    data.history.retain(|record| record.id != id);
    drop(data);
    state.save()
}

#[tauri::command]
fn delete_archive_records(
    task_id: Option<String>,
    state: State<'_, AppState>,
) -> Result<DeleteHistoryResult, String> {
    let mut data = state
        .data
        .lock()
        .map_err(|_| msg!("配置锁定失败", "Configuration lock failed"))?;
    let selected: Vec<_> = data
        .history
        .iter()
        .filter(|record| task_id.as_ref().is_none_or(|id| &record.task_id == id))
        .cloned()
        .collect();
    let mut removed_ids = HashSet::new();
    let mut deleted_files = 0;
    let mut failed_files = Vec::new();

    for record in &selected {
        if data.delete_archive_file {
            match fs::remove_file(&record.path) {
                Ok(()) => {
                    deleted_files += 1;
                    removed_ids.insert(record.id.clone());
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    removed_ids.insert(record.id.clone());
                }
                Err(error) => failed_files.push(format!("{}: {error}", record.path)),
            }
        } else {
            removed_ids.insert(record.id.clone());
        }
    }

    let mut updated = data.clone();
    updated
        .history
        .retain(|record| !removed_ids.contains(&record.id));
    state.write_data(&updated)?;
    let removed_records = selected.len() - failed_files.len();
    *data = updated;
    Ok(DeleteHistoryResult {
        removed_records,
        deleted_files,
        failed_files,
    })
}

// Windows shell associations expect a regular DOS or UNC path.
fn shell_path(path: &Path) -> String {
    let path = path.to_string_lossy();
    if let Some(unc) = path.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{unc}")
    } else {
        path.strip_prefix(r"\\?\").unwrap_or(&path).to_string()
    }
}

#[tauri::command]
fn open_folder(path: String, app: AppHandle) -> Result<(), String> {
    let path = PathBuf::from(path);
    if !path.is_dir() {
        return Err(msg!(
            "目录已移走、删除或暂时无法访问：{}",
            "The folder was moved, deleted, or is temporarily unavailable: {}",
            path.display()
        ));
    }
    app.opener()
        .open_path(shell_path(&path), None::<&str>)
        .map_err(|e| msg!("无法打开目录：{e}", "Cannot open folder: {e}"))
}

#[tauri::command]
fn open_task_archive_dir(
    id: String,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let task = {
        let data = state
            .data
            .lock()
            .map_err(|_| msg!("配置锁定失败", "Configuration lock failed"))?;
        data.tasks
            .iter()
            .find(|task| task.id == id)
            .cloned()
            .ok_or_else(|| msg!("找不到这个任务", "Task not found"))?
            .with_defaults(&data)
    };
    if task.archive_dir.trim().is_empty() {
        return Err(msg!(
            "这个任务还没有归档目录",
            "This task does not have an archive directory yet"
        ));
    }
    fs::create_dir_all(&task.archive_dir)
        .map_err(|e| msg!("无法创建归档目录：{e}", "Cannot create archive directory: {e}"))?;
    let target = fs::canonicalize(&task.archive_dir)
        .map_err(|e| msg!("归档目录无效：{e}", "Invalid archive directory: {e}"))?;
    let folder = task_archive_dir(&target, &task).map_err(|e| {
        msg!(
            "无法创建任务归档文件夹：{e}",
            "Cannot create the task archive folder: {e}"
        )
    })?;
    app.opener()
        .open_path(shell_path(&folder), None::<&str>)
        .map_err(|e| msg!("无法打开目录：{e}", "Cannot open folder: {e}"))
}

#[tauri::command]
fn open_archive(id: String, app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let path = {
        let data = state
            .data
            .lock()
            .map_err(|_| msg!("配置锁定失败", "Configuration lock failed"))?;
        data.history
            .iter()
            .find(|record| record.id == id)
            .map(|record| PathBuf::from(&record.path))
            .ok_or_else(|| msg!("找不到这条归档记录", "Archive record not found"))?
    };
    if !path.is_file() {
        return Err(msg!(
            "归档文件已移走、删除或暂时无法访问：{}",
            "The archive file was moved, deleted, or is temporarily unavailable: {}",
            path.display()
        ));
    }
    app.opener()
        .open_path(shell_path(&path), None::<&str>)
        .map_err(|e| msg!("无法打开归档文件：{e}", "Cannot open archive file: {e}"))
}

#[tauri::command]
fn set_autostart(enabled: bool, app: AppHandle) -> Result<(), String> {
    if enabled {
        app.autolaunch()
            .enable()
            .map_err(|e| msg!("无法启用开机自启：{e}", "Cannot enable startup at sign-in: {e}"))
    } else {
        app.autolaunch()
            .disable()
            .map_err(|e| msg!("无法关闭开机自启：{e}", "Cannot disable startup at sign-in: {e}"))
    }
}

fn process_matches(system: &System, exe_path: &str) -> bool {
    let expected = Path::new(exe_path).to_string_lossy().to_lowercase();
    system.processes().values().any(|process| {
        process
            .exe()
            .is_some_and(|path| path.to_string_lossy().to_lowercase() == expected)
    })
}

#[cfg(windows)]
fn register_notification_identity(app_id: &str, product_name: &str) -> Result<(), String> {
    use windows::core::{GUID, HSTRING, Interface};
    use windows::Win32::Foundation::PROPERTYKEY;
    use windows::Win32::System::Com::{
        CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx,
        CoUninitialize, IPersistFile,
    };
    use windows::Win32::System::Com::StructuredStorage::PROPVARIANT;
    use windows::Win32::UI::Shell::PropertiesSystem::IPropertyStore;
    use windows::Win32::UI::Shell::{IShellLinkW, SetCurrentProcessExplicitAppUserModelID};

    const CLSID_SHELL_LINK: GUID = GUID::from_u128(0x00021401_0000_0000_C000_000000000046);
    const PKEY_APP_USER_MODEL_ID: PROPERTYKEY = PROPERTYKEY {
        fmtid: GUID::from_u128(0x9F4C2855_9F79_4B39_A8D0_E1D42DE1D5F3),
        pid: 5,
    };

    let app_data =
        std::env::var_os("APPDATA").ok_or("APPDATA is not available")?;
    let shortcut_dir = Path::new(&app_data).join("Microsoft/Windows/Start Menu/Programs");
    fs::create_dir_all(&shortcut_dir)
        .map_err(|error| format!("Cannot create Start Menu folder: {error}"))?;
    let shortcut = shortcut_dir.join(format!("{product_name}.lnk"));
    let exe = std::env::current_exe()
        .map_err(|error| format!("Cannot resolve executable path: {error}"))?;
    let exe = exe.to_string_lossy().into_owned();
    let working_dir = Path::new(&exe)
        .parent()
        .map(|path| path.to_string_lossy().into_owned())
        .unwrap_or_default();
    let shortcut_path = shortcut.to_string_lossy().into_owned();

    unsafe {
        let initialized = CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok();
        let result = (|| -> Result<(), String> {
            SetCurrentProcessExplicitAppUserModelID(&HSTRING::from(app_id))
                .map_err(|error| format!("Cannot set AppUserModelID: {error}"))?;
            let link: IShellLinkW = CoCreateInstance(
                &CLSID_SHELL_LINK,
                None::<&windows::core::IUnknown>,
                CLSCTX_INPROC_SERVER,
            )
            .map_err(|error| format!("Cannot create ShellLink: {error}"))?;
            link.SetPath(&HSTRING::from(exe.as_str()))
                .map_err(|error| format!("Cannot set shortcut target: {error}"))?;
            link.SetDescription(&HSTRING::from(product_name))
                .map_err(|error| format!("Cannot set shortcut description: {error}"))?;
            link.SetIconLocation(&HSTRING::from(exe.as_str()), 0)
                .map_err(|error| format!("Cannot set shortcut icon: {error}"))?;
            if !working_dir.is_empty() {
                let _ = link.SetWorkingDirectory(&HSTRING::from(working_dir.as_str()));
            }
            let store: IPropertyStore = link
                .cast()
                .map_err(|error| format!("Cannot open shortcut properties: {error}"))?;
            let value = PROPVARIANT::from(app_id);
            store
                .SetValue(&PKEY_APP_USER_MODEL_ID, &value)
                .map_err(|error| format!("Cannot set AppUserModelID property: {error}"))?;
            store
                .Commit()
                .map_err(|error| format!("Cannot commit shortcut properties: {error}"))?;
            let persist: IPersistFile = link
                .cast()
                .map_err(|error| format!("Cannot save shortcut: {error}"))?;
            persist
                .Save(&HSTRING::from(shortcut_path.as_str()), true)
                .map_err(|error| format!("Cannot save shortcut: {error}"))?;
            Ok(())
        })();
        if initialized {
            CoUninitialize();
        }
        result
    }
}

fn send_limit_notification(app: &AppHandle, task: &ArchiveTask, warning: &LimitWarning) {
    #[cfg(windows)]
    {
        use tauri_winrt_notification::Toast;
        let title = format!("GameSave Archiver · {}", task.name);
        let body = if warning.paused {
            msg!(
                "{} 请清理旧归档、调整上限，或改为覆盖最早的归档后重新启用。",
                "{} Clean up old archives, raise the limits, or switch to overwriting the oldest archive before re-enabling the task.",
                warning.message
            )
        } else {
            msg!(
                "{} 任务仍在继续归档。如需保留，请清理旧归档或调高上限。",
                "{} The task is still archiving. Clean up old archives or raise the limits to keep them.",
                warning.message
            )
        };
        if let Err(error) = Toast::new(app.config().identifier.as_str())
            .title(&title)
            .text1(&body)
            .on_activated({
                let app = app.clone();
                move |_| {
                    let app = app.clone();
                    let main_app = app.clone();
                    let _ = app.run_on_main_thread(move || show_main_window(&main_app));
                    Ok(())
                }
            })
            .show()
        {
            eprintln!("Windows notification failed: {error:?}");
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (app, task, warning);
    }
}

fn perform_archive(app: &AppHandle, task_id: &str) -> Result<ArchiveRecord, String> {
    let state = app.state::<AppState>();
    {
        let mut busy = state
            .busy
            .lock()
            .map_err(|_| msg!("归档状态锁定失败", "Archive state lock failed"))?;
        if !busy.insert(task_id.to_string()) {
            return Err(msg!("该任务正在归档", "This task is already archiving"));
        }
    }

    let task = {
        let data = state
            .data
            .lock()
            .map_err(|_| msg!("配置锁定失败", "Configuration lock failed"))?;
        data.tasks
            .iter()
            .find(|task| task.id == task_id)
            .cloned()
            .map(|task| task.with_defaults(&data))
            .ok_or_else(|| msg!("找不到该任务", "Task not found"))
    };
    let task = match task {
        Ok(task) => task,
        Err(error) => {
            if let Ok(mut busy) = state.busy.lock() {
                busy.remove(task_id);
            }
            return Err(error);
        }
    };
    let mut limit_notification = None;
    let mut record = None;
    let mut failure = None;

    match write_archive(&task) {
        Ok(outcome) => {
            if let Ok(mut data) = state.data.lock() {
                if let Some(saved_task) = data
                    .tasks
                    .iter_mut()
                    .find(|saved_task| saved_task.id == task.id)
                {
                    if let Some(saved_record) = &outcome.record {
                        saved_task.last_archive = Some(saved_record.created_at);
                        saved_task.last_error = outcome.cleanup_error.clone();
                    }
                    if let Some(warning) = &outcome.limit_warning {
                        saved_task.limit_reached = true;
                        if warning.paused {
                            saved_task.enabled = false;
                        }
                        if task.mutes_limit_warning(warning.kind) {
                            saved_task.limit_warning = None;
                        } else {
                            saved_task.limit_warning = Some(warning.clone());
                        }
                        if outcome.record.is_none() {
                            saved_task.last_error = None;
                        }
                    } else {
                        saved_task.limit_reached = false;
                        saved_task.limit_warning = None;
                    }
                }
                if let Some(saved_record) = &outcome.record {
                    data.history.insert(0, saved_record.clone());
                }
                let overwritten: Vec<String> = outcome
                    .overwritten_paths
                    .iter()
                    .map(|path| path.to_string_lossy().to_lowercase())
                    .collect();
                if !overwritten.is_empty() {
                    for record in &mut data.history {
                        if overwritten.contains(&record.path.to_lowercase()) {
                            record.overwritten = true;
                        }
                    }
                }
            }
            if let Some(warning) = &outcome.limit_warning {
                if !task.mutes_limit_warning(warning.kind) {
                    limit_notification = Some(warning.clone());
                }
            }
            if let Some(saved_record) = outcome.record {
                record = Some(saved_record);
            } else {
                failure = Some(
                    outcome
                        .limit_warning
                        .map(|warning| warning.message)
                        .unwrap_or_else(|| {
                            msg!("已达到归档上限", "Archive limit reached")
                        }),
                );
            }
        }
        Err(error) => {
            if let Ok(mut data) = state.data.lock() {
                if let Some(saved_task) = data
                    .tasks
                    .iter_mut()
                    .find(|saved_task| saved_task.id == task_id)
                {
                    saved_task.last_error = Some(error.clone());
                }
            }
            failure = Some(error);
        }
    }

    if let Some(warning) = limit_notification {
        send_limit_notification(app, &task, &warning);
    }

    if let Ok(mut busy) = state.busy.lock() {
        busy.remove(task_id);
    }
    let _ = state.save();
    match record {
        Some(record) => Ok(record),
        None => Err(failure.unwrap_or_else(|| msg!("归档失败", "Archiving failed"))),
    }
}

fn task_folder_name(name: &str) -> String {
    let filtered: String = name
        .trim()
        .chars()
        .take(80)
        .map(|c| {
            if c.is_control() || r#"<>:"/\|?*"#.contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    let name = filtered.trim_end_matches([' ', '.']);
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    let reserved = matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || ["COM", "LPT"].iter().any(|prefix| {
        stem.strip_prefix(prefix).is_some_and(|suffix| {
            matches!(
                suffix,
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
    });
    if name.is_empty() {
        msg!("归档任务", "Archive task")
    } else if reserved {
        format!("_{name}")
    } else {
        name.into()
    }
}

fn task_folder_candidate(target: &Path, name: &str, number: u64) -> PathBuf {
    if number == 1 {
        target.join(name)
    } else {
        target.join(format!("{name} ({number})"))
    }
}

fn task_marker_matches(folder: &Path, task_id: &str) -> bool {
    fs::read_to_string(folder.join(TASK_MARKER)).is_ok_and(|id| id == task_id)
        || fs::read_to_string(folder.join(LEGACY_TASK_MARKER)).is_ok_and(|id| id == task_id)
}

fn resolve_task_archive_dir(target: &Path, task: &ArchiveTask) -> PathBuf {
    let name = task_folder_name(&task.name);
    for number in 1_u64.. {
        let folder = task_folder_candidate(target, &name, number);
        if !folder.exists() || task_marker_matches(&folder, &task.id) {
            return folder;
        }
    }
    unreachable!()
}

/// Remove every archive folder that carries this task's ownership marker.
fn remove_task_archive_folders(target: &Path, task_id: &str) -> Result<Vec<PathBuf>, String> {
    let mut removed = Vec::new();
    if !target.is_dir() {
        return Ok(removed);
    }
    let entries = fs::read_dir(target)
        .map_err(|e| msg!("无法读取归档目录：{e}", "Cannot read archive directory: {e}"))?;
    for entry in entries.flatten() {
        let path = entry.path();
        let is_dir = fs::symlink_metadata(&path).is_ok_and(|meta| meta.is_dir());
        if !is_dir || !task_marker_matches(&path, task_id) {
            continue;
        }
        fs::remove_dir_all(&path).map_err(|e| {
            msg!(
                "无法删除归档文件夹 {}：{e}",
                "Cannot delete archive folder {}: {e}",
                path.display()
            )
        })?;
        removed.push(path);
    }
    Ok(removed)
}

fn task_archive_dir(target: &Path, task: &ArchiveTask) -> std::io::Result<PathBuf> {
    let name = task_folder_name(&task.name);
    for number in 1_u64.. {
        let folder = task_folder_candidate(target, &name, number);
        let owner = folder.join(TASK_MARKER);
        match fs::create_dir(&folder) {
            Ok(()) => {
                fs::write(owner, &task.id)?;
                return Ok(folder);
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                if fs::symlink_metadata(&folder)?.is_dir()
                    && fs::canonicalize(&folder)? == folder
                    && task_marker_matches(&folder, &task.id)
                {
                    if !owner.exists() {
                        let _ = fs::write(&owner, &task.id);
                    }
                    return Ok(folder);
                }
            }
            Err(error) => return Err(error),
        }
    }
    unreachable!()
}

fn archive_paths(
    source: Option<&str>,
    target: &str,
) -> Result<(Option<PathBuf>, PathBuf), String> {
    if target.trim().is_empty() {
        return Err(msg!("请先设置归档目录", "Set an archive directory first"));
    }
    let source = match source.filter(|source| !source.trim().is_empty()) {
        Some(source) => {
            let source = fs::canonicalize(source)
                .map_err(|e| msg!("源目录无效：{e}", "Invalid source directory: {e}"))?;
            if !source.is_dir() {
                return Err(msg!(
                    "源路径必须是一个目录",
                    "The source path must be a directory"
                ));
            }
            Some(source)
        }
        None => None,
    };
    fs::create_dir_all(target)
        .map_err(|e| msg!("无法创建归档目录：{e}", "Cannot create archive directory: {e}"))?;
    let target = fs::canonicalize(target)
        .map_err(|e| msg!("归档目录无效：{e}", "Invalid archive directory: {e}"))?;
    if source
        .as_ref()
        .is_some_and(|source| target.starts_with(source))
    {
        return Err(msg!(
            "归档目录不能位于源目录内部",
            "The archive directory cannot be inside the source directory"
        ));
    }
    Ok((source, target))
}

struct ArchiveWrite {
    record: Option<ArchiveRecord>,
    cleanup_error: Option<String>,
    limit_warning: Option<LimitWarning>,
    overwritten_paths: Vec<PathBuf>,
}

impl ArchiveWrite {
    fn limit(warning: LimitWarning) -> Self {
        Self {
            record: None,
            cleanup_error: None,
            limit_warning: Some(warning),
            overwritten_paths: Vec::new(),
        }
    }
}

fn managed_archive_name(name: &str) -> bool {
    name.strip_suffix(".zip").is_some_and(|stem| {
        chrono::NaiveDateTime::parse_from_str(stem, "%Y%m%d-%H%M%S-%3f").is_ok()
            || chrono::NaiveDateTime::parse_from_str(stem, "%Y%m%d-%H%M%S").is_ok()
    })
}

fn managed_archives(directory: &Path) -> std::io::Result<Vec<(std::ffi::OsString, PathBuf, u64)>> {
    let mut archives = Vec::new();
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        let name = entry.file_name();
        if name.to_str().is_some_and(managed_archive_name) && entry.file_type()?.is_file() {
            let size = entry.metadata()?.len();
            archives.push((name, entry.path(), size));
        }
    }
    archives.sort_unstable_by(|left, right| left.0.cmp(&right.0));
    Ok(archives)
}

fn zip_file_options(metadata: &fs::Metadata) -> Result<SimpleFileOptions, String> {
    let modified = metadata
        .modified()
        .map_err(|e| msg!("读取修改时间失败：{e}", "Cannot read modification time: {e}"))?;
    let modified: DateTime<Local> = modified.into();
    let zip_time = match modified.year() {
        ..=1979 => zip::DateTime::from_date_and_time(1980, 1, 1, 0, 0, 0),
        2108.. => zip::DateTime::from_date_and_time(2107, 12, 31, 23, 59, 58),
        year => zip::DateTime::from_date_and_time(
            year as u16,
            modified.month() as u8,
            modified.day() as u8,
            modified.hour() as u8,
            modified.minute() as u8,
            modified.second() as u8,
        ),
    }
    .map_err(|e| msg!("转换 ZIP 修改时间失败：{e}", "Cannot convert ZIP modification time: {e}"))?;
    Ok(SimpleFileOptions::default()
        .compression_method(CompressionMethod::Deflated)
        .large_file(metadata.len() >= u32::MAX as u64)
        .last_modified_time(zip_time))
}

fn add_zip_path<W: Write + Seek>(
    zip: &mut ZipWriter<W>,
    path: &Path,
    name: &str,
    metadata: &fs::Metadata,
) -> Result<(), String> {
    let options = zip_file_options(metadata)?;
    if metadata.is_dir() {
        zip.add_directory(format!("{name}/"), options)
            .map_err(|e| msg!("写入 ZIP 失败：{e}", "Cannot write ZIP: {e}"))?;
    } else {
        zip.start_file(name, options)
            .map_err(|e| msg!("写入 ZIP 失败：{e}", "Cannot write ZIP: {e}"))?;
        let mut file = File::open(path)
            .map_err(|e| msg!("无法读取文件 {}：{e}", "Cannot read file {}: {e}", path.display()))?;
        std::io::copy(&mut file, zip)
            .map_err(|e| msg!("归档文件失败：{e}", "Failed to archive file: {e}"))?;
    }
    Ok(())
}

fn unique_zip_name(base: &str, existing: &HashSet<String>) -> String {
    if !existing.contains(base) {
        return base.to_string();
    }
    let path = Path::new(base);
    let stem = path
        .file_stem()
        .map(|stem| stem.to_string_lossy().into_owned())
        .unwrap_or_else(|| base.to_string());
    let extension = path
        .extension()
        .map(|extension| format!(".{}", extension.to_string_lossy()))
        .unwrap_or_default();
    for number in 2_u64.. {
        let candidate = format!("{stem} ({number}){extension}");
        if !existing.contains(&candidate) {
            return candidate;
        }
    }
    unreachable!()
}

fn write_archive(task: &ArchiveTask) -> Result<ArchiveWrite, String> {
    let source = task.source_dir.trim();
    let (source, target) = archive_paths(
        (!source.is_empty()).then_some(source),
        &task.archive_dir,
    )?;
    let task_dir = task_archive_dir(&target, task)
        .map_err(|e| msg!("无法创建任务归档目录：{e}", "Cannot create task archive directory: {e}"))?;
    let existing = managed_archives(&task_dir)
        .map_err(|e| msg!("无法读取已有归档：{e}", "Cannot read existing archives: {e}"))?;
    let current_count = existing.len();
    let current_bytes: u64 = existing.iter().map(|(_, _, size)| *size).sum();

    if task.retention_policy == RetentionPolicy::Pause {
        if current_count >= task.retention_count as usize {
            return Ok(ArchiveWrite::limit(LimitWarning::count(
                task,
                current_count,
                true,
            )));
        }
        if task.retention_bytes() > 0 && current_bytes >= task.retention_bytes() {
            return Ok(ArchiveWrite::limit(LimitWarning::size(
                task,
                current_bytes,
                true,
            )));
        }
    }

    let timestamp = Local::now().format("%Y%m%d-%H%M%S-%3f").to_string();
    let filename = format!("{timestamp}.zip");
    let destination = task_dir.join(filename);
    let temp = NamedTempFile::new_in(&task_dir)
        .map_err(|e| msg!("无法创建临时归档：{e}", "Cannot create temporary archive: {e}"))?;
    let mut zip = ZipWriter::new(temp);
    let mut names = HashSet::new();
    if let Some(source) = &source {
        for entry in WalkDir::new(source).min_depth(1).follow_links(false) {
            let entry =
                entry.map_err(|e| msg!("读取源目录失败：{e}", "Cannot read source directory: {e}"))?;
            if entry.file_type().is_symlink() {
                continue;
            }
            let relative = entry
                .path()
                .strip_prefix(source)
                .map_err(|e| e.to_string())?;
            let name = relative.to_string_lossy().replace('\\', "/");
            let metadata = entry
                .metadata()
                .map_err(|e| msg!("读取文件属性失败：{e}", "Cannot read file attributes: {e}"))?;
            add_zip_path(&mut zip, entry.path(), &name, &metadata)?;
            if entry.file_type().is_file() {
                names.insert(name);
            }
        }
    }
    for selected in &task.source_files {
        let selected = fs::canonicalize(selected).map_err(|e| {
            msg!(
                "无法读取归档文件 {selected}：{e}",
                "Cannot read archive file {selected}: {e}"
            )
        })?;
        if !selected.is_file() {
            return Err(msg!(
                "归档文件不存在：{}",
                "Archive file does not exist: {}",
                selected.display()
            ));
        }
        let relative = source
            .as_ref()
            .and_then(|source| selected.strip_prefix(source).ok())
            .map(|relative| relative.to_string_lossy().replace('\\', "/"));
        let name = match relative {
            // A file selected from the source folder is already included by the folder walk.
            Some(name) if names.contains(&name) => continue,
            Some(name) => name,
            None => {
                let base = selected
                    .file_name()
                    .map(|name| name.to_string_lossy().into_owned())
                    .unwrap_or_else(|| "file".into());
                unique_zip_name(&base, &names)
            }
        };
        let metadata = fs::metadata(&selected)
            .map_err(|e| msg!("读取文件属性失败：{e}", "Cannot read file attributes: {e}"))?;
        add_zip_path(&mut zip, &selected, &name, &metadata)?;
        names.insert(name);
    }

    let temp = zip
        .finish()
        .map_err(|e| msg!("完成 ZIP 失败：{e}", "Cannot finalize ZIP: {e}"))?;
    validate_archive(temp.path())?;
    let size_bytes = temp.as_file().metadata().map_err(|e| e.to_string())?.len();
    if task.retention_bytes() > 0 && size_bytes > task.retention_bytes() {
        if task.retention_policy == RetentionPolicy::Pause {
            return Ok(ArchiveWrite::limit(LimitWarning::size(
                task,
                size_bytes,
                true,
            )));
        }
        return Err(msg!(
            "单份归档已超过 {} MiB 的容量上限",
            "A single archive exceeds the {} MiB size limit",
            task.retention_size_mib
        ));
    }
    if task.retention_policy == RetentionPolicy::Pause
        && task.retention_bytes() > 0
        && current_bytes + size_bytes > task.retention_bytes()
    {
        return Ok(ArchiveWrite::limit(LimitWarning::size(
            task,
            current_bytes + size_bytes,
            true,
        )));
    }
    let temp = temp
        .persist_noclobber(&destination)
        .map_err(|e| msg!("保存 ZIP 失败：{}", "Cannot save ZIP: {}", e.error))?;
    drop(temp);
    let (cleanup_error, overwritten_paths) =
        if task.retention_policy == RetentionPolicy::Overwrite {
            match prune_archives(&task_dir, &destination, task) {
                Ok(paths) => (None, paths),
                Err(e) => (
                    Some(msg!(
                        "归档已保存，但清理旧归档失败：{e}",
                        "Archive saved, but cleanup of old archives failed: {e}"
                    )),
                    Vec::new(),
                ),
            }
        } else {
            (None, Vec::new())
        };
    let (final_count, final_bytes) = if task.retention_policy == RetentionPolicy::Overwrite {
        let archives = managed_archives(&task_dir).map_err(|e| {
            msg!(
                "归档已保存，但读取归档统计失败：{e}",
                "Archive saved, but archive statistics could not be read: {e}"
            )
        })?;
        (
            archives.len(),
            archives.iter().map(|(_, _, size)| *size).sum::<u64>(),
        )
    } else {
        (current_count + 1, current_bytes + size_bytes)
    };
    let paused = task.retention_policy == RetentionPolicy::Pause;
    let overwrite = !paused;
    let count_limit_reached = if overwrite {
        current_count + 1 >= task.retention_count as usize
    } else {
        final_count >= task.retention_count as usize
    };
    let size_limit_reached = task.retention_bytes() > 0
        && if overwrite {
            current_bytes + size_bytes >= task.retention_bytes()
        } else {
            final_bytes >= task.retention_bytes()
        };
    let warning_bytes = if overwrite {
        current_bytes + size_bytes
    } else {
        final_bytes
    };
    let limit_warning = if count_limit_reached {
        Some(LimitWarning::count(task, final_count, paused))
    } else if size_limit_reached {
        Some(LimitWarning::size(task, warning_bytes, paused))
    } else {
        None
    };

    Ok(ArchiveWrite {
        record: Some(ArchiveRecord {
            id: Uuid::new_v4().to_string(),
            task_id: task.id.clone(),
            task_name: task.name.clone(),
            path: destination.to_string_lossy().into_owned(),
            created_at: Utc::now(),
            size_bytes,
            overwritten: false,
        }),
        cleanup_error,
        limit_warning,
        overwritten_paths,
    })
}

fn validate_archive(path: &Path) -> Result<(), String> {
    let file =
        File::open(path).map_err(|e| msg!("无法校验 ZIP：{e}", "Cannot validate ZIP: {e}"))?;
    let mut archive = ZipArchive::new(file).map_err(|e| msg!("ZIP 校验失败：{e}", "ZIP validation failed: {e}"))?;
    let mut buffer = [0_u8; 64 * 1024];
    for index in 0..archive.len() {
        let mut entry = archive
            .by_index(index)
            .map_err(|e| msg!("ZIP 校验失败：{e}", "ZIP validation failed: {e}"))?;
        if !entry.is_dir() {
            while entry
                .read(&mut buffer)
                .map_err(|e| msg!("ZIP 数据校验失败：{e}", "ZIP data validation failed: {e}"))?
                != 0
            {}
        }
    }
    Ok(())
}

fn prune_archives(
    directory: &Path,
    newest: &Path,
    task: &ArchiveTask,
) -> std::io::Result<Vec<PathBuf>> {
    let archives = managed_archives(directory)?;
    let mut total: u64 = archives.iter().map(|(_, _, size)| *size).sum();
    let mut count = archives.len();
    let mut removed = Vec::new();
    for (_, path, size) in archives {
        if count <= task.retention_count as usize
            && (task.retention_bytes() == 0 || total <= task.retention_bytes())
        {
            break;
        }
        if path != newest {
            fs::remove_file(&path)?;
            count -= 1;
            total -= size;
            removed.push(path);
        }
    }
    Ok(removed)
}

fn build_tray_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let show = MenuItem::with_id(app, "show", msg!("打开主界面", "Open"), true, None::<&str>)?;
    let pause = MenuItem::with_id(
        app,
        "pause",
        msg!("暂停全部任务", "Pause all tasks"),
        true,
        None::<&str>,
    )?;
    let resume = MenuItem::with_id(
        app,
        "resume",
        msg!("恢复全部任务", "Resume all tasks"),
        true,
        None::<&str>,
    )?;
    let quit = MenuItem::with_id(app, "quit", msg!("退出", "Quit"), true, None::<&str>)?;
    Menu::with_items(app, &[&show, &pause, &resume, &quit])
}

fn update_tray_menu(app: &AppHandle) {
    if let Some(tray) = app.tray_by_id("main") {
        if let Ok(menu) = build_tray_menu(app) {
            let _ = tray.set_menu(Some(menu));
        }
    }
}

#[tauri::command]
fn set_language(
    language: Language,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let mut data = state
        .data
        .lock()
        .map_err(|_| msg!("配置锁定失败", "Configuration lock failed"))?;
    let previous = data.language;
    data.language = language;
    if let Err(error) = state.write_data(&data) {
        data.language = previous;
        return Err(error);
    }
    set_language_value(language);
    update_tray_menu(&app);
    Ok(())
}

fn scheduler(app: AppHandle) {
    thread::spawn(move || {
        let mut system = System::new();
        let mut last_runs: HashMap<String, Instant> = HashMap::new();
        let mut was_running: HashMap<String, bool> = HashMap::new();
        loop {
            let tasks = {
                let state = app.state::<AppState>();
                state
                    .data
                    .lock()
                    .map(|data| {
                        data.tasks
                            .iter()
                            .cloned()
                            .map(|task| task.with_defaults(&data))
                            .collect::<Vec<_>>()
                    })
                    .unwrap_or_default()
            };
            if tasks.iter().any(|task| task.game_exe.is_some()) {
                system.refresh_processes(ProcessesToUpdate::All, true);
            }
            let mut game_states = HashMap::new();
            for task in &tasks {
                if let Some(game_running) = task
                    .game_exe
                    .as_deref()
                    .map(|path| process_matches(&system, path))
                {
                    game_states.insert(task.id.clone(), game_running);
                }
            }
            if let Ok(mut states) = app.state::<AppState>().game_running.lock() {
                *states = game_states.clone();
            }
            for task in tasks {
                if !task.enabled {
                    last_runs.remove(&task.id);
                    was_running.remove(&task.id);
                    continue;
                }
                let game_running = game_states.get(&task.id).copied().unwrap_or(true);
                let previously_running = was_running
                    .insert(task.id.clone(), game_running)
                    .unwrap_or(false);
                let due = last_runs
                    .get(&task.id)
                    .is_none_or(|instant| instant.elapsed() >= task.interval());
                let should_archive = if task.game_exe.is_some() {
                    (game_running && (!previously_running || due))
                        || (!game_running && previously_running)
                } else {
                    due
                };
                if should_archive {
                    let _ = perform_archive(&app, &task.id);
                    last_runs.insert(task.id.clone(), Instant::now());
                }
            }
            thread::sleep(Duration::from_secs(1));
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(
            tauri_plugin_autostart::Builder::new()
                .app_name("GameSave Archiver")
                .args(["--hidden"])
                .build(),
        )
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main_window(app)
        }))
        .setup(|app| {
            let executable_dir = std::env::current_exe()?
                .parent()
                .map(Path::to_path_buf)
                .ok_or_else(|| std::io::Error::other("Cannot resolve the executable folder"))?;
            let app_id = app.config().identifier.clone();
            let product_name = app
                .config()
                .product_name
                .clone()
                .unwrap_or_else(|| "GameSave Archiver".into());
            #[cfg(windows)]
            if let Err(error) = register_notification_identity(&app_id, &product_name) {
                eprintln!("Notification identity registration failed: {error}");
            }
            let config_dir = executable_dir.join("data");
            fs::create_dir_all(&config_dir)?;
            let default_archive_dir = executable_dir.join("archived");
            fs::create_dir_all(&default_archive_dir)?;
            let file = config_dir.join("tasks.json");
            let first_launch = !file.exists();
            let mut language_migrated = false;
            let mut data = if first_launch {
                AppData {
                    language: detect_system_language(),
                    ..AppData::default()
                }
            } else {
                let raw = fs::read(&file)?;
                let value: serde_json::Value =
                    serde_json::from_slice(&raw).unwrap_or_default();
                language_migrated = value.get("language").is_none();
                let mut data: AppData = serde_json::from_value(value).unwrap_or_default();
                if language_migrated {
                    data.language = detect_system_language();
                }
                data
            };
            let mut needs_save = first_launch || language_migrated;
            set_language_value(data.language);
            if data.archive_defaults.archive_dir.trim().is_empty() {
                data.archive_defaults.archive_dir =
                    default_archive_dir.to_string_lossy().into_owned();
                needs_save = true;
            }
            app.manage(AppState {
                file,
                data: Mutex::new(data),
                busy: Mutex::new(HashSet::new()),
                game_running: Mutex::new(HashMap::new()),
            });
            if needs_save {
                let _ = app.state::<AppState>().save();
            }

            let menu = build_tray_menu(app.handle())?;
            TrayIconBuilder::with_id("main")
                .tooltip("GameSave Archiver")
                .icon(
                    app.default_window_icon()
                        .ok_or_else(|| msg!("找不到托盘图标", "Tray icon not found"))?
                        .clone(),
                )
                .menu(&menu)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "show" => show_main_window(app),
                    "pause" => {
                        if let Ok(mut data) = app.state::<AppState>().data.lock() {
                            for task in &mut data.tasks {
                                task.enabled = false;
                            }
                        }
                        let _ = app.state::<AppState>().save();
                    }
                    "resume" => {
                        if let Ok(mut data) = app.state::<AppState>().data.lock() {
                            for task in &mut data.tasks {
                                task.enabled = true;
                            }
                        }
                        let _ = app.state::<AppState>().save();
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::DoubleClick {
                        button: MouseButton::Left,
                        ..
                    } = event
                    {
                        show_main_window(tray.app_handle());
                    }
                })
                .build(app)?;

            let hidden = std::env::args().any(|arg| arg == "--hidden");
            if let Some(window) = app.get_webview_window("main") {
                let window_for_close = window.clone();
                window.on_window_event(move |event| {
                    if let WindowEvent::CloseRequested { api, .. } = event {
                        api.prevent_close();
                        let _ = window_for_close.hide();
                    }
                });
                if !hidden {
                    // The window starts hidden so a login launch never flashes. It is revealed
                    // once the interface reports ready; this timer keeps the app usable if the
                    // frontend fails to load.
                    let handle = app.handle().clone();
                    thread::spawn(move || {
                        thread::sleep(Duration::from_secs(4));
                        if let Some(window) = handle.get_webview_window("main") {
                            if !window.is_visible().unwrap_or(false) {
                                let _ = window.show();
                                let _ = window.set_focus();
                            }
                        }
                    });
                }
            }
            scheduler(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            show_window,
            get_state,
            set_theme,
            set_ui_scale,
            set_delete_archive_file,
            set_confirm_record_delete,
            set_language,
            set_archive_defaults,
            save_task,
            save_task_with_archive_directory,
            set_task_enabled,
            dismiss_limit_warning,
            mute_limit_warning,
            delete_task,
            archive_now,
            open_archive,
            open_folder,
            open_task_archive_dir,
            delete_archive_record,
            delete_archive_records,
            set_autostart
        ])
        .run(tauri::generate_context!())
        .expect("error while running game archive");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_interval_is_loaded_in_minutes() {
        let task: ArchiveTask = serde_json::from_value(serde_json::json!({
            "id": "legacy", "name": "Legacy", "sourceDir": "", "archiveDir": "",
            "intervalMinutes": 15, "retentionCount": 30, "enabled": false
        }))
        .unwrap();
        assert_eq!(task.interval(), Duration::from_secs(900));
        assert_eq!(task.retention_bytes(), 0);
        assert_eq!(task.retention_policy, RetentionPolicy::Overwrite);
        assert!(task.source_files.is_empty());
        assert!(task.limit_warning.is_none());
    }

    #[test]
    fn new_and_legacy_configurations_default_to_full_size_ui() {
        assert_eq!(AppData::default().ui_scale_percent, 100);
        assert!(!AppData::default().delete_archive_file);
        assert!(AppData::default().confirm_record_delete);
        assert_eq!(AppData::default().language, Language::ZhCn);
        let legacy: AppData = serde_json::from_str(r#"{"tasks":[],"history":[]}"#).unwrap();
        assert_eq!(legacy.ui_scale_percent, 100);
        assert!(legacy.confirm_record_delete);
        assert_eq!(legacy.language, Language::ZhCn);
        let english: AppData =
            serde_json::from_str(r#"{"tasks":[],"history":[],"language":"en"}"#).unwrap();
        assert_eq!(english.language, Language::En);
        assert_eq!(
            serde_json::to_string(&Language::ZhCn).unwrap(),
            "\"zh-CN\""
        );
    }

    #[test]
    fn task_uses_its_selected_preset_and_tracks_later_edits() {
        let defaults = ArchiveDefaults {
            archive_dir: "D:\\default".into(),
            interval_value: 15,
            interval_unit: IntervalUnit::Minutes,
            retention_count: 20,
            retention_size_mib: 1024,
            retention_policy: RetentionPolicy::Overwrite,
        };
        let mut selected = ArchiveDefaults {
            archive_dir: "E:\\selected".into(),
            interval_value: 3,
            interval_unit: IntervalUnit::Hours,
            retention_count: 8,
            retention_size_mib: 4096,
            retention_policy: RetentionPolicy::Pause,
        };
        let mut data = AppData {
            archive_defaults: defaults,
            archive_presets: vec![ArchivePreset {
                id: "preset-a".into(),
                name: "Large games".into(),
                defaults: selected.clone(),
            }],
            ..AppData::default()
        };
        let task = ArchiveTask {
            id: "task-a".into(),
            name: "Example".into(),
            source_dir: String::new(),
            source_files: Vec::new(),
            archive_dir: String::new(),
            follow_global: true,
            preset_id: Some("preset-a".into()),
            interval_value: 1,
            interval_unit: IntervalUnit::Seconds,
            retention_count: 1,
            retention_size_mib: 1,
            retention_policy: RetentionPolicy::Overwrite,
            game_exe: None,
            enabled: false,
            mute_count_limit_warnings: false,
            mute_size_limit_warnings: false,
            last_archive: None,
            last_error: None,
            limit_reached: false,
            limit_warning: None,
        };
        let effective = task.clone().with_defaults(&data);
        assert_eq!(effective.archive_dir, "E:\\selected");
        assert_eq!(effective.interval(), Duration::from_secs(10_800));
        assert_eq!(effective.retention_count, 8);
        assert_eq!(effective.retention_bytes(), 4096 * 1024 * 1024);
        assert_eq!(effective.retention_policy, RetentionPolicy::Pause);

        selected.interval_value = 4;
        data.archive_presets[0].defaults = selected;
        assert_eq!(
            task.with_defaults(&data).interval(),
            Duration::from_secs(14_400)
        );
    }

    #[test]
    fn archive_keeps_source_time_and_applies_both_retention_limits() {
        let fixture = tempfile::tempdir().unwrap();
        let source = fixture.path().join("source");
        let target = fixture.path().join("target");
        let task_dir = target.join("Test");
        fs::create_dir(&source).unwrap();
        fs::create_dir_all(&task_dir).unwrap();
        fs::write(task_dir.join(TASK_MARKER), "test").unwrap();
        let file = File::create(source.join("save.dat")).unwrap();
        let modified = DateTime::parse_from_rfc3339("2024-05-06T12:34:56Z").unwrap();
        file.set_modified(modified.into()).unwrap();
        drop(file);

        let count_victim = task_dir.join("20240101-000000.zip");
        let size_victim = task_dir.join("20240102-000000-000.zip");
        fs::write(&count_victim, b"old").unwrap();
        File::create(&size_victim)
            .unwrap()
            .set_len(1024 * 1024)
            .unwrap();
        let unrelated = task_dir.join("manual.zip");
        fs::write(&unrelated, b"manual").unwrap();
        let task = ArchiveTask {
            id: "test".into(),
            name: "Test".into(),
            source_dir: source.to_string_lossy().into_owned(),
            source_files: Vec::new(),
            archive_dir: target.to_string_lossy().into_owned(),
            follow_global: false,
            preset_id: None,
            interval_value: 1,
            interval_unit: IntervalUnit::Seconds,
            retention_count: 2,
            retention_size_mib: 1,
            retention_policy: RetentionPolicy::Overwrite,
            game_exe: None,
            enabled: false,
            mute_count_limit_warnings: false,
            mute_size_limit_warnings: false,
            last_archive: None,
            last_error: None,
            limit_reached: false,
            limit_warning: None,
        };
        let outcome = write_archive(&task).unwrap();
        assert!(outcome.cleanup_error.is_none());
        let warning = outcome.limit_warning.expect("count limit warning");
        assert!(matches!(warning.kind, LimitKind::Count));
        assert!(!warning.paused);
        let record = outcome.record.unwrap();
        assert!(!count_victim.exists());
        assert!(!size_victim.exists());
        assert!(unrelated.exists());

        let mut zip = ZipArchive::new(File::open(record.path).unwrap()).unwrap();
        let entry = zip.by_name("save.dat").unwrap();
        let recorded = entry.last_modified().unwrap();
        let local = modified.with_timezone(&Local);
        assert_eq!(
            (
                recorded.year(),
                recorded.month(),
                recorded.day(),
                recorded.hour(),
                recorded.minute(),
                recorded.second()
            ),
            (
                local.year() as u16,
                local.month() as u8,
                local.day() as u8,
                local.hour() as u8,
                local.minute() as u8,
                local.second() as u8
            )
        );
    }

    #[test]
    fn overwrite_policy_warns_when_a_limit_is_reached_but_keeps_archiving() {
        let fixture = tempfile::tempdir().unwrap();
        let source = fixture.path().join("source");
        let target = fixture.path().join("target");
        fs::create_dir(&source).unwrap();
        fs::write(source.join("save.dat"), b"save").unwrap();
        let task = ArchiveTask {
            id: "overwrite-test".into(),
            name: "OverwriteTest".into(),
            source_dir: source.to_string_lossy().into_owned(),
            source_files: Vec::new(),
            archive_dir: target.to_string_lossy().into_owned(),
            follow_global: false,
            preset_id: None,
            interval_value: 1,
            interval_unit: IntervalUnit::Seconds,
            retention_count: 1,
            retention_size_mib: 0,
            retention_policy: RetentionPolicy::Overwrite,
            game_exe: None,
            enabled: true,
            mute_count_limit_warnings: false,
            mute_size_limit_warnings: false,
            last_archive: None,
            last_error: None,
            limit_reached: false,
            limit_warning: None,
        };

        let first = write_archive(&task).unwrap();
        let warning = first.limit_warning.expect("first limit warning");
        assert!(matches!(warning.kind, LimitKind::Count));
        assert!(!warning.paused);
        assert_eq!((warning.current, warning.limit), (1, 1));
        assert!(first.record.is_some());
        let first_path = first.record.as_ref().unwrap().path.clone();

        thread::sleep(Duration::from_millis(5));
        let second = write_archive(&task).unwrap();
        assert!(second.record.is_some());
        let warning = second.limit_warning.expect("second limit warning");
        assert!(!warning.paused);
        assert_eq!((warning.current, warning.limit), (1, 1));
        assert_eq!(
            second
                .overwritten_paths
                .iter()
                .map(|path| path.to_string_lossy().into_owned())
                .collect::<Vec<_>>(),
            vec![first_path]
        );
        let task_dir = target.join("OverwriteTest");
        assert_eq!(managed_archives(&task_dir).unwrap().len(), 1);
    }

    #[test]
    fn overwrite_policy_warns_when_the_size_limit_is_reached() {
        let fixture = tempfile::tempdir().unwrap();
        let source = fixture.path().join("source");
        let target = fixture.path().join("target");
        fs::create_dir(&source).unwrap();
        let mut seed = 0x1234_5678_9ABC_DEF0u64;
        let payload: Vec<u8> = (0..700 * 1024)
            .map(|_| {
                seed ^= seed << 13;
                seed ^= seed >> 7;
                seed ^= seed << 17;
                (seed & 0xFF) as u8
            })
            .collect();
        fs::write(source.join("save.dat"), &payload).unwrap();
        let task = ArchiveTask {
            id: "size-overwrite-test".into(),
            name: "SizeOverwriteTest".into(),
            source_dir: source.to_string_lossy().into_owned(),
            source_files: Vec::new(),
            archive_dir: target.to_string_lossy().into_owned(),
            follow_global: false,
            preset_id: None,
            interval_value: 1,
            interval_unit: IntervalUnit::Seconds,
            retention_count: 30,
            retention_size_mib: 1,
            retention_policy: RetentionPolicy::Overwrite,
            game_exe: None,
            enabled: true,
            mute_count_limit_warnings: false,
            mute_size_limit_warnings: false,
            last_archive: None,
            last_error: None,
            limit_reached: false,
            limit_warning: None,
        };

        let first = write_archive(&task).unwrap();
        assert!(first.record.is_some());
        assert!(first.limit_warning.is_none());

        thread::sleep(Duration::from_millis(5));
        let second = write_archive(&task).unwrap();
        assert!(second.record.is_some());
        let warning = second.limit_warning.expect("size limit warning");
        assert!(matches!(warning.kind, LimitKind::Size));
        assert!(!warning.paused);
        assert_eq!(warning.limit, 1024 * 1024);
        assert!(warning.current >= warning.limit);
        assert_eq!(second.overwritten_paths.len(), 1);
        let task_dir = target.join("SizeOverwriteTest");
        assert_eq!(managed_archives(&task_dir).unwrap().len(), 1);
    }

    #[test]
    fn pause_policy_stops_archiving_at_the_count_limit() {
        let fixture = tempfile::tempdir().unwrap();
        let source = fixture.path().join("source");
        let target = fixture.path().join("target");
        fs::create_dir(&source).unwrap();
        fs::write(source.join("save.dat"), b"save").unwrap();
        let task = ArchiveTask {
            id: "pause-test".into(),
            name: "PauseTest".into(),
            source_dir: source.to_string_lossy().into_owned(),
            source_files: Vec::new(),
            archive_dir: target.to_string_lossy().into_owned(),
            follow_global: false,
            preset_id: None,
            interval_value: 1,
            interval_unit: IntervalUnit::Seconds,
            retention_count: 1,
            retention_size_mib: 0,
            retention_policy: RetentionPolicy::Pause,
            game_exe: None,
            enabled: true,
            mute_count_limit_warnings: false,
            mute_size_limit_warnings: false,
            last_archive: None,
            last_error: None,
            limit_reached: false,
            limit_warning: None,
        };

        let first = write_archive(&task).unwrap();
        assert!(first.record.is_some());
        let warning = first.limit_warning.unwrap();
        assert!(matches!(warning.kind, LimitKind::Count));
        assert!(warning.paused);
        assert_eq!((warning.current, warning.limit), (1, 1));

        let second = write_archive(&task).unwrap();
        assert!(second.record.is_none());
        assert!(second.limit_warning.is_some());
        let task_dir = target.join("PauseTest");
        assert_eq!(managed_archives(&task_dir).unwrap().len(), 1);
    }

    #[test]
    fn selected_files_archive_alongside_a_folder_or_on_their_own() {
        let fixture = tempfile::tempdir().unwrap();
        let source = fixture.path().join("source");
        let outside = fixture.path().join("outside");
        let target = fixture.path().join("target");
        fs::create_dir(&source).unwrap();
        fs::create_dir(&outside).unwrap();
        let save = source.join("save.dat");
        let extra = outside.join("extra.cfg");
        fs::write(&save, b"save").unwrap();
        fs::write(&extra, b"extra").unwrap();
        let task = ArchiveTask {
            id: "files-test".into(),
            name: "FilesTest".into(),
            source_dir: source.to_string_lossy().into_owned(),
            source_files: vec![
                save.to_string_lossy().into_owned(),
                extra.to_string_lossy().into_owned(),
            ],
            archive_dir: target.to_string_lossy().into_owned(),
            follow_global: false,
            preset_id: None,
            interval_value: 1,
            interval_unit: IntervalUnit::Seconds,
            retention_count: 10,
            retention_size_mib: 0,
            retention_policy: RetentionPolicy::Overwrite,
            game_exe: None,
            enabled: false,
            mute_count_limit_warnings: false,
            mute_size_limit_warnings: false,
            last_archive: None,
            last_error: None,
            limit_reached: false,
            limit_warning: None,
        };
        let record = write_archive(&task).unwrap().record.unwrap();
        let zip = ZipArchive::new(File::open(record.path).unwrap()).unwrap();
        let names: Vec<_> = zip.file_names().map(str::to_string).collect();
        assert_eq!(names.iter().filter(|name| *name == "save.dat").count(), 1);
        assert!(names.iter().any(|name| name == "extra.cfg"));

        let files_only = ArchiveTask {
            id: "files-only".into(),
            name: "FilesOnly".into(),
            source_dir: String::new(),
            source_files: vec![extra.to_string_lossy().into_owned()],
            archive_dir: target.to_string_lossy().into_owned(),
            follow_global: false,
            preset_id: None,
            interval_value: 1,
            interval_unit: IntervalUnit::Seconds,
            retention_count: 10,
            retention_size_mib: 0,
            retention_policy: RetentionPolicy::Overwrite,
            game_exe: None,
            enabled: false,
            mute_count_limit_warnings: false,
            mute_size_limit_warnings: false,
            last_archive: None,
            last_error: None,
            limit_reached: false,
            limit_warning: None,
        };
        let record = write_archive(&files_only).unwrap().record.unwrap();
        let zip = ZipArchive::new(File::open(record.path).unwrap()).unwrap();
        assert!(zip.file_names().any(|name| name == "extra.cfg"));
    }

    #[test]
    fn deleting_a_task_removes_only_its_owned_archive_folders() {
        let fixture = tempfile::tempdir().unwrap();
        let target = fixture.path().join("target");
        let owned = target.join("Owned");
        let renamed = target.join("Owned (2)");
        let other = target.join("Other");
        let unowned = target.join("Manual");
        for folder in [&owned, &renamed, &other, &unowned] {
            fs::create_dir_all(folder).unwrap();
            fs::write(folder.join("archive.zip"), b"zip").unwrap();
        }
        fs::write(owned.join(TASK_MARKER), "task-a").unwrap();
        fs::write(renamed.join(TASK_MARKER), "task-a").unwrap();
        fs::write(other.join(TASK_MARKER), "task-b").unwrap();
        fs::write(unowned.join("keep.txt"), b"keep").unwrap();

        let removed = remove_task_archive_folders(&target, "task-a").unwrap();
        assert_eq!(removed.len(), 2);
        assert!(!owned.exists());
        assert!(!renamed.exists());
        assert!(other.join("archive.zip").exists());
        assert!(unowned.join("keep.txt").exists());
    }
}
