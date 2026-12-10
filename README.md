# GameSave Archiver

**English** | [简体中文](README.zh-CN.md)

GameSave Archiver is a lightweight Windows desktop app for automatically backing up game save folders. It creates timestamped ZIP archives on a schedule or while a selected game process is running.

## Features

- Create separate backup tasks for multiple save folders.
- Archive an entire save folder, selected individual files, or both in one task.
- Schedule backups every few seconds, minutes, or hours.
- Optionally monitor a selected game executable and archive when it starts, periodically while it runs, and once more when it exits.
- Choose a destination folder for each task or reuse named archive presets.
- Limit retained archives by both count and total size, and choose whether reaching a limit overwrites the oldest archive or pauses the task.
- Show a persistent home-page warning and a Windows notification when a task reaches its limit, including a warning that older archives will be overwritten if nothing is done. Count and size reminders can be muted independently per task.
- Send Windows notifications under the GameSave Archiver name. The app creates a Start Menu shortcut with its AppUserModelID on first run.
- Validate each ZIP before keeping it and preserve source file modification times.
- Keep running in the Windows notification area, with optional silent startup at sign-in.
- Browse history by task and choose whether deleting history also deletes its ZIP files.
- Switch between light and dark themes and adjust the interface scale.
- Use the interface in Simplified Chinese or English; new installations follow the Windows display language on first launch.

## Download and run

Download the latest portable ZIP from the repository's **Releases** page, extract it to a writable folder, and run `GameSaveArchiver.exe`. No installer is required.

Windows needs the Microsoft Edge WebView2 Runtime. Many Windows systems already include it.

Keep the extracted folder in a stable location if startup at sign-in is enabled. If you move the app, turn startup off and on again from Settings.

## Getting started

1. Select **New task** and enter a task name.
2. Choose the folder that contains the game's save files, or add individual files with **Select files**. A task can archive a folder, selected files, or both.
3. Choose a named preset or leave **Follow global settings** turned off to configure this task independently.
4. Set the backup interval, retention limits, and what happens when a limit is reached.
5. Optionally select the game's `.exe` to enable process monitoring.
6. Save the task, then select **Enable automatic** or **Enable schedule**.

When a monitored task has no archive folder configured, saving prompts you to choose one. The game process status is shown on its task card. Each task card also lists the save source folder and that task's archive folder, each with a button that opens it in File Explorer. **Archive now** always creates a manual backup, independently of automatic monitoring or the schedule.

In **Settings**, create named archive presets and choose the language, startup, theme, and interface scale options. Tasks that follow a preset use its current values, so edits to that preset apply to those tasks. The bottom of **Settings** shows the app version and a link to the GitHub repository.

## Archive layout and retention

On first launch the archive folder defaults to the `archived` folder beside `GameSaveArchiver.exe`, so no folder has to be picked before the first task. Change it in **Settings** or per task.

Each task writes archives to a folder named after the task inside its selected archive directory. If that folder name is already owned by another task, a numbered folder is used. Deleting a task also removes its owned archive folders and all ZIP files inside them.

Archives are timestamped ZIP files. A new archive is validated before it is retained. Set the size limit to `0` to disable it. ZIP files created by other tools are left alone.

For **When a limit is reached**, the default **Overwrite the oldest archive and continue** behavior removes the oldest managed ZIP files until both the configured count and total-size limits are met. Reaching either limit still raises a persistent warning on the home page and a Windows notification explaining that the oldest archives will be overwritten if nothing is done. Choose **Pause the task and warn** instead to keep every existing archive: the task stops before creating an archive that would exceed either limit, is paused, and raises the same warning and notification. Clean up old archives or raise the limits before enabling the task again.

## History

The history page first groups records by task. Each task row has shortcuts that open the save source folder and that task's archive folder. Open a task to browse its backups, open a ZIP with the Windows default app, delete one record, clear that task's history, or clear all history. Records whose ZIP files were removed by retention cleanup are marked as overwritten.

By default, deleting history removes only its record. Change **Settings → Delete archive records** to also delete the corresponding ZIP files. File deletion cannot be undone.

Deleting a task and clearing all history always ask for confirmation. Whether deleting a single record asks first can be toggled separately under **Settings → Delete archive records → Show a confirmation prompt before deleting a single record**.

## Data and privacy

Task configuration, presets, theme, language, interface scale, and archive history are stored in a `data` folder beside `GameSaveArchiver.exe`. Keep this folder with the executable when moving the portable app.

GameSave Archiver does not upload save files or configuration. Archives are written to the locations selected in each task or preset.

## Build from source

### Requirements

- Windows 10 or later
- Node.js 20.19+ or 22.12+
- Rust stable with the MSVC toolchain
- Visual Studio 2022 Build Tools with **Desktop development with C++**
- Microsoft Edge WebView2 Runtime

### Development

```powershell
npm install
npm run tauri dev
```

### Production build

Build the desktop executable without an installer:

```powershell
npm run tauri build -- --no-bundle
```

Create a portable ZIP containing only the executable:

```powershell
npm run package:portable
```

The package is written to `portable-release/`. Build output and Rust dependencies are kept in the ignored `src-tauri/target/` directory.

### App icon

`app-icon.png` is the icon source. Regenerate it with the bundled Python script, then expand it to every platform size:

```powershell
python scripts/generate-icon.py
npm run tauri icon app-icon.png
```

## Tech stack

- [Tauri 2](https://tauri.app/) and Rust for the desktop shell, archive worker, process monitoring, and Windows integration.
- React and TypeScript for the interface.
- ZIP archives are created and validated locally.

## License

This project is released into the public domain under [The Unlicense](LICENSE). You may use, modify, and distribute it for any purpose, without conditions or attribution.
