export type Language = "zh-CN" | "en";

export type Translate = (
  source: string,
  vars?: Record<string, string | number>,
) => string;

const english: Record<string, string> = {
  "归档任务": "Tasks",
  "归档记录": "History",
  "设置": "Settings",
  "工作区": "Workspace",
  "主菜单": "Main menu",
  "安全地保存每一次进度": "Safely preserve every step",
  "你的游戏存档": "Your game saves",
  "自动归档游戏存档，重要进度随时可回溯。":
    "Automatically archive game saves so important progress is always recoverable.",
  "共 {count} 条记录": "{count} records",
  "{current} / {limit} 份": "{current} / {limit} archives",
  "。": ".",
  "先选择任务，再查看对应的归档记录。":
    "Select a task to view its archive history.",
  "关闭": "Close",
  "新建任务": "New task",
  "返回任务列表": "Back to tasks",
  "清除全部": "Clear all",
  "后台服务正常": "Service running",
  "v{version} · 后台服务正常": "v{version} · Service running",
  "浅色模式": "Light mode",
  "深色模式": "Dark mode",
  "已达归档上限，任务已暂停": "Limit reached · task paused",
  "已达归档上限，正在覆盖早期存档":
    "Limit reached · overwriting oldest archives",
  "定时归档已启用": "Scheduled archiving enabled",
  "定时归档已暂停": "Scheduled archiving paused",
  "正在检测游戏进程": "Checking game process",
  "自动监视已暂停": "Game monitoring paused",
  "自动监视已启用 · 游戏运行中":
    "Game monitoring enabled · game running",
  "自动监视已启用 · 等待游戏启动":
    "Game monitoring enabled · waiting for game",
  "尚无归档": "No archives yet",
  "请选择": "Select",
  "归档间隔": "Archive interval",
  "间隔单位": "Interval unit",
  "秒": "sec",
  "分钟": "min",
  "小时": "hr",
  "保留归档份数": "Archives to keep",
  "归档总大小上限（MiB）": "Total size limit (MiB)",
  "0 表示不限制总大小。": "0 means unlimited.",
  "达到上限后": "When a limit is reached",
  "覆盖最早的归档并继续": "Overwrite the oldest archive and continue",
  "强制暂停任务并提醒": "Pause the task and warn",
  "达到份数或总大小上限时不再创建新归档，并暂停该任务，等待手动处理。":
    "Stop creating archives and pause the task when either limit is reached, then wait for manual action.",
  "达到份数或总大小上限时自动删除最早的归档，为新归档让出空间；达到上限时会发送提醒。":
    "Delete the oldest archives to make room when either limit is reached, and warn when the limit is reached.",
  "选择存档源目录": "Choose save source folder",
  "选择归档保存目录": "Choose archive destination folder",
  "选择默认归档目录": "Choose default archive folder",
  "选择游戏程序": "Choose game executable",
  "Windows 程序": "Windows programs",
  "选择要额外归档的文件": "Choose additional files to archive",
  "为当前任务选择归档目录": "Choose an archive folder for this task",
  "所有任务": "all tasks",
  "并删除对应的 ZIP 文件": " and delete the matching ZIP files",
  "，保留 ZIP 文件": ", keep the ZIP files",
  "清除{scope}的 {count} 条记录{action}？":
    "Clear {count} records for {scope}{action}?",
  "已清除 {removed} 条记录，有 {failed} 个 ZIP 文件无法删除，相关记录已保留。":
    "Cleared {removed} records. {failed} ZIP files could not be deleted, so their records were kept.",
  "任务“{name}”": "task \"{name}\"",
  "达到归档上限": "Archive limit reached",
  "当前进度": "Progress",
  "清理旧归档、调整上限，或在设置中改为“覆盖最早的归档并继续”后，可重新启用该任务。":
    "Clean up old archives, raise the limits, or switch to overwrite mode in Settings, then re-enable the task.",
  "任务仍在继续归档；如不处理，最早期的存档会被自动删除。清理旧归档或调高上限后，可继续保留更多存档。":
    "The task is still archiving. If you do nothing, the oldest archives will be deleted automatically. Clean up old archives or raise the limits to keep more.",
  "我已确认": "Got it",
  "不再提醒": "Don't remind again",
  "份数达到上限时提醒": "Warn at the count limit",
  "容量达到上限时提醒": "Warn at the size limit",
  "份数提醒已关闭": "Count warnings off",
  "容量提醒已关闭": "Size warnings off",
  "任务“{name}”归档失败：{error}":
    "Task \"{name}\" archiving failed: {error}",
  "任务“{name}”：{message}": "Task \"{name}\": {message}",
  "已达到归档份数上限（{limit} 份），任务已自动暂停。":
    "Archive count limit reached ({limit}). The task was paused automatically.",
  "已达到归档份数上限（{limit} 份），如不处理，最早期的存档将被覆盖。":
    "Archive count limit reached ({limit}). Older archives will be overwritten if no action is taken.",
  "已达到归档总大小上限（{limit} MiB），任务已自动暂停。":
    "Archive size limit reached ({limit} MiB). The task was paused automatically.",
  "已达到归档总大小上限（{limit} MiB），如不处理，最早期的存档将被覆盖。":
    "Archive size limit reached ({limit} MiB). Older archives will be overwritten if no action is taken.",
  "任务列表": "Task list",
  "管理你的存档归档计划": "Manage your archive schedules",
  "刷新": "Refresh",
  "准备好守护你的游戏进度了吗？": "Ready to protect your game progress?",
  "创建第一个归档任务，选择存档文件夹和保存位置。":
    "Create your first task by choosing a save folder and destination.",
  "创建第一个任务": "Create first task",
  "正在运行": "Running",
  "已创建归档": "Archives",
  "自动验证归档": "Automatic validation",
  "每份 ZIP 完成后都会检查完整性":
    "Every ZIP is checked for integrity after creation.",
  "进程监视": "Process monitor",
  "定时任务": "Scheduled",
  "未指定源目录，仅归档指定文件":
    "No source folder; selected files only",
  "打开存档源目录": "Open save source folder",
  "打开该任务的归档文件夹": "Open this task's archive folder",
  "每 {value} {unit}": "Every {value} {unit}",
  "最多 {count} 份": "Up to {count} archives",
  " · 达上限暂停": " · pause at limit",
  " · 达上限覆盖": " · overwrite at limit",
  "{count} 个指定文件": "{count} selected files",
  "默认预设": "Default preset",
  "上次归档 {date}": "Last archive {date}",
  "最近失败：{error}": "Last error: {error}",
  "手动立即归档": "Archive now",
  "暂停由游戏进程触发的自动归档":
    "Pause process-triggered automatic archiving",
  "启用由游戏进程触发的自动归档":
    "Enable process-triggered automatic archiving",
  "暂停定时归档": "Pause scheduled archiving",
  "启用定时归档": "Enable scheduled archiving",
  "暂停自动": "Pause auto",
  "暂停定时": "Pause schedule",
  "启用自动": "Enable auto",
  "启用定时": "Enable schedule",
  "编辑任务": "Edit task",
  "删除任务": "Delete task",
  "删除任务“{name}”？该任务的专属归档文件夹及其中所有 ZIP 文件也会被删除，此操作无法撤销。":
    "Delete task \"{name}\"? Its dedicated archive folder and every ZIP file inside will also be deleted. This cannot be undone.",
  "完成的归档会按任务显示在这里":
    "Completed archives are grouped by task here",
  "最近归档 {date}": "Last archive {date}",
  "{count} 条记录": "{count} records",
  "清除此任务记录": "Clear this task's history",
  "这个任务目前没有归档记录":
    "This task has no archive records yet",
  "打开归档文件": "Open archive file",
  "删除归档记录": "Delete archive records",
  "删除这条记录和磁盘上的 ZIP 文件？此操作无法撤销。":
    "Delete this record and its ZIP file? This cannot be undone.",
  "删除这条归档记录？磁盘上的 ZIP 文件会保留。":
    "Delete this archive record? The ZIP file will be kept.",
  "已被覆盖": "Overwritten",
  "该归档文件已被后续归档覆盖，此记录仅保留历史信息。":
    "This ZIP file was replaced by a newer archive; the record is kept for history only.",
  "加载更多记录": "Load more",
  "界面缩放": "Interface scale",
  "调整窗口内文字和控件的整体大小":
    "Adjust the size of text and controls",
  "开机自启": "Start at sign-in",
  "登录 Windows 时在后台启动 GameSave Archiver":
    "Launch GameSave Archiver in the background when you sign in to Windows",
  "已开启": "On",
  "已关闭": "Off",
  "删除方式": "Delete behavior",
  "删除记录时也会删除对应的 ZIP 文件。":
    "Deleting a record also deletes its ZIP file.",
  "删除记录只会移除列表条目，ZIP 文件会保留。":
    "Deleting a record removes only the list entry; the ZIP file is kept.",
  "仅删除记录，保留 ZIP": "Delete record only, keep ZIP",
  "删除记录并删除 ZIP": "Delete record and ZIP",
  "删除单条记录前显示确认提示":
    "Show a confirmation prompt before deleting a single record",
  "仅对删除单条归档记录生效；清除全部记录和删除任务始终需要确认。":
    "Only applies to deleting a single archive record. Clearing records and deleting tasks always require confirmation.",
  "清除归档记录": "Clear archive records",
  "确认清除": "Clear",
  "确认删除": "Delete",
  "归档预设": "Archive presets",
  "为不同游戏设置并复用目录和保留规则":
    "Create reusable folder and retention rules for different games",
  "新建预设": "New preset",
  "当前预设": "Current preset",
  "新预设": "New preset",
  "预设名称": "Preset name",
  "归档目录": "Archive folder",
  "选择全局归档目录": "Choose the global archive folder",
  "浏览": "Browse",
  "清除路径": "Clear path",
  "已保存": "Saved",
  "保存预设": "Save preset",
  "关于": "About",
  "版本信息与项目仓库": "Version information and project repository",
  "版本号": "Version",
  "未知": "Unknown",
  "GameSave Archiver 会在后台持续运行":
    "GameSave Archiver keeps running in the background",
  "任务配置保存在本机": "Task configuration is stored locally",
  "语言": "Language",
  "界面语言": "Interface language",
  "切换语言后立即生效": "Changes apply immediately",
  "简体中文": "简体中文",
  "English": "English",
  "编辑归档任务": "Edit archive task",
  "新建归档任务": "New archive task",
  "配置存档来源和自动归档方式":
    "Configure the save source and automatic archiving",
  "任务名称": "Task name",
  "例如：艾尔登法环": "e.g. Elden Ring",
  "存档源目录": "Save source folder",
  "（可选）": " (optional)",
  "选择游戏存档所在文件夹":
    "Choose the folder containing game saves",
  "整个文件夹会被归档。也可以不选文件夹，只添加下方的个别文件。":
    "The whole folder is archived. You can also skip the folder and add individual files below.",
  "指定归档文件（可选）": "Archive files (optional)",
  "可添加文件夹之外、或需要单独确认的个别文件。":
    "Add individual files outside the folder, or files you want to track separately.",
  "选择文件": "Choose files",
  "移除这个文件": "Remove this file",
  "移除 {file}": "Remove {file}",
  "跟随全局配置": "Follow global settings",
  "当前预设尚未设置归档目录。点击保存后会弹出目录选择框。":
    "The current preset has no archive folder. Saving will prompt you to choose one.",
  "归档保存目录": "Archive destination",
  "选择 ZIP 归档的保存位置":
    "Choose where ZIP archives are saved",
  "跟随游戏启动（可选）": "Launch with game (optional)",
  "选择游戏 .exe，留空则按间隔归档":
    "Choose the game .exe; leave empty to archive on a schedule",
  "选择程序": "Choose program",
  "检测到游戏运行时开始归档，游戏退出后再保存一份。":
    "Start archiving when the game is running, and save once more after it exits.",
  "取消": "Cancel",
  "保存任务": "Save task",
  "需要选择归档目录": "Choose an archive folder",
  "当前预设没有归档目录。选择一个文件夹后即可保存任务。":
    "The current preset has no archive folder. Choose one to save the task.",
  "返回任务": "Back to task",
  "选择目录": "Choose folder",
  "个": "",
  "份": "",
};

export function translator(language: Language): Translate {
  return (source, vars) => {
    let text = language === "en" ? (english[source] ?? source) : source;
    if (vars) {
      for (const [key, value] of Object.entries(vars)) {
        text = text.split(`{${key}}`).join(String(value));
      }
    }
    return text;
  };
}

export function localeOf(language: Language) {
  return language === "en" ? "en-US" : "zh-CN";
}
