use std::{
    collections::{HashMap, HashSet},
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
    thread,
    time::{Duration, Instant},
};

use chrono::{DateTime, Local, Utc};
use serde::{Deserialize, Serialize};
use sysinfo::{ProcessesToUpdate, System};
use tauri::{
    AppHandle, Manager, State, WindowEvent,
    menu::{Menu, MenuItem},
    tray::{MouseButton, TrayIconBuilder, TrayIconEvent},
};
use tauri_plugin_autostart::ManagerExt as AutostartManagerExt;
use tempfile::NamedTempFile;
use uuid::Uuid;
use walkdir::WalkDir;
use zip::{CompressionMethod, ZipArchive, ZipWriter, write::SimpleFileOptions};

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ArchiveTask {
    id: String,
    name: String,
    source_dir: String,
    archive_dir: String,
    interval_minutes: u32,
    retention_count: u32,
    game_exe: Option<String>,
    enabled: bool,
    #[serde(default)]
    last_archive: Option<DateTime<Utc>>,
    #[serde(default)]
    last_error: Option<String>,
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
}

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AppData {
    tasks: Vec<ArchiveTask>,
    history: Vec<ArchiveRecord>,
}

struct AppState {
    file: PathBuf,
    data: Mutex<AppData>,
    busy: Mutex<HashSet<String>>,
}

