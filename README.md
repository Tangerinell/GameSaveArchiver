# SaveBackup

一个 Windows 桌面工具，用于定时创建游戏存档目录的 ZIP 归档。应用使用 Tauri 2、Rust 和 React/TypeScript。

## 功能

- 为多个存档目录分别设置归档位置、间隔和保留份数
- 可选监视一个游戏程序，检测到游戏运行时立即归档，退出后再归档一次
- 显示所选游戏进程是否运行，并区分自动归档与定时归档的启停操作
- 归档写入临时文件并读取校验，校验成功后才保存正式 ZIP
- 托盘常驻、关闭窗口后隐藏、开机自启和任务状态持久化
- 归档间隔支持秒、分钟或小时，可同时限制保留份数及 ZIP 总大小
- 归档记录先按任务分类，可单条删除，也可清除单个任务或全部历史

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

任务配置和归档记录保存在 `SaveBackup.exe` 旁边的 `data/` 文件夹中。左下角的「设置」可配置开机自启、界面缩放和多个命名归档预设。任务可以选择默认配置、命名预设或独立设置。勾选「跟随全局配置」后，任务会持续应用当前选择的配置，修改对应预设即可同步更新关联任务。

「设置」中的删除方式可以选择仅移除历史记录，或同时删除对应 ZIP 文件。默认只删除记录。

新归档保存在每条任务所选目录下的同名子文件夹中。遇到同名目录会使用编号区分。旧版按任务 ID 保存的 ZIP 保留在原目录，历史记录仍指向原文件。保留规则在当前任务子目录内执行。
