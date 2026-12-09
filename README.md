# SaveBackup

一个 Windows 桌面工具，用于定时创建游戏存档目录的 ZIP 归档。应用使用 Tauri 2、Rust 和 React/TypeScript。

## 功能

- 为多个存档目录分别设置归档位置、间隔和保留份数
- 可选监视一个游戏程序，检测到游戏运行时立即归档，退出后再归档一次
- 归档写入临时文件并读取校验，校验成功后才保存正式 ZIP
- 托盘常驻、关闭窗口后隐藏、开机自启和任务状态持久化
- 最近 100 份归档记录

## Windows 开发环境

- Rust stable MSVC toolchain
- Visual Studio 2022 Build Tools，包含 Desktop development with C++
- WebView2 Runtime
- Node.js 20.19+ 或 22.12+

## 开发

```powershell
npm install
npm run tauri dev
```

## 打包便携版

```powershell
npm run package:portable
```

便携版 ZIP 输出到 `portable-release/`。程序不需要安装，解压后运行 `SaveBackup.exe`。任务配置和记录保存在程序旁边的 `data/` 文件夹中，因此整个目录可以一起迁移。启用开机自启后，请保持程序目录位置不变。Windows 需要 WebView2 Runtime。

## 数据位置

任务配置和归档记录保存在 `SaveBackup.exe` 旁边的 `data/` 文件夹中。归档 ZIP 保存在每条任务指定的目录下，以任务 ID 分开存储。