impl AppState {
    fn save(&self) -> Result<(), String> {
        let data = self.data.lock().map_err(|_| "配置锁定失败".to_string())?;
        let bytes = serde_json::to_vec_pretty(&*data).map_err(|e| e.to_string())?;
        let parent = self.file.parent().ok_or("配置目录无效")?;
        fs::create_dir_all(parent).map_err(|e| format!("无法创建配置目录：{e}"))?;
        let mut temp = NamedTempFile::new_in(parent).map_err(|e| format!("无法写入配置：{e}"))?;
        temp.write_all(&bytes)
            .map_err(|e| format!("无法写入配置：{e}"))?;
        temp.persist(&self.file)
            .map_err(|e| format!("无法保存配置：{}", e.error))?;
        Ok(())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ViewState {
    tasks: Vec<ArchiveTask>,
    history: Vec<ArchiveRecord>,
    autostart: bool,
}

fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

#[tauri::command]
fn get_state(app: AppHandle, state: State<'_, AppState>) -> Result<ViewState, String> {
    let data = state.data.lock().map_err(|_| "配置锁定失败".to_string())?;
    let autostart = app.autolaunch().is_enabled().unwrap_or(false);
    Ok(ViewState {
        tasks: data.tasks.clone(),
        history: data.history.clone(),
        autostart,
    })
}

#[tauri::command]
fn save_task(task: ArchiveTask, state: State<'_, AppState>) -> Result<(), String> {
    if task.name.trim().is_empty() {
        return Err("请填写任务名称".into());
    }
    if task.interval_minutes == 0 {
        return Err("归档间隔至少为 1 分钟".into());
    }
    if task.retention_count == 0 {
        return Err("至少保留 1 份归档".into());
    }
    let source = fs::canonicalize(&task.source_dir).map_err(|e| format!("源目录无效：{e}"))?;
    let target = PathBuf::from(&task.archive_dir);
    fs::create_dir_all(&target).map_err(|e| format!("无法创建归档目录：{e}"))?;
    let target = fs::canonicalize(target).map_err(|e| format!("归档目录无效：{e}"))?;
    if !source.is_dir() {
        return Err("源路径必须是一个目录".into());
    }
    if target.starts_with(&source) {
        return Err("归档目录不能位于源目录内部".into());
    }
    if let Some(game_exe) = &task.game_exe {
        if !game_exe.is_empty() && !Path::new(game_exe).is_file() {
            return Err("游戏程序路径无效".into());
        }
    }

    let mut data = state.data.lock().map_err(|_| "配置锁定失败".to_string())?;
    if let Some(existing) = data
        .tasks
        .iter_mut()
        .find(|existing| existing.id == task.id)
    {
        *existing = task;
    } else {
        data.tasks.push(task);
    }
    drop(data);
    state.save()
}

#[tauri::command]
fn set_task_enabled(id: String, enabled: bool, state: State<'_, AppState>) -> Result<(), String> {
    let mut data = state.data.lock().map_err(|_| "配置锁定失败".to_string())?;
    let task = data
        .tasks
        .iter_mut()
        .find(|task| task.id == id)
        .ok_or("找不到该任务")?;
    task.enabled = enabled;
    drop(data);
    state.save()
}

#[tauri::command]
fn delete_task(id: String, state: State<'_, AppState>) -> Result<(), String> {
    let mut data = state.data.lock().map_err(|_| "配置锁定失败".to_string())?;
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
fn set_autostart(enabled: bool, app: AppHandle) -> Result<(), String> {
    if enabled {
        app.autolaunch()
            .enable()
            .map_err(|e| format!("无法启用开机自启：{e}"))
    } else {
        app.autolaunch()
            .disable()
            .map_err(|e| format!("无法关闭开机自启：{e}"))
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

fn perform_archive(app: &AppHandle, task_id: &str) -> Result<ArchiveRecord, String> {
    let state = app.state::<AppState>();
    {
        let mut busy = state
            .busy
            .lock()
            .map_err(|_| "归档状态锁定失败".to_string())?;
        if !busy.insert(task_id.to_string()) {
            return Err("该任务正在归档".into());
        }
    }

    let task = {
        let data = state.data.lock().map_err(|_| "配置锁定失败".to_string())?;
        data.tasks
            .iter()
            .find(|task| task.id == task_id)
            .cloned()
            .ok_or_else(|| "找不到该任务".to_string())
    };

    let result = task.and_then(|task| write_archive(&task).map(|record| (task, record)));
    if let Ok((task, record)) = &result {
        if let Ok(mut data) = state.data.lock() {
            if let Some(saved_task) = data
                .tasks
                .iter_mut()
                .find(|saved_task| saved_task.id == task.id)
            {
                saved_task.last_archive = Some(record.created_at);
                saved_task.last_error = None;
            }
            data.history.insert(0, record.clone());
            data.history.truncate(100);
        }
    } else if let Ok(mut data) = state.data.lock() {
        if let Some(saved_task) = data
            .tasks
            .iter_mut()
            .find(|saved_task| saved_task.id == task_id)
        {
            saved_task.last_error = Some(
                result
                    .as_ref()
                    .err()
                    .cloned()
                    .unwrap_or_else(|| "归档失败".into()),
            );
        }
    }
    if let Ok(mut busy) = state.busy.lock() {
        busy.remove(task_id);
    }
    let _ = state.save();
    result.map(|(_, record)| record)
}

fn write_archive(task: &ArchiveTask) -> Result<ArchiveRecord, String> {
    let source = fs::canonicalize(&task.source_dir).map_err(|e| format!("源目录无效：{e}"))?;
    let target = PathBuf::from(&task.archive_dir);
    fs::create_dir_all(&target).map_err(|e| format!("无法创建归档目录：{e}"))?;
    let target = fs::canonicalize(target).map_err(|e| format!("归档目录无效：{e}"))?;
    if target.starts_with(&source) {
        return Err("归档目录不能位于源目录内部".into());
    }
    let task_dir = target.join(&task.id);
    fs::create_dir_all(&task_dir).map_err(|e| format!("无法创建任务归档目录：{e}"))?;
    let timestamp = Local::now().format("%Y%m%d-%H%M%S-%3f").to_string();
    let filename = format!("{timestamp}.zip");
    let destination = task_dir.join(filename);
    let temp = NamedTempFile::new_in(&task_dir).map_err(|e| format!("无法创建临时归档：{e}"))?;
    let mut zip = ZipWriter::new(temp);
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

    for entry in WalkDir::new(&source).min_depth(1).follow_links(false) {
        let entry = entry.map_err(|e| format!("读取源目录失败：{e}"))?;
        if entry.file_type().is_symlink() {
            continue;
        }
        let relative = entry
            .path()
            .strip_prefix(&source)
            .map_err(|e| e.to_string())?;
        let name = relative.to_string_lossy().replace('\\', "/");
        if entry.file_type().is_dir() {
            zip.add_directory(format!("{name}/"), options)
                .map_err(|e| format!("写入 ZIP 失败：{e}"))?;
        } else if entry.file_type().is_file() {
            zip.start_file(name, options)
                .map_err(|e| format!("写入 ZIP 失败：{e}"))?;
            let mut file = File::open(entry.path())
                .map_err(|e| format!("无法读取文件 {}：{e}", entry.path().display()))?;
            std::io::copy(&mut file, &mut zip).map_err(|e| format!("归档文件失败：{e}"))?;
        }
    }

    let temp = zip.finish().map_err(|e| format!("完成 ZIP 失败：{e}"))?;
    validate_archive(temp.path())?;
    let temp = temp
        .persist(&destination)
        .map_err(|e| format!("保存 ZIP 失败：{}", e.error))?;
    let size_bytes = temp.metadata().map_err(|e| e.to_string())?.len();
    drop(temp);
    prune_archives(&task_dir, task.retention_count);

    Ok(ArchiveRecord {
        id: Uuid::new_v4().to_string(),
        task_id: task.id.clone(),
        task_name: task.name.clone(),
        path: destination.to_string_lossy().into_owned(),
        created_at: Utc::now(),
        size_bytes,
    })
}

fn validate_archive(path: &Path) -> Result<(), String> {
    let file = File::open(path).map_err(|e| format!("无法校验 ZIP：{e}"))?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("ZIP 校验失败：{e}"))?;
    let mut buffer = [0_u8; 64 * 1024];
    for index in 0..archive.len() {
        let mut entry = archive
            .by_index(index)
            .map_err(|e| format!("ZIP 校验失败：{e}"))?;
        if !entry.is_dir() {
            while entry
                .read(&mut buffer)
                .map_err(|e| format!("ZIP 数据校验失败：{e}"))?
                != 0
            {}
        }
    }
    Ok(())
}

fn prune_archives(directory: &Path, retention_count: u32) {
    let mut archives: Vec<_> = fs::read_dir(directory)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|entry| {
            entry
                .path()
                .extension()
                .is_some_and(|extension| extension == "zip")
        })
        .collect();
    archives.sort_by_key(|entry| entry.file_name());
    let remove_count = archives.len().saturating_sub(retention_count as usize);
    for entry in archives.into_iter().take(remove_count) {
        let _ = fs::remove_file(entry.path());
    }
}

fn scheduler(app: AppHandle) {
    thread::spawn(move || {
        let mut system = System::new();
        let mut next_runs: HashMap<String, Instant> = HashMap::new();
        let mut was_running: HashMap<String, bool> = HashMap::new();
        loop {
            let tasks = {
                let state = app.state::<AppState>();
                state
                    .data
                    .lock()
                    .map(|data| data.tasks.clone())
                    .unwrap_or_default()
            };
            system.refresh_processes(ProcessesToUpdate::All, true);
            for task in tasks {
                if !task.enabled {
                    next_runs.remove(&task.id);
                    was_running.remove(&task.id);
                    continue;
                }
                let game_running = task
                    .game_exe
                    .as_deref()
                    .is_none_or(|path| process_matches(&system, path));
                let previously_running = was_running
                    .insert(task.id.clone(), game_running)
                    .unwrap_or(false);
                let due = next_runs
                    .get(&task.id)
                    .is_none_or(|instant| Instant::now() >= *instant);
                let should_archive = if task.game_exe.is_some() {
                    (game_running && (!previously_running || due))
                        || (!game_running && previously_running)
                } else {
                    due
                };
                if should_archive {
                    let _ = perform_archive(&app, &task.id);
                    next_runs.insert(
                        task.id.clone(),
                        Instant::now() + Duration::from_secs(task.interval_minutes as u64 * 60),
                    );
                }
            }
            thread::sleep(Duration::from_secs(3));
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
            let config_dir = executable_dir.join("data");
            fs::create_dir_all(&config_dir)?;
            let file = config_dir.join("tasks.json");
            let data = if file.exists() {
                serde_json::from_slice(&fs::read(&file)?).unwrap_or_default()
            } else {
                AppData::default()
            };
            app.manage(AppState {
                file,
                data: Mutex::new(data),
                busy: Mutex::new(HashSet::new()),
            });

            let show = MenuItem::with_id(app, "show", "打开主界面", true, None::<&str>)?;
            let pause = MenuItem::with_id(app, "pause", "暂停全部任务", true, None::<&str>)?;
            let resume = MenuItem::with_id(app, "resume", "恢复全部任务", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &pause, &resume, &quit])?;
            TrayIconBuilder::new()
                .tooltip("SaveBackup")
                .icon(app.default_window_icon().ok_or("找不到托盘图标")?.clone())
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

            if let Some(window) = app.get_webview_window("main") {
                if std::env::args().any(|arg| arg == "--hidden") {
                    let _ = window.hide();
                }
                let window_for_close = window.clone();
                window.on_window_event(move |event| {
                    if let WindowEvent::CloseRequested { api, .. } = event {
                        api.prevent_close();
                        let _ = window_for_close.hide();
                    }
                });
            }
            scheduler(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_state,
            save_task,
            set_task_enabled,
            delete_task,
            archive_now,
            set_autostart
        ])
        .run(tauri::generate_context!())
        .expect("error while running game archive");
}
